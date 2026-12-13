import { names as hosts } from './sample.js';
import { icon } from './icons.js';

const row = (title, hint, content) => `
  <section class="spec-row">
    <div><h2>${title}</h2><p>${hint}</p></div>
    <div class="spec-demo">${content}</div>
  </section>`;

const venue = 'Cầu An Hội';

function controls(root) {
  root.innerHTML =
    row(
      'Fields and actions',
      'Clear the meeting point and try saving. The other fields keep their values.',
      `
    <form class="spec-form" novalidate>
      <label>Meeting point
        <input name="venue" value="${venue}" required maxlength="60" aria-describedby="place-error">
      </label>
      <span id="place-error" role="alert"></span>
      <div class="spec-pair">
        <label>Local time<input name="time" type="time" value="21:30" required></label>
        <label>Host<select name="host">${hosts.map((name) => `<option ${name === hosts[1] ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
      </div>
      <div class="spec-actions">
        <button class="btn primary">Save stop</button>
        <button type="reset" class="btn" disabled>Reset</button>
      </div>
      <output></output>
    </form>`,
    ) +
    row(
      'Choices',
      'Use a switch for an immediate setting. Check off each item separately.',
      `
      <label class="spec-toggle">Remind me 15 minutes before
        <input type="checkbox" role="switch" checked>
      </label>
      <label class="spec-check"><input type="checkbox" checked>Phone charger</label>
      <label class="spec-check"><input type="checkbox">Rain jacket</label>`,
    ) +
    row(
      'Action menu',
      'Choose an order for the same three stops.',
      `
      <button class="btn" popovertarget="stop-sort">Sort by time ${icon('ChevronDown', 16)}</button>
      <div popover id="stop-sort" class="spec-pop">
        <button data-order="1">Earliest first</button>
        <button data-order="-1">Latest first</button>
      </div>
      <ol class="spec-order">
        <li><time>08:30</time> Cà phê sáng</li>
        <li><time>12:30</time> Ăn trưa cùng nhóm</li>
        <li><time>21:30</time> Thả đèn hoa đăng</li>
      </ol>`,
    );

  const form = root.querySelector('form');
  const { venue: place, time, host } = form.elements;
  const error = form.querySelector('[role=alert]');
  const reset = form.querySelector('[type=reset]');
  const summary = form.querySelector('output');
  function clear() {
    place.removeAttribute('aria-invalid');
    error.textContent = '';
    summary.textContent = '';
  }
  form.oninput = () => {
    clear();
    reset.disabled = false;
  };
  form.onreset = () => {
    clear();
    reset.disabled = true;
    place.focus();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    clear();
    if (!place.value.trim()) {
      place.setAttribute('aria-invalid', 'true');
      error.textContent = 'Enter the place where everyone will meet.';
      place.focus();
    } else if (form.reportValidity()) {
      summary.textContent = `Saved for ${time.value} at ${place.value.trim()} with ${host.value}.`;
    }
  };

  const menu = root.querySelector('[popover]');
  const list = root.querySelector('ol');
  const items = [...list.children];
  menu.onclick = (event) => {
    const choice = event.target.closest('[data-order]');
    if (!choice) return;
    list.replaceChildren(...(choice.dataset.order === '1' ? items : [...items].reverse()));
    menu.hidePopover();
    root.querySelector('[popovertarget]').focus();
  };
}

function modal(id, title, contents, type = '') {
  return `<dialog id="${id}" class="spec-modal ${type}" aria-labelledby="${id}-title">
    <form method="dialog">
      <div class="spec-heading">
        <h2 id="${id}-title">${title}</h2>
        <button type="button" class="spec-close" aria-label="Close">${icon('X', 18)}</button>
      </div>
      ${contents}
    </form>
  </dialog>`;
}

function dialogs(root) {
  root.innerHTML =
    row(
      'Edit dialog',
      'Keep the task short and return focus to the action that opened it.',
      `
    <div class="spec-summary">
      <div><strong>Thả đèn hoa đăng</strong><p>Meet at <span id="saved-place">${venue}</span></p></div>
      <button class="btn" data-open="edit-stop">Edit stop</button>
    </div>
    ${modal(
      'edit-stop',
      'Edit meeting point',
      `
      <label>Meeting point<input required pattern=".*\\S.*" name="venue" maxlength="60" autofocus></label>
      <div class="spec-actions">
        <button class="btn primary" value="save">Save changes</button>
        <button class="btn" value="cancel" formnovalidate>Cancel</button>
      </div>`,
    )}`,
    ) +
    row(
      'Confirmation',
      'Name the consequence. Escape and Cancel leave the draft intact.',
      `
      <div class="spec-summary">
        <div><strong>Taxi từ sân bay</strong><p id="draft-status" role="status">Expense draft</p></div>
        <button class="btn" data-open="discard">Discard draft</button>
      </div>
      ${modal(
        'discard',
        'Discard draft?',
        `
        <p>The unsaved entry for Taxi từ sân bay will be cleared. Your recorded expenses stay unchanged.</p>
        <div class="spec-actions">
          <button class="btn" value="cancel" autofocus>Cancel</button>
          <button class="btn danger" value="discard">Discard draft</button>
        </div>`,
      )}`,
    ) +
    row(
      'Popover',
      'Keep a short explanation close to its trigger.',
      `
      <button class="btn" popovertarget="time-info">${icon('Clock3', 16)} 21:30 GMT+7 ${icon('ChevronDown', 16)}</button>
      <div popover class="spec-pop" id="time-info"><strong>Hội An time</strong><p>Times follow the trip’s time zone, even when your device uses a different one.</p></div>`,
    ) +
    row(
      'Bottom sheet',
      'Offer one choice within reach. Keep full conversations on their own page.',
      `
      <button class="btn" data-open="choose-host">${icon('Users', 16)} Host <span id="saved-host">${hosts[1]}</span> ${icon('ChevronDown', 16)}</button>
      ${modal(
        'choose-host',
        'Choose a host',
        hosts
          .map((name) => `<button value="${name}" class="spec-host">${name}${icon('Check', 18)}</button>`)
          .join(''),
        'spec-sheet',
      )}`,
    );

  const draft = root.querySelector('#draft-status');
  const place = root.querySelector('#saved-place');
  const host = root.querySelector('#saved-host');
  for (const trigger of root.querySelectorAll('[data-open]')) {
    const dialog = root.querySelector('#' + trigger.dataset.open);
    const field = dialog.querySelector('input');
    dialog.querySelector('.spec-close').onclick = () => dialog.close('cancel');
    trigger.onclick = () => {
      if (trigger.dataset.restore) {
        delete trigger.dataset.restore;
        draft.textContent = 'Expense draft';
        trigger.textContent = 'Discard draft';
        return;
      }
      if (field) field.value = place.textContent;
      for (const option of dialog.querySelectorAll('.spec-host')) {
        option.setAttribute('aria-pressed', String(option.value === host.textContent));
        option.autofocus = option.value === host.textContent;
      }
      dialog.returnValue = '';
      dialog.showModal();
    };
    dialog.onclose = () => {
      const result = dialog.returnValue;
      if (result === 'save') place.textContent = field.value.trim();
      if (hosts.includes(result)) host.textContent = result;
      if (result === 'discard') {
        draft.textContent = 'Draft discarded';
        trigger.dataset.restore = 'true';
        trigger.textContent = 'Restore sample';
      }
      if (trigger.isConnected && !root.querySelector('dialog[open]')) trigger.focus({ preventScroll: true });
    };
  }
}

function feedback(root) {
  root.innerHTML =
    row(
      'Loading',
      'Reserve the space for the activity while the schedule loads.',
      `
    <div class="spec-summary">
      <div id="sample-load" aria-live="polite"><strong>21:30</strong><p>Thả đèn hoa đăng</p></div>
      <button class="btn" id="reload-stop">${icon('RotateCcw', 16)} Reload</button>
    </div>`,
    ) +
    row(
      'Empty',
      'Give the first step when there is nothing scheduled.',
      `
      <div class="spec-summary">
        <div role="status" id="empty-state">No stops on Tuesday</div>
        <button class="btn" id="fill-day">Add sample stop</button>
      </div>`,
    ) +
    row(
      'Recoverable error',
      'Keep the last good result visible while the user retries.',
      `
      <div class="spec-summary">
        <div><strong>5 members</strong><p role="status" class="spec-error" id="retry-state">Refresh failed. Showing the last saved list.</p></div>
        <button class="btn" id="retry">Retry</button>
      </div>`,
    ) +
    row(
      'Success toast',
      'Confirm a completed action without moving keyboard focus.',
      `
      <button class="btn primary" id="toast-trigger">Save reminder</button>
      <div class="spec-toast-area" role="status"></div>`,
    );

  const load = root.querySelector('#sample-load');
  const sample = load.innerHTML;
  const reload = root.querySelector('#reload-stop');
  reload.onclick = () => {
    if (reload.getAttribute('aria-disabled') === 'true') return;
    reload.setAttribute('aria-disabled', 'true');
    load.innerHTML = '<span class="spec-loading">Loading stop…</span><div class="spec-bones"></div>';
    setTimeout(() => {
      load.innerHTML = sample;
      reload.removeAttribute('aria-disabled');
    }, 1400);
  };

  const fill = root.querySelector('#fill-day');
  const retry = root.querySelector('#retry');
  let filled = false,
    synced = false;
  fill.onclick = () => {
    filled = !filled;
    root.querySelector('#empty-state').textContent = filled ? '09:00 · Đi dạo phố cổ' : 'No stops on Tuesday';
    fill.textContent = filled ? 'Clear sample' : 'Add sample stop';
  };
  retry.onclick = () => {
    synced = !synced;
    const status = root.querySelector('#retry-state');
    status.textContent = synced ? 'Member list updated.' : 'Refresh failed. Showing the last saved list.';
    status.classList.toggle('spec-error', !synced);
    retry.textContent = synced ? 'Replay error' : 'Retry';
  };
  const toast = root.querySelector('.spec-toast-area');
  let timer;
  root.querySelector('#toast-trigger').onclick = () => {
    clearTimeout(timer);
    toast.innerHTML = `<div class="spec-toast">${icon('Check', 18)}Reminder saved</div>`;
    timer = setTimeout(() => toast.replaceChildren(), 3500);
  };
}

export function mountControls(root, section) {
  const set = document.createElement('div');
  set.className = 'spec-set';
  root.replaceChildren(set);
  ({ components: controls, dialogs, feedback })[section](set);

  for (const trigger of set.querySelectorAll('[popovertarget]')) {
    const popover = trigger.popoverTargetElement;
    popover.addEventListener('toggle', (event) => {
      if (event.newState !== 'open') return;
      const rect = trigger.getBoundingClientRect();
      const top = rect.bottom + 6;
      const below = top + popover.offsetHeight <= window.innerHeight - 12;
      popover.style.left =
        Math.max(12, Math.min(rect.left, window.innerWidth - popover.offsetWidth - 12)) + 'px';
      popover.style.top = Math.max(12, below ? top : rect.top - popover.offsetHeight - 6) + 'px';
    });
  }
}
