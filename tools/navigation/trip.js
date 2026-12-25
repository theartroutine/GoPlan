import { moveMarker } from '../design-system/motion.js';
import { icon } from '../design-system/icons.js';
import { names, days, now, stops, expenses } from '../design-system/sample.js';

const next = stops[0].findIndex(([time]) => time >= now);
const meeting = stops[0][next];
const escape = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const money = (amount) => amount.toLocaleString('vi-VN') + '\u00a0₫';
const arrow = icon('ChevronRight', 16);
const button = (action, label, cls = '', attrs = '') =>
  `<button type="button" data-action="${action}" class="${cls}" ${attrs}>${label}</button>`;
const line = (action, label) => button(action, label + arrow, 'nt-line');
const back = (label) => button('back', icon('ArrowLeft', 16) + escape(label), 'nt-back');

function disclosure(state, action, label, cls, content) {
  const id = 'nt-' + action.replace('/', '-');
  const open = state.open.has(action);
  return (
    button(action, icon('ChevronDown', 16) + label, cls, `aria-controls="${id}" aria-expanded="${open}"`) +
    `<div id="${id}" ${open ? '' : 'hidden'}>${content}</div>`
  );
}

const head = (title, action = '') => `<div class="nt-head"><h1>${title}</h1>${action}</div>`;
const add = (action, label, resume) =>
  button(action, resume ? 'Resume ' + resume : icon('Plus', 16) + label, 'btn primary');

// Keep demo edits in this tab. Each trip owns its schedule, chat and forms.
function createTrip(planning) {
  return {
    planning,
    dates: planning ? ['Fri 18', 'Sat 19', 'Sun 20'] : days.map((d, i) => d.slice(0, 3) + ' ' + (13 + i)),
    schedule: planning
      ? [[['09:00', 'Ăn sáng', 'Chợ Đà Lạt']], [['07:30', 'Ngắm đồi chè', 'Đồi chè Cầu Đất']], []]
      : structuredClone(stops),
    selected: next,
    open: new Set(),
    activity: null,
    costs: planning ? [] : [...expenses].reverse(),
    proposals: [],
    bills: {},
    editing: null,
    invites: [],
    friend: '',
    messages: planning
      ? [
          [1, 'Cả nhóm muốn ghé đâu hôm cuối?', '19:42'],
          [2, 'Mình đi dạo quanh hồ nhé!', '19:45'],
        ]
      : [
          [4, 'Mọi người ăn tối xong chưa?', '19:34'],
          [3, 'Tụi mình đang ăn chè ở gần chợ.', '19:39'],
          [0, 'Mình qua đó luôn nhé.', '19:40'],
          [1, 'Tối nay mình gặp ở đâu nhỉ?', '19:48'],
          [2, 'Mình nhớ là gần phố cổ.', '19:50'],
          [0, 'Nam gửi lại điểm hẹn cho cả nhóm nha.', '19:53'],
          [1, `Mình sẽ đợi ở đầu ${meeting[2]} phía phố cổ lúc ${meeting[0]} nhé.`, '20:01'],
        ],
    message: '',
    readAt: null,
  };
}

const trips = { 'hoi-an': createTrip(false), 'da-lat': createTrip(true) };

export function resetTrip(trip) {
  trips[trip] = createTrip(trip === 'da-lat');
}

function percent(time) {
  const [h, m] = time.split(':').map(Number);
  return ((h * 60 + m) / 1440) * 100;
}

