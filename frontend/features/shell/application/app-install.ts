type InstallOffer = Event & {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
};

type InstallState = "manual" | "prompting" | "accepted" | "dismissed" | "failed" | "installed" | InstallOffer;

let state: InstallState = "manual";
const listeners = new Set<() => void>();

function update(next: InstallState) {
  state = next;
  listeners.forEach((listener) => listener());
}

function isOffer(event: Event): event is InstallOffer {
  return "prompt" in event && typeof event.prompt === "function";
}

export function listenForInstall() {
  const standalone = window.matchMedia("(display-mode: standalone)");
  function installed() {
    update("installed");
  }
  function offer(event: Event) {
    if (!isOffer(event) || state === "installed") return;
    event.preventDefault();
    update(event);
  }
  function checkDisplay() {
    if (standalone.matches || ("standalone" in navigator && navigator.standalone)) installed();
  }

  checkDisplay();
  standalone.addEventListener("change", checkDisplay);
  window.addEventListener("beforeinstallprompt", offer);
  window.addEventListener("appinstalled", installed);
  return () => {
    standalone.removeEventListener("change", checkDisplay);
    window.removeEventListener("beforeinstallprompt", offer);
    window.removeEventListener("appinstalled", installed);
  };
}

export function subscribeToInstall(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function installState() {
  return state;
}

export async function requestInstall() {
  const offer = state;
  if (typeof offer === "string") return;
  update("prompting");
  try {
    const { outcome } = await offer.prompt();
    // Installation or a fresh offer may have arrived while the dialog was open.
    if (installState() === "prompting") update(outcome);
  } catch {
    if (installState() === "prompting") update("failed");
  }
}
