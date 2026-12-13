import { moveMarker } from './motion.js';
import { icon } from './icons.js';

// Synthetic, in-memory trip. Times are local and all amounts are whole VND.
import { names, days, trip, now, stops as itinerary, expenses as costs, routes } from './sample.js';
const stops = structuredClone(itinerary);
const next = stops[0].findIndex(([time]) => time >= now);
const expenses = [...costs];
const messages = [
  [1, 'Tối nay mình gặp ở đâu nhỉ?', '19:48'],
  [2, 'Cầu An Hội nha, đi bộ từ phố cổ ra được.', '19:50'],
  [0, 'Hẹn cả nhóm lúc 21:30 nhé!', '19:53'],
  [1, 'Mình sẽ đợi ở đầu cầu phía phố cổ.', '20:01'],
];
const poll = ['Mì Quảng', 'Cao lầu', 'Hải sản'];
// Keep only the demo's state when the host changes chapters.
let page = 'Overview';
let planning = false;
let day = 0;
let chosen = next;
let expanded = next;
let earlier = false;
let vote = -1;
let draft = '';
let bill = null;
let expenseDraft = null;
let activityDraft = null;
let editingStop = false;
let chatScroll = null;
const escape = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const money = (amount) => amount.toLocaleString('vi-VN') + '\u00a0₫';
const arrow = icon('ChevronRight', 16);
const button = (key, label, cls = '', attrs = '') =>
  `<button type="button" data-trip="${key}" class="${cls}" ${attrs}>${label}</button>`;
const pressed = (active) => `aria-pressed="${active}"`;
const back = (to, label) => button(to, icon('ArrowLeft', 16) + label, 't-back');
const heading = (title, action = '') => `<div class="t-head"><h3>${title}</h3>${action}</div>`;

function navigation() {
  return Object.entries(routes).map(([name, glyph]) =>
    button(name, icon(glyph, 17) + `<span>${name}</span>`, '', page === name ? 'aria-current="page"' : ''),
  );
}

function percent(time) {
  const [h, m] = time.split(':').map(Number);
  return ((h * 60 + m) / 1440) * 100 + '%';
}

function ruler() {
  const ticks = Array.from({ length: 97 }, (_, i) => {
    const x = (i / 96) * 100 + '%';
    const height = i % 24 === 0 ? 11 : i % 4 === 0 ? 7 : 3;
    return `<line x1="${x}" x2="${x}" y1="${32 - height}" y2="${32 + height}"
      opacity="${height === 3 ? 0.25 : 0.5}"/>`;
  }).join('');
  return `<div class="t-ruler" role="group" aria-label="Choose a stop in local time">
    <svg aria-hidden="true" stroke="currentColor">${ticks}
      <line x1="${percent(now)}" x2="${percent(now)}" y1="14" y2="43" stroke="var(--accent)" stroke-width="1.5"/>
    </svg>
    <span aria-hidden="true" class="t-pointer" style="left:${percent(stops[0][chosen][0])}"></span>
    <span class="t-now" style="left:${percent(now)}">Now ${now}</span>
    ${[0, 6, 12, 18, 24].map((h) => `<span class="t-hour" style="left:${(h / 24) * 100}%">${String(h).padStart(2, '0')}</span>`).join('')}
    ${stops[0]
      .map(([t, n], i) =>
        button(
          'dot' + i,
          '',
          't-dot',
          `style="left:${percent(t)}" aria-label="${t} ${n}" ${pressed(i === chosen)}`,
        ),
      )
      .join('')}
  </div>`;
}

function locationLine(place, person) {
  return `<span class="t-meta"><span>${icon('MapPin', 16)}${escape(place)}</span>
    <span>${icon('UserRound', 16)}${person}</span></span>`;
}

function selectedStop() {
  const [time, name, place] = stops[0][chosen];
  return (
    button(
      'stop' + chosen,
      `<time>${time}</time><span aria-live="polite"><strong>${name}</strong>${locationLine(place, names[1])}</span>${icon('ChevronRight', 22)}`,
      't-feature',
    ) + (chosen !== next ? button('dot' + next, 'Return to ' + stops[0][next][0] + arrow, 't-back') : '')
  );
}

function selectStop(root, index) {
  const dots = root.querySelectorAll('.t-dot');
  dots[index].focus({ preventScroll: true });
  if (index === chosen) return;
  chosen = index;
  dots.forEach((el, i) => el.setAttribute('aria-pressed', i === index));
  moveMarker(root.querySelector('.t-pointer'), parseFloat(percent(stops[0][index][0])));
  root.querySelector('.t-selection').innerHTML = selectedStop();
  root.querySelector('.t-feature>span').classList.add('t-changed');
}