function ruler(state) {
  const ticks = Array.from({ length: 97 }, (_, i) => {
    const x = (i / 96) * 100 + '%';
    const height = i % 24 === 0 ? 11 : i % 4 === 0 ? 7 : 3;
    return `<line x1="${x}" x2="${x}" y1="${32 - height}" y2="${32 + height}"
      opacity="${height === 3 ? 0.25 : 0.5}"/>`;
  }).join('');
  return `<div class="nt-ruler" role="group" aria-label="Choose a stop in local time">
    <svg aria-hidden="true" stroke="currentColor">${ticks}
      <line x1="${percent(now)}%" x2="${percent(now)}%" y1="14" y2="43" stroke="var(--accent)" stroke-width="1.5"/>
    </svg>
    <span aria-hidden="true" class="nt-pointer" style="left:${percent(stops[0][state.selected][0])}%"></span>
    <span class="nt-now" style="left:${percent(now)}%">Now ${now}</span>
    ${[0, 6, 12, 18, 24].map((h) => `<span class="nt-hour" style="left:${(h / 24) * 100}%">${String(h).padStart(2, '0')}</span>`).join('')}
    ${stops[0]
      .map(([time, name], i) =>
        button(
          'dot/' + i,
          '',
          'nt-dot',
          `style="left:${percent(time)}%" aria-label="${time} ${name}" aria-pressed="${i === state.selected}"`,
        ),
      )
      .join('')}
  </div>`;
}

function location(place, host) {
  return `<span class="nt-meta"><span>${icon('MapPin', 16)}${escape(place)}</span>
    <span>${icon('UserRound', 16)}Host · ${host}</span></span>`;
}
function selection(index) {
  const [time, name, place] = stops[0][index];
  return (
    `<div class="nt-feature"><time>${time}</time>
    <span><strong>${name}</strong>${location(place, names[1])}</span></div>` +
    (index === next ? '' : button('dot/' + next, 'Return to ' + meeting[0], 'btn'))
  );
}

function selectStop(page, state, index) {
  const dots = page.querySelectorAll('.nt-dot');
  dots[index].focus({ preventScroll: true });
  if (index === state.selected) return;
  state.selected = index;
  dots.forEach((el, i) => el.setAttribute('aria-pressed', String(i === index)));
  moveMarker(page.querySelector('.nt-pointer'), percent(stops[0][index][0]));
  page.querySelector('.nt-selection').innerHTML = selection(index);
  page.querySelector('.nt-feature>span').classList.add('nt-changed');
}

function daySummary(state, day) {
  const earlier = day === 0;
  const rows = earlier ? state.schedule[day].slice(0, next) : state.schedule[day];
  return disclosure(
    state,
    earlier ? 'earlier' : 'tomorrow',
    (earlier ? 'Earlier today' : 'Tomorrow') +
      `<small>${rows.length} ${rows.length === 1 ? 'stop' : 'stops'}</small>`,
    'nt-period',
    rows
      .map(
        ([time, name, place]) => `<div class="nt-activity">
      <time>${time}</time><span>${name}${location(place, names[1])}</span>
    </div>`,
      )
      .join(''),
  );
}

function planningOverview(state, captain) {
  const open = !state.schedule[2].length;
  const days = state.dates.map((date, i) => {
    const count = state.schedule[i].length;
    return button(
      'timeline/day-' + i,
      `<b>${date}</b><small>${count ? count + (count === 1 ? ' stop' : ' stops') : 'Free day'}</small>`,
    );
  });
  return (
    head('18 – 20 Dec 2026', '<small>Đà Lạt · GMT+7</small>') +
    `<div class="nt-days">${days.join('')}</div>
    <div class="nt-plan"><h2>${open ? 'Sunday is open' : 'All three days planned'}</h2>
      ${captain ? add('timeline/add', 'Add a stop for 20 Dec', state.activity && 'stop') : ''}
    </div>`
  );
}

function overview(state, captain) {
  if (state.planning) return planningOverview(state, captain);
  return (
    head(days[0], '<small>Hội An · GMT+7</small>') +
    ruler(state) +
    `<div class="nt-selection" aria-live="polite" aria-atomic="true">${selection(state.selected)}</div>` +
    daySummary(state, 0) +
    daySummary(state, 1)
  );
}

