import { documentIndex, expires, removeDocuments, unlockDocument } from "./offline-document-store.js";
import { onOfflineChange } from "./offline-store.js";

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.onclick = action;
  return node;
}

// Runs in the public shell, without React, session credentials or private HTML.
export function mountDocuments(container) {
  const heading = document.querySelector("#document-heading");
  let suspended = false;
  let generation = 0;
  let url;
  let expiry;
  let timeout;

  function lock() {
    generation++;
    clearTimeout(expiry);
    clearTimeout(timeout);
    if (url) URL.revokeObjectURL(url);
    url = null;
    container.replaceChildren();
  }

  function card(copy, number, current) {
    const article = element("article", "");
    const title = element("h3", "Document " + number);
    title.id = "offline-document-" + number;
    title.tabIndex = -1;
    article.setAttribute("aria-labelledby", title.id);
    const until = element("p", "Expires " + new Date(expires(copy)).toLocaleString(undefined, {
      dateStyle: "medium", timeStyle: "short", hourCycle: "h23",
    }));
    until.className = "expiry";
    article.append(title, until);
    const status = element("p", "");
    status.setAttribute("role", "status");
    status.id = title.id + "-status";
    const content = element("div", "");
    const remove = button("Remove offline copy", async () => {
      if (!window.confirm("Remove this copy from this browser? The original stays in GoPlan.")) return;
      lock();
      heading.focus();
      try {
        await removeDocuments(copy.trip, copy.id);
        await render();
      } catch {
        container.textContent = "Could not remove the copy. Retry or clear site data.";
      }
    });
    remove.className = "remove";
    remove.setAttribute("aria-describedby", title.id);
    article.append(content, status, remove);
    if (copy.locked) {
      status.textContent = "Open GoPlan online to check access before using this copy.";
      return article;
    }
    const form = element("form", "");
    const label = element("label", "Offline passphrase");
    const input = document.createElement("input");
    input.type = "password";
    input.autocomplete = "off";
    input.required = true;
    input.setAttribute("aria-describedby", title.id + " " + status.id);
    const submit = element("button", "Unlock document");
    submit.type = "submit";
    label.append(input);
    form.append(label, submit);
    content.append(form);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const phrase = input.value;
      input.value = "";
      input.removeAttribute("aria-invalid");
      status.className = "";
      submit.disabled = true;
      status.textContent = "Unlocking...";
      try {
        const { name, blob } = await unlockDocument(copy, phrase);
        if (current !== generation || document.hidden || Date.now() >= expires(copy)) return;
        lock();
        container.append(article);
        title.textContent = name;
        title.focus();
        status.textContent = "Locks after two minutes or when you leave. Downloads remain on this device.";
        content.replaceChildren();
        if (blob.type !== "application/pdf") {
          url = URL.createObjectURL(blob);
          const image = new Image();
          image.alt = "Preview of " + name;
          image.src = url;
          content.append(image);
        }
        const download = button(blob.type === "application/pdf" ? "Download PDF" : "Download original", () => {
          if (Date.now() >= expires(copy)) return render();
          const link = document.createElement("a");
          link.href = URL.createObjectURL(blob);
          link.download = name;
          try { link.click(); } finally { URL.revokeObjectURL(link.href); }
        });
        const actions = element("div", "");
        actions.className = "actions";
        actions.append(download, button("Lock documents", () => {
          void render();
          heading.focus();
        }));
        content.append(actions);
        timeout = setTimeout(render, Math.min(120000, expires(copy) - Date.now()));
      } catch {
        status.className = "error";
        input.setAttribute("aria-invalid", "true");
        status.textContent = "Could not unlock. Check the passphrase or save a new copy online.";
        submit.disabled = false;
        input.focus();
      }
    };
    return article;
  }

  async function render() {
    lock();
    if (suspended || document.hidden) return;
    const current = generation;
    try {
      const { copies } = await documentIndex();
      if (current !== generation || document.hidden) return;
      if (!copies.length) {
        container.textContent = "No offline documents. Save a file in Documents while online.";
        return;
      }
      expiry = setTimeout(render, Math.max(0, Math.min(...copies.map(expires)) - Date.now()));
      container.append(element("p", "Access may have changed since you saved these files. GoPlan cannot check while offline. Downloads remain on this device even after you remove a copy."));
      copies.forEach((copy, index) => container.append(card(copy, index + 1, current)));
    } catch {
      if (current === generation) container.textContent = "Offline document storage is unavailable.";
    }
  }

  window.addEventListener("pagehide", lock);
  document.addEventListener("visibilitychange", () => document.hidden ? lock() : render());
  try {
    onOfflineChange(render);
    void render();
  } catch {
    container.textContent = "Offline document storage is unavailable.";
  }
  return {
    suspend() { suspended = true; lock(); },
    resume() { suspended = false; void render(); },
  };
}