function overview() {
  const phase = ['Planning', 'Ongoing']
    .map((label, i) => button(label, label, '', pressed(planning === (i === 0))))
    .join('');
  const head = `<div class="t-head"><span>${planning ? '13 – 15 Dec 2026' : days[0]}</span>
    <div class="t-toggle" role="group" aria-label="Trip state">${phase}</div></div>`;
  const plan = `<div class="t-days">${days
    .map((label, i) =>
      button(
        'day' + i,
        `<b>${label.slice(0, 3)} ${13 + i}</b><small>${
          stops[i].length ? stops[i].length + (stops[i].length === 1 ? ' stop' : ' stops') : 'Free day'
        }</small>`,
        stops[i].length ? '' : 't-open-day',
      ),
    )
    .join('')}</div>
  <div class="t-plan"><h3>${stops[2].length ? 'All three days planned' : 'Tuesday is open'}</h3>
    ${
      stops[2].length
        ? button('day2', 'Review 15 Dec ' + arrow, 'btn')
        : button(
            'addStop',
            (activityDraft ? 'Resume stop for 15 Dec ' : 'Add a stop for 15 Dec ') + icon('Plus', 16),
            'btn primary',
          )
    }</div>`;
  const live =
    ruler() +
    '<div class="t-selection">' +
    selectedStop() +
    '</div>' +
    button(
      'earlier',
      `Earlier today<span>${next} stops ${icon(earlier ? 'ChevronUp' : 'ChevronDown', 16)}</span>`,
      't-line t-quiet',
      `aria-expanded="${earlier}"`,
    ) +
    (earlier
      ? stops[0]
          .slice(0, next)
          .map(([t, n], i) => button('stop' + i, `<time>${t}</time>${n}${arrow}`, 't-line'))
          .join('')
      : '') +
    button('day1', `<small>Tomorrow</small>Bán đảo Sơn Trà<span>08:00 ${arrow}</span>`, 't-line');
  return (
    head +
    (planning ? plan : live) +
    `<details class="t-poll"><summary><small>Poll</small>Tối mai cả nhóm ăn gì?
      ${icon(vote < 0 ? 'ChevronDown' : 'Check', 16)}</summary>
      <div>${poll.map((v, i) => button('vote' + i, v, '', pressed(i === vote))).join('')}</div></details>`
  );
}

function timeline() {
  if (editingStop)
    return (
      back('cancelStop', 'Cancel activity') +
      heading('Add a stop for 15 Dec') +
      `
    <form data-form="activity" class="t-form">
      <label>Activity<input name="name" required maxlength="60" value="${escape(activityDraft.name)}"></label>
      <label>Meeting point<input name="place" required maxlength="60" value="${escape(activityDraft.place)}"></label>
      <label>Time in Hội An<input name="time" type="time" required value="${escape(activityDraft.time)}"></label>
      <button class="btn primary">Save activity</button>
    </form>`
    );
  return (
    heading('Timeline', '<small>GMT+7</small>') +
    `<div class="t-tabs">${days.map((d, i) => button('day' + i, d.slice(0, 3) + ' ' + (13 + i), '', pressed(day === i))).join('')}</div>` +
    stops[day]
      .map(([t, n, p], i) => {
        const open = expanded === i;
        const future = !planning && day === 0 && i === next;
        return (
          (future ? `<span class="t-marker">Now ${now}</span>` : '') +
          button(
            'row' + i,
            `<time>${t}</time>${escape(n)}${icon(open ? 'ChevronUp' : 'ChevronDown', 16)}`,
            't-line',
            `aria-expanded="${open}"`,
          ) +
          (open
            ? `<div class="t-inset">${locationLine(p, day === 2 ? names[0] : names[1])}
          ${button('Chat', 'Group chat ' + icon('MessageCircle', 16))}</div>`
            : '')
        );
      })
      .join('') +
    (day === 2
      ? button('addStop', icon('Plus', 16) + (activityDraft ? 'Resume activity' : 'Add activity'), 'btn')
      : '')
  );
}