function stopForm(state, returnLabel) {
  const { name = '', place = '', time = '' } = state.activity || {};
  return (
    back(returnLabel || 'Timeline') +
    head('Add a stop for ' + state.dates[2] + ' Dec') +
    `<form class="nt-form" data-form="activity">
      <label>Activity<input name="name" required maxlength="60" value="${escape(name)}"></label>
      <label>Meeting point<input name="place" required maxlength="60" value="${escape(place)}"></label>
      <label>Time in ${state.planning ? 'Đà Lạt' : 'Hội An'}<input name="time" type="time" required value="${escape(time)}"></label>
      <button class="btn primary">Save stop</button>
    </form>`
  );
}

function timeline(state, captain, { detail, returnLabel }) {
  if (detail === 'add' && captain) return stopForm(state, returnLabel);
  const day = /^day-[012]$/.test(detail) ? Number(detail.at(-1)) : 0;
  const tabs = state.dates
    .map((date, i) => button('timeline/day-' + i, date, '', `aria-pressed="${day === i}"`))
    .join('');
  const rows = state.schedule[day]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(
      ([time, name, place]) =>
        (!day && !state.planning && time === meeting[0] ? `<div class="nt-marker">Now ${now}</div>` : '') +
        `<div class="nt-stop">
        <time>${time}</time><span class="nt-activity-name">${escape(name)}</span>
        <span class="nt-place">${icon('MapPin', 16)}${escape(place)}</span>
      </div>`,
    )
    .join('');
  const host = rows ? `<span class="nt-day-host">Host · ${names[day === 2 ? 0 : 1]}</span>` : '';
  return (
    head('Timeline', '<small>December · GMT+7</small>') +
    `<div class="nt-day"><div class="nt-tabs" role="group" aria-label="Choose a day">${tabs}</div>${host}</div>` +
    (rows || '<p>No stops planned yet.</p>') +
    (captain
      ? add('timeline/add', 'Add a stop for ' + state.dates[2].slice(-2) + ' Dec', state.activity && 'stop')
      : '')
  );
}

// Whole VND, allocating each leftover đồng once in membership order.
function share(amount, i) {
  return Math.floor(amount / names.length) + Number(i < amount % names.length);
}
export function tripSummary(trip) {
  const { costs, proposals, invites, schedule } = trips[trip];
  return {
    total: costs.reduce((sum, [, amount]) => sum + amount, 0),
    own: costs.reduce((sum, [, amount]) => sum + share(amount, 0), 0),
    proposals: proposals.length,
    invites: invites.length,
    activities: schedule.flat().length,
  };
}
function split(amount) {
  return names
    .map((name, i) => {
      const cost = amount ? `<b>${money(share(amount, i))}</b>` : '';
      return `<div class="nt-share">${name}${cost}</div>`;
    })
    .join('');
}
function readAmount(value) {
  const text = value.trim().replace(/\s*₫$/, '');
  if (!/^(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)$/.test(text)) return null;
  const amount = Number(text.replaceAll('.', ''));
  return amount > 0 && amount <= 999999999 ? amount : null;
}

function updateAmount(field, event) {
  const form = field.form;
  const raw = field.value;
  // Regroup existing separators after a digit edit. Validate new pasted separators as a whole.
  const digitEdit = event?.inputType === 'insertText' && /^\d$/.test(event.data);
  const regroup = field.dataset.grouped && (digitEdit || event?.inputType?.startsWith('delete'));
  const value = readAmount(regroup ? raw.replaceAll('.', '') : raw);
  if (value) {
    const right = raw.slice(field.selectionStart).replace(/\D/g, '').length;
    field.value = value.toLocaleString('vi-VN');
    let caret = Math.max(0, field.value.length - right - Math.floor(right / 3));
    // Move across an automatically restored separator so Delete can reach the next digit.
    if (event?.inputType === 'deleteContentForward' && field.value[caret] === '.') caret++;
    field.setSelectionRange(caret, caret);
  }
  field.dataset.grouped = value && field.value.includes('.') ? 'yes' : '';
  const error = raw && !value ? 'Enter a whole amount from 1 ₫ to 999.999.999 ₫.' : '';
  field.setCustomValidity(error);
  field.setAttribute('aria-invalid', String(Boolean(error)));
  form.querySelector('#nt-amount-error').textContent = error;
  form.querySelector('[data-split]').innerHTML = split(value);
}

function expenseForm(draft, captain) {
  const { name = '', amount = '' } = draft || {};
  return `<form class="nt-form nt-editor" data-form="bill" aria-label="${captain ? 'Add expense' : 'Propose expense'}">
    <div class="nt-fields">
      <label>Expense name<input name="name" maxlength="60" required value="${escape(name)}"></label>
      <div>
        <label>Amount in VND<span class="nt-amount">
          <input name="amount" inputmode="numeric" required aria-describedby="nt-amount-error" value="${escape(amount)}">
          <span aria-hidden="true">₫</span>
        </span></label>
        <p id="nt-amount-error" role="alert"></p>
      </div>
      <p>Paid by <strong>${names[0]}</strong></p>
    </div>
    <div>
      <strong>Equal split · ${names.length} people</strong>
      <div data-split aria-live="polite"></div>
    </div>
    ${captain ? '' : '<p>Spending changes only after captain approval.</p>'}
    <button class="btn primary">${captain ? 'Save expense' : 'Submit proposal'}</button>
  </form>`;
}

function ledger(state, captain, { role, trip }) {
  const draft = state.bills[role];
  const editing = state.editing === role;
  const { total, own } = tripSummary(trip);
  const rows = state.costs
    .map(([name, amount], i) =>
      disclosure(
        state,
        'bill/' + i,
        `<span>${escape(name)}</span><span>${money(amount)}</span><span>${money(share(amount, 0))}</span>`,
        'nt-bill',
        `<p>Paid by ${names[0]} · Equal split</p>${split(amount)}`,
      ),
    )
    .reverse();
  return (
    head(
      'Expenses',
      editing
        ? button('close-bill', icon('X', 16) + 'Close', 'btn')
        : add(
            'expenses/add',
            captain ? 'Add expense' : 'Propose expense',
            draft && (captain ? 'expense' : 'proposal'),
          ),
    ) +
    (editing ? expenseForm(draft, captain) : '') +
    `<div class="nt-totals">
      <div><small>Group spending</small><strong>${money(total)}</strong></div>
      <div><small>Your share</small><strong>${money(own)}</strong></div>
    </div>` +
    (rows.length
      ? `<div class="nt-bill"><small>Expense</small><small>Total</small><small>Your share</small></div>${rows.join('')}`
      : '<p>No recorded expenses yet.</p>') +
    (state.proposals.length
      ? '<h2>Awaiting approval</h2><p>Excluded from group spending.</p>' +
        state.proposals
          .map(([name, amount]) => `<div class="nt-share">${escape(name)}<b>${money(amount)}</b></div>`)
          .join('')
      : '') +
    line('review', captain && !state.planning ? 'Review expenses and settlement' : 'Review trip spending')
  );
}

const friends = ['Linh Võ', 'Quân Lê', 'Thảo Bùi'];
function members(state, captain, { detail, returnLabel }) {
  const available = friends.filter((name) => !state.invites.includes(name));
  if (detail === 'invite' && captain && available.length) {
    return (
      back(returnLabel || 'Members') +
      head('Invite friends') +
      `<form class="nt-form" data-form="invite">
        <label>Choose a friend<select required name="friend">
          <option value="">Select a friend</option>
          ${available.map((name) => `<option ${state.friend === name ? 'selected' : ''}>${name}</option>`).join('')}
        </select></label>
        <small>Demo only. This adds a pending invitation here. No message will be sent.</small>
        <button class="btn primary">Simulate invitation</button>
      </form>`
    );
  }
  return (
    head(
      'Members',
      captain && available.length
        ? add('members/invite', 'Invite friends', state.friend && 'invitation')
        : '',
    ) +
    names
      .map(
        (name, i) => `<div class="nt-share">${name}${i === 0 ? ' (you)' : ''}
      <small>${i === (captain ? 0 : 1) ? 'Captain' : 'Member'}</small></div>`,
      )
      .join('') +
    (captain && state.invites.length
      ? '<h2>Pending invitations</h2>' +
        state.invites.map((name) => `<div class="nt-share">${name}<small>Simulated</small></div>`).join('')
      : '') +
    line('manage', captain ? 'Manage trip' : 'Trip settings')
  );
}