// Whole đồng, assigning any remainder once in stable member order.
function share(amount, i) {
  return Math.floor(amount / names.length) + Number(i < amount % names.length);
}
function split(amount) {
  return names
    .map((name, i) => `<div class="t-share">${name}<b>${money(share(amount, i))}</b></div>`)
    .join('');
}
function readAmount(input) {
  const digits = input.trim();
  return /^[1-9][0-9]{0,8}$/.test(digits) ? Number(digits) : null;
}
function ledger() {
  if (expenseDraft) {
    const amount = readAmount(expenseDraft.amount);
    return (
      back('cancelBill', 'Cancel expense') +
      heading('Add expense') +
      `
      <form data-form="bill" class="t-form">
        <label>Expense name<input name="name" required maxlength="60" placeholder="Dinner" value="${escape(expenseDraft.name)}"></label>
        <label>Amount in VND<input name="amount" inputmode="numeric" required aria-describedby="t-limit"
          value="${escape(expenseDraft.amount)}"></label>
        <small id="t-limit">Enter 1 to 999999999 in whole đồng, without separators.</small>
        <p>Paid by Mai Anh. Split equally among all five members.</p>
        <div data-split>${amount ? split(amount) : ''}</div>
        <button class="btn primary">Save expense</button>
      </form>`
    );
  }
  if (bill !== null) {
    const [name, amount] = expenses[bill];
    return (
      back('Expenses', 'Expenses') +
      heading(escape(name)) +
      `<div class="t-share">Paid by Mai Anh<b>${money(amount)}</b></div><p>Equal split</p>` +
      split(amount)
    );
  }
  const total = expenses.reduce((sum, [, amount]) => sum + amount, 0);
  const own = expenses.reduce((sum, [, amount]) => sum + share(amount, 0), 0);
  return (
    heading('Expenses', button('addBill', icon('Plus', 16) + 'Add expense', 'btn primary')) +
    `
    <div class="t-totals">
      <div><small>Group spending</small><strong>${money(total)}</strong></div>
      <div><small>You would receive</small><strong>${money(total - own)}</strong></div>
    </div>
    <div class="t-bill"><small>Expense</small><small>Total</small><small>Your share</small></div>
    ${expenses
      .map(([n, v], i) =>
        button(
          'bill' + i,
          `<span>${escape(n)}</span><span>${money(v)}</span><span>${money(share(v, 0))}</span>${arrow}`,
          't-bill',
        ),
      )
      .join('')}`
  );
}

function chat() {
  return `<div class="t-chat">
    ${heading('Group chat', button('Members', icon('Users', 16) + '5 members', 't-quiet'))}
    <div role="log" aria-label="Conversation" tabindex="0">
      ${messages
        .map(
          ([who, msg, t], i) => `<div class="t-message ${who === 0 ? 't-mine' : ''}">
        <small>${who === 0 ? 'You' : names[who]} · ${t}</small><p>${escape(msg)}</p>
        ${i === 2 ? button('stop' + next, icon('CalendarDays', 16) + stops[0][next][0] + ', ' + stops[0][next][2] + arrow) : ''}
      </div>`,
        )
        .join('')}
    </div>
    <form data-form="message">
      <textarea name="message" aria-label="Message" placeholder="Message the group…" rows="1" maxlength="600" required>${escape(draft)}</textarea>
      <button type="submit" class="btn primary" aria-label="Send message">${icon('ArrowUp', 20)}</button>
    </form>
  </div>`;
}

function people() {
  return (
    heading('Members', button('Chat', icon('MessageCircle', 16) + 'Group chat')) +
    names
      .map((name, i) => `<div class="t-share">${name}<small>${i ? 'Member' : 'Captain'}</small></div>`)
      .join('')
  );
}
function media() {
  return page === 'Photos'
    ? heading('Photos') + '<p>No shared photos yet. Uploads are off in this demo.</p>'
    : heading('Memories') +
        '<p>Add photos to start a memory.</p>' +
        button('Photos', 'Open photos ' + arrow, 'btn');
}
const views = {
  Overview: overview,
  Timeline: timeline,
  Expenses: ledger,
  Chat: chat,
  Members: people,
  Photos: media,
  Memories: media,
};

const scrollByPage = new Map();

export function mountTrip(root, initialTab) {
  if (Object.hasOwn(views, initialTab)) {
    page = initialTab;
    if (page === 'Expenses') bill = null;
  }
  function render(focus) {
    const tabs = navigation();
    root.innerHTML = `<div class="t-shell">
      <div class="t-top"><h2>${trip}</h2><nav aria-label="Trip sections">${tabs.join('')}</nav>
        <nav aria-label="Group and media">${tabs.slice(4).join('')}</nav></div>
      <div class="t-content" tabindex="-1" aria-label="${page}">${views[page]()}</div>
      <nav class="t-dock" aria-label="Main sections">${tabs.slice(0, 4).join('')}</nav>
    </div>`;
    const log = root.querySelector('[role="log"]');
    if (log) {
      log.scrollTop = chatScroll ?? log.scrollHeight;
      log.onscroll = () => {
        if (log.isConnected) chatScroll = log.scrollTop;
      };
    }
    if (focus)
      [...root.querySelectorAll(focus)]
        .find((element) => element.offsetWidth)
        ?.focus({ preventScroll: true });
  }

  root.onclick = (event) => {
    const target = event.target.closest('button[data-trip]');
    if (!target) return;
    const key = target.dataset.trip;
    const index = Number(key.match(/\d+$/)?.[0]);
    if (page === 'Chat') chatScroll = root.querySelector('[role=log]').scrollTop;
    const oldPage = page;
    const oldScroll = window.scrollY;
    let focus = `[data-trip="${key}"]`;
    if (Object.hasOwn(views, key)) {
      page = key;
      if (page === 'Expenses') bill = null;
      if (page === 'Timeline' && activityDraft) {
        day = 2;
        editingStop = true;
      }
      focus = '.t-content';
    } else if (key === 'Planning' || key === 'Ongoing') {
      planning = key === 'Planning';
      scrollByPage.clear();
      day = 0;
      chosen = next;
      earlier = false;
      expanded = planning ? -1 : next;
    } else if (key === 'earlier') earlier = !earlier;
    else if (key.startsWith('dot')) return selectStop(root, index);
    else if (key.startsWith('vote')) {
      vote = index;
      target.parentElement
        .querySelectorAll('button')
        .forEach((el) => el.setAttribute('aria-pressed', String(el === target)));
      root.querySelector('summary svg').outerHTML = icon('Check', 16);
      return;
    } else if (key.startsWith('stop') || key.startsWith('day')) {
      page = 'Timeline';
      editingStop = false;
      const direct = key.startsWith('stop');
      day = direct ? 0 : index;
      expanded = direct ? index : day === 0 && !planning ? next : -1;
      if (direct) focus = `[data-trip="row${expanded}"]`;
    } else if (key.startsWith('row')) expanded = expanded === index ? -1 : index;
    else if (key === 'addStop') {
      page = 'Timeline';
      day = 2;
      editingStop = true;
      activityDraft ??= { name: 'Đi dạo phố cổ', place: 'Chùa Cầu', time: '09:00' };
      focus = 'input[name="name"]';
    } else if (key === 'cancelStop') {
      editingStop = false;
      activityDraft = null;
      focus = '[data-trip="addStop"]';
    } else if (key === 'addBill') {
      expenseDraft = { name: '', amount: '' };
      focus = 'input[name="name"]';
    } else if (key === 'cancelBill') {
      expenseDraft = null;
      focus = '[data-trip="addBill"]';
    } else if (key.startsWith('bill')) {
      bill = index;
      focus = '.t-content .t-back';
    }
    render(focus);
    if (key.startsWith('row')) root.querySelector('.t-inset')?.classList.add('t-changed');
    if (oldPage !== page) {
      scrollByPage.set(oldPage, oldScroll);
      const direct = key.startsWith('stop') || key.startsWith('day') || key === 'addStop';
      window.scrollTo(0, direct ? 0 : scrollByPage.get(page) || 0);
    }
    if (page === 'Timeline' && !Object.hasOwn(views, key))
      root.querySelector('.t-inset')?.scrollIntoView({ block: 'nearest' });
  };

  root.oninput = (event) => {
    const field = event.target;
    field.setCustomValidity('');
    if (field.name === 'message') draft = field.value;
    else if (expenseDraft && field.form.dataset.form === 'bill') {
      expenseDraft[field.name] = field.value;
      const amount = readAmount(expenseDraft.amount);
      root.querySelector('[data-split]').innerHTML = amount ? split(amount) : '';
    } else if (activityDraft) activityDraft[field.name] = field.value;
  };

  root.onkeydown = (event) => {
    if (event.target.matches('.t-dot') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const step = event.key === 'ArrowRight' ? 1 : -1;
      selectStop(
        root,
        (Number(event.target.dataset.trip.slice(3)) + step + stops[0].length) % stops[0].length,
      );
      return;
    }
    if (event.target.name === 'message' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      event.target.form.requestSubmit();
    }
  };

  root.onsubmit = (event) => {
    event.preventDefault();
    const form = event.target;
    const values = Object.fromEntries(new FormData(form));
    for (const [key, value] of Object.entries(values)) {
      if (value.trim()) continue;
      const input = form.elements.namedItem(key);
      input.setCustomValidity('Enter a value.');
      input.reportValidity();
      return;
    }
    if (form.dataset.form === 'message') {
      messages.push([0, values.message.trim(), now]);
      draft = '';
      chatScroll = null;
      render('textarea');
      root.querySelector('.t-message:last-child').classList.add('t-changed');
    } else if (form.dataset.form === 'activity') {
      const item = [values.time, values.name.trim(), values.place.trim()];
      stops[2].push(item);
      stops[2].sort(([a], [b]) => a.localeCompare(b));
      expanded = stops[2].indexOf(item);
      editingStop = false;
      activityDraft = null;
      render(`[data-trip="row${expanded}"]`);
      root.querySelector('.t-inset').scrollIntoView({ block: 'nearest' });
    } else {
      const amount = readAmount(values.amount);
      if (!amount) {
        const input = form.elements.namedItem('amount');
        input.setCustomValidity('Enter 1 to 999999999 whole đồng, digits only.');
        input.reportValidity();
        return;
      }
      expenses.unshift([values.name.trim(), amount]);
      expenseDraft = null;
      render('[data-trip="bill0"]');
    }
  };
  render();
}