function messageBubble([who, msg, time]) {
  return `<div class="nt-message ${who === 0 ? 'nt-mine' : ''}">
    <small>${who === 0 ? 'You' : names[who]} <time>${time}</time></small>
    <p>${escape(msg)}</p>
  </div>`;
}

function chat(state) {
  return `<div role="log" aria-label="Conversation" tabindex="0">
      ${state.messages.map(messageBubble).join('')}
    </div>
    <form data-form="message">
      <textarea name="message" aria-label="Message" placeholder="Message the group…" rows="1" maxlength="600" required></textarea>
      <button type="submit" class="btn primary" aria-label="Send message">${icon('ArrowUp', 20)}</button>
    </form>`;
}

const views = {
  overview,
  timeline,
  expenses: ledger,
  members,
  chat,
  photos: () => head('Photos') + '<p>No shared photos yet. Uploads are off in this demo.</p>',
  memories: () => head('Memories') + '<p>The group needs photos to start a memory.</p>',
};

function submit(form, state, ctx, setEditor) {
  const values = Object.fromEntries(new FormData(form));
  for (const [key, value] of Object.entries(values)) {
    if (value.trim()) continue;
    const input = form.elements.namedItem(key);
    input.setCustomValidity('Enter a value.');
    input.reportValidity();
    return;
  }
  switch (form.dataset.form) {
    case 'activity': {
      if (ctx.role !== 'captain') return;
      const item = [values.time, values.name.trim(), values.place.trim()];
      state.schedule[2].push(item);
      state.activity = null;
      ctx.mission('stop-added');
      ctx.go('timeline', 'day-2', { replace: true });
      break;
    }
    case 'bill': {
      const amount = readAmount(values.amount);
      if (!amount) {
        const input = form.elements.namedItem('amount');
        updateAmount(input);
        input.reportValidity();
        return;
      }
      const expense = [values.name.trim(), amount];
      if (ctx.role === 'captain') {
        state.costs.push(expense);
        ctx.mission('expense-added');
      } else state.proposals.unshift(expense);
      delete state.bills[ctx.role];
      setEditor(false);
      break;
    }
    case 'invite':
      if (ctx.role !== 'captain' || !friends.includes(values.friend) || state.invites.includes(values.friend))
        return;
      state.invites.push(values.friend);
      state.friend = '';
      ctx.mission('invited');
      ctx.go('members', '', { replace: true });
      break;
    case 'message': {
      const message = [0, values.message.trim(), now];
      state.messages.push(message);
      state.message = '';
      const log = form.parentElement.querySelector('[role=log]');
      log.insertAdjacentHTML('beforeend', messageBubble(message));
      const field = form.elements.namedItem('message');
      field.value = '';
      sizeComposer(field);
      log.scrollTop = log.scrollHeight;
      field.focus({ preventScroll: true });
      break;
    }
  }
}

function sizeComposer(field) {
  field.style.height = 'auto';
  field.style.height = field.scrollHeight + 2 + 'px';
  field.form.querySelector('button').disabled = !field.value.trim();
}

function atLatest(log) {
  return log.scrollHeight - log.scrollTop - log.clientHeight < 2;
}

export function renderTrip(root, ctx) {
  const { key, detail, trip, role } = ctx;
  const state = trips[trip];
  const page = document.createElement('div');
  page.className = 'nt-page nt-' + key;
  page.innerHTML = views[key](state, role === 'captain', ctx);
  root.replaceChildren(page);

  function setEditor(open) {
    state.editing = open ? role : null;
    ctx.redraw();
    root.querySelector(open ? '[name="name"]' : '[data-action="expenses/add"]').focus();
  }

  function chooseStop(index) {
    selectStop(page, state, index);
    ctx.mission('schedule-inspected');
  }

  page.onclick = (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const [action, value] = target.dataset.action.split('/');
    if (action === 'back') ctx.back(key);
    else if (action === 'dot') chooseStop(Number(value));
    else if (target.hasAttribute('aria-expanded')) {
      const open = target.getAttribute('aria-expanded') === 'false';
      target.setAttribute('aria-expanded', String(open));
      target.nextElementSibling.hidden = !open;
      if (open) state.open.add(target.dataset.action);
      else state.open.delete(target.dataset.action);
      if (open && key === 'overview') ctx.mission('schedule-inspected');
    } else if (target.dataset.action === 'expenses/add') setEditor(true);
    else if (action === 'close-bill') setEditor(false);
    else ctx.go(action, value);
  };

  let composing = false;
  page.addEventListener('compositionstart', () => {
    composing = true;
  });
  page.addEventListener('compositionend', () => {
    composing = false;
  });
  page.onkeydown = (event) => {
    if (event.key === 'Escape' && page.querySelector('.nt-editor') && !composing && !event.isComposing) {
      event.preventDefault();
      setEditor(false);
      return;
    }
    if (event.target.matches('.nt-dot') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const n = stops[0].length;
      const i = Number(event.target.dataset.action.split('/')[1]);
      const indexes = { ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 };
      chooseStop(indexes[event.key]);
    }
    if (
      event.target.name === 'message' &&
      event.key === 'Enter' &&
      !event.shiftKey &&
      !composing &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      if (event.target.value.trim()) event.target.form.requestSubmit();
    }
  };
  page.oninput = (event) => {
    const field = event.target;
    field.setCustomValidity('');
    if (field.name === 'message') {
      const log = page.querySelector('[role=log]');
      const atEnd = atLatest(log);
      sizeComposer(field);
      if (atEnd) log.scrollTop = log.scrollHeight;
      if (field.value.trim()) ctx.mission('chat-draft');
      state.message = field.value;
    } else if (field.name === 'friend') state.friend = field.value;
    else {
      if (field.name === 'amount') updateAmount(field, event);
      const draft = Object.fromEntries(new FormData(field.form));
      if (field.form.dataset.form === 'bill') {
        if (draft.name || draft.amount) state.bills[role] = draft;
        else delete state.bills[role];
      } else state.activity = draft;
    }
  };
  page.onsubmit = (event) => {
    event.preventDefault();
    if (composing) return;
    submit(event.target, state, ctx, setEditor);
  };

  const amount = page.querySelector('[name="amount"]');
  if (amount) updateAmount(amount);
  if (detail) page.querySelector('.nt-back')?.focus({ preventScroll: true });
  if (key === 'chat') {
    const log = page.querySelector('[role=log]');
    const field = page.querySelector('textarea');
    field.value = state.message;
    sizeComposer(field);
    log.scrollTop = state.readAt ?? log.scrollHeight;
    // Remember the reader's position before the keyboard changes the available height.
    let following = atLatest(log);
    let height = log.clientHeight;
    log.onscroll = () => {
      // This can run before the observer reports a new height. Compare with the last known one,
      // so a smaller chat alone does not look like someone scrolling up.
      following = log.scrollHeight - log.scrollTop - height < 2;
    };
    const resize = new ResizeObserver(() => {
      height = log.clientHeight;
      following ||= atLatest(log);
      if (following) log.scrollTop = log.scrollHeight;
    });
    resize.observe(log);
    if (state.message.trim()) ctx.mission('draft-restored');
    return () => {
      resize.disconnect();
      log.onscroll = null;
      state.readAt = atLatest(log) ? null : log.scrollTop;
    };
  }
}
