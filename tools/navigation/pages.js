import { icon } from '../design-system/icons.js';
import { names, trip as hoiAn, now, stops } from '../design-system/sample.js';
import { tripSummary } from './trip.js';

const samples = {
  'hoi-an': {
    name: hoiAn,
    dates: '13–15 Dec 2026',
    phase: 'Ongoing',
    tasks: [
      ['Pack a raincoat', 0, false],
      ['Charge the power bank', 0, true],
      ['Confirm the Sơn Trà pickup', 1, false],
    ],
    polls: [
      {
        question: 'Where should we have dinner tomorrow?',
        choices: ['Bếp Cuốn', 'Mì Quảng Bà Mua'],
        votes: [2, 1],
      },
    ],
    documents: [
      [
        'Sơn Trà pickup',
        '14 Dec · 07:00',
        'Meet the driver outside the homestay. Nam has the booking for all five travelers.',
      ],
      [
        'Homestay booking',
        '13–15 Dec',
        'Two rooms for five guests. Return keys by 11:00 on 15 Dec. Reception can hold bags until 16:00.',
      ],
    ],
  },
  'da-lat': {
    name: 'Cuối tuần ở Đà Lạt',
    dates: '18–20 Dec 2026',
    phase: 'Planning',
    tasks: [
      ['Pack a warm jacket', 0, false],
      ['Book the Đà Lạt bus', 1, true],
      ['Check the forecast', 0, false],
    ],
    polls: [
      {
        question: 'Where should we go on Sunday?',
        choices: ['Hồ Xuân Hương', 'Thác Datanla'],
        votes: [1, 1],
      },
    ],
    documents: [
      [
        'Đà Lạt bus tickets',
        '18 Dec',
        'Nam has the group tickets. Arrive 30 minutes before departure and bring your ID for check-in.',
      ],
      [
        'Cầu Đất pickup',
        '19 Dec · 06:30',
        'Wait by the hotel entrance. The van will take us to the tea hills for the 07:30 walk.',
      ],
    ],
  },
};
const trips = structuredClone(samples);
export function resetPage(trip) {
  trips[trip] = structuredClone(samples[trip]);
}

const escape = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const money = (n) => n.toLocaleString('vi-VN') + '\u00a0₫';
const button = (action, label, cls = 'btn') =>
  `<button type="button" class="${cls}" data-action="${action}">${label}</button>`;
const head = (title, side = '') => `<header><h1>${title}</h1>${side}</header>`;
const back = (ctx, key, label) =>
  button('back/' + key, icon('ArrowLeft', 16) + 'Back to ' + escape(ctx.returnLabel || label), 'np-back');
const row = (action, label, note = '') =>
  button(
    action,
    `<span>${label}${note && `<small>${note}</small>`}</span>${icon('ChevronRight', 16)}`,
    'np-row',
  );
const fact = (label, value) => `<div class="np-fact"><span>${label}</span><strong>${value}</strong></div>`;
const bar = (ratio) =>
  `<span class="np-bar" aria-hidden="true"><span style="transform:scaleX(${ratio})"></span></span>`;

function disclosure(t, action, label, content, note, linked = false) {
  const id = 'np-' + action.replace('/', '-');
  const open = linked || (t.open?.has(action) ?? false);
  return `<section class="np-disclosure">
    <h2><button type="button" data-action="${action}" aria-expanded="${open}" aria-controls="${id}">
      ${icon('ChevronDown', 16)}${label}<small>${note}</small>
    </button></h2>
    <div id="${id}" ${open ? '' : 'hidden'}>${content}</div>
  </section>`;
}

function globalPage(ctx) {
  switch (ctx.key) {
    case 'trips':
      return (
        head('My trips', button('create', 'New trip' + icon('ChevronRight', 16), 'btn primary')) +
        Object.entries(trips)
          .map(([id, t]) =>
            row('trip/' + id, `<strong>${t.name}</strong>`, t.phase + ' · ' + t.dates + ' · 5 members'),
          )
          .join('')
      );
    case 'create':
      return (
        back(ctx, 'trips', 'My trips') +
        head('New trip') +
        '<p>Trip creation is unavailable in this preview.</p>' +
        row('trip/da-lat', 'Open the Đà Lạt sample', trips['da-lat'].dates)
      );
    case 'friends':
      return (
        head('Friends') +
        ['Linh Võ', 'Quân Lê', 'Thảo Bùi']
          .map((name) => `<div class="np-person">${icon('UserRound')}${name}</div>`)
          .join('')
      );
    case 'payments':
      return head('My payments') + '<p>No transfers yet. Payments appear after settlement.</p>';
    case 'notifications':
      return (
        head('Notifications') +
        row('trip/hoi-an/chat', 'Nam Trần posted in group chat', hoiAn + ' · 20:01') +
        row('trip/da-lat/polls', 'Sunday plans are open for voting', trips['da-lat'].name)
      );
    case 'profile':
      return head('Profile') + fact('Name', names[0]);
    case 'settings':
      return head('Settings') + fact('Trip times', 'Local time at destination') + fact('Currency', 'VND');
  }
}

function checklist(t, captain) {
  const done = t.tasks.filter((task) => task[2]).length;
  return (
    head('Checklist', `<span role="status">${done} of ${t.tasks.length} done</span>`) +
    bar(done / t.tasks.length) +
    t.tasks
      .map(
        ([title, owner, checked], i) => `
      <label class="np-task">
        <input type="checkbox" data-task="${i}" ${checked ? 'checked' : ''} ${!captain && owner ? 'disabled' : ''}>
        <span>${title}</span><small>${owner ? names[owner] : 'You'}</small>
      </label>`,
      )
      .join('')
  );
}

function pollForm(t) {
  const [question, ...choices] = t.draft ?? ['', '', ''];
  return `<form class="np-form" autocomplete="off" aria-label="Create a poll">
    <label>Question<input name="question" required maxlength="200" value="${escape(question)}"></label>
    ${choices
      .map(
        (choice, i) => `<label>Choice ${i + 1}
      <input name="choice" required maxlength="100" value="${escape(choice)}"></label>`,
      )
      .join('')}
    <div class="np-actions">
      ${choices.length < 10 ? button('more', icon('Plus', 16) + 'Add choice') : ''}
      ${choices.length > 2 ? button('less', 'Remove last choice') : ''}
    </div>
    <button type="submit" class="btn primary">Create poll</button>
  </form>`;
}

function pollChart(poll, id) {
  return `<section class="np-poll" data-poll="${id}" aria-labelledby="np-question-${id}">
    <div class="np-question">
      <h2 id="np-question-${id}" tabindex="-1">${escape(poll.question)}</h2>
      <span class="np-participation" role="status"></span>
    </div>
    ${poll.choices
      .map(
        (choice, index) => `
      <button type="button" data-action="vote/${id}/${index}" class="np-choice">
        <span class="np-mark">${icon('Check', 14)}</span>
        <span class="np-answer">${escape(choice)}</span>
        <span class="np-count"></span>
        <strong></strong>
        ${bar(0)}
      </button>`,
      )
      .join('')}
  </section>`;
}

function polls(t, captain, detail) {
  const create = captain && t.polls.length < 30;
  const editing = create && (t.editing || detail === 'create');
  let trigger = '';
  if (editing) trigger = button('cancel-poll', icon('X', 16) + 'Cancel');
  else if (create) {
    const label = t.draft ? 'Resume draft' : icon('Plus', 16) + 'Create poll';
    trigger = button('polls/create', label, 'btn primary');
  }
  const list = t.polls.map(pollChart);
  // Honor links to an earlier poll without navigating away from the list.
  const match = /^poll-(\d+)$/.exec(detail);
  if (match && list[match[1]]) list.push(...list.splice(Number(match[1]), 1));
  return head('Polls', trigger) + (editing ? pollForm(t) : '') + list.reverse().join('');
}

// The fixture counts exclude this traveler. Moving a vote leaves participation unchanged.
function updateResults(section, poll) {
  const counts = poll.votes.map((others, i) => others + Number(poll.choice === i));
  const total = counts.reduce((sum, count) => sum + count, 0);
  section.querySelector('.np-participation').textContent = `${total} of ${names.length} voted`;
  section.querySelectorAll('.np-choice').forEach((option, i) => {
    const ratio = total ? counts[i] / total : 0;
    option.setAttribute('aria-pressed', String(poll.choice === i));
    option.querySelector('.np-count').textContent = counts[i] + (counts[i] === 1 ? ' vote' : ' votes');
    option.querySelector('strong').textContent = Math.round(100 * ratio) + '%';
    option.querySelector('.np-bar > span').style.transform = `scaleX(${ratio})`;
  });
}

function closeEditor(t, ctx) {
  t.editing = false;
  if (ctx.detail) ctx.go('polls', '', { replace: true });
  else ctx.redraw();
}

function submitPoll(form, t, ctx) {
  const inputs = [...form.querySelectorAll('input')];
  const [question, ...choices] = inputs.map((input) => input.value.trim());
  const unique = new Set();
  for (const [i, input] of inputs.entries()) {
    const text = input.value.trim().normalize().toLowerCase();
    if (!text || (i && unique.has(text))) {
      input.setCustomValidity(!text ? 'Enter a value.' : 'Enter a different choice.');
      input.reportValidity();
      return;
    }
    if (i) unique.add(text);
  }
  const id = t.polls.push({ question, choices, votes: choices.map(() => 0) }) - 1;
  t.draft = null;
  ctx.mission('poll-created');
  closeEditor(t, ctx);
  document.getElementById('np-question-' + id)?.focus();
}

function manage(t, captain, ctx) {
  const action = captain ? 'Cancel trip' : 'Leave trip';
  const warning = captain
    ? 'Cancellation ends the trip for everyone and cancels pending invitations.'
    : 'Leaving removes your access to the trip. You can still check your own transfers in My payments.';
  return (
    back(ctx, 'overview', 'Overview') +
    head(captain ? 'Manage trip' : 'Trip settings') +
    fact(t.name, t.dates) +
    fact('Captain', names[captain ? 0 : 1]) +
    (captain && t.phase === 'Ongoing' ? row('review', 'Review before completion') : '') +
    `<section class="np-risk"><h2>${action}</h2><p>${warning}</p>
      ${button('confirm', action + '…')}<p role="status"></p>
      <dialog aria-labelledby="np-confirm">
        <h2 id="np-confirm">${action}?</h2><p>${t.name}</p><p>${warning}</p>
        <p>Preview only. No changes or messages will be sent.</p>
        <form method="dialog" class="np-actions">
          <button class="btn" autofocus>${captain ? 'Keep trip' : 'Stay on trip'}</button>
          <button class="btn danger" value="simulate">Simulate ${captain ? 'cancellation' : 'leaving'}</button>
        </form>
      </dialog>
    </section>`
  );
}

// The sample records Mai Anh's full contribution on each expense. No transfer is finalized.
function review(t, captain, ctx) {
  const { total, own, proposals, invites, activities } = tripSummary(ctx.trip);
  const closing = captain && t.phase === 'Ongoing';
  const amounts =
    fact('Group spending', money(total)) +
    fact('Contributed by you', money(total)) +
    fact('Missing contributions', money(0)) +
    fact('Your share', money(own)) +
    fact('Estimated amount due to you', money(total - own)) +
    (total
      ? '<p>No transfers yet. Once every expense is funded, finalizing locks expenses and proposal ' +
        'decisions and calculates transfers. Payments can be confirmed after completion.</p>'
      : '<p>No expenses to settle.</p>');
  if (!closing) return back(ctx, 'expenses', 'Expenses') + head('Settlement') + amounts;

  const open = t.tasks.filter((task) => !task[2]).length;
  // Earlier stops on the first day are marked done in the Hội An sample.
  const done = stops[0].filter(([time]) => time < now).length;
  const work =
    fact('Checklist', `${open} of ${t.tasks.length} unfinished`) +
    fact('Activities', `${activities - done} of ${activities} remaining`) +
    fact('Pending proposals', proposals) +
    fact('Pending invitations', invites) +
    '<p>Completion locks the checklist, itinerary and pending proposals, and cancels pending invitations. ' +
    'Unapproved proposals stay out of spending.</p>';
  return (
    back(ctx, 'manage', 'Manage trip') +
    head('Review before completion') +
    (total
      ? '<p>The captain must finalize settlement before completing this trip.</p>'
      : '<p>This trip can be completed without settlement.</p>') +
    disclosure(
      t,
      'review/money',
      'Settlement',
      amounts,
      total ? 'Required' : 'No expenses',
      ctx.detail === 'money',
    ) +
    disclosure(t, 'review/tasks', 'Outstanding work', work, 'Optional', ctx.detail === 'tasks')
  );
}

function page(t, captain, ctx) {
  switch (ctx.key) {
    case 'checklist':
      return checklist(t, captain);
    case 'documents':
      return (
        head('Documents') +
        t.documents
          .map(([name, date, text], i) => disclosure(t, 'document/' + i, name, `<p>${text}</p>`, date))
          .join('')
      );
    case 'polls':
      return polls(t, captain, ctx.detail);
    case 'manage':
      return manage(t, captain, ctx);
    case 'review':
      return review(t, captain, ctx);
    default:
      return globalPage(ctx);
  }
}

export function renderPage(root, ctx) {
  const t = trips[ctx.trip];
  const captain = ctx.role === 'captain';
  root.innerHTML = `<div class="np-page">${page(t, captain, ctx)}</div>`;
  const el = root.firstElementChild;
  for (const section of el.querySelectorAll('.np-poll')) {
    updateResults(section, t.polls[section.dataset.poll]);
  }
  const form = el.querySelector('.np-form');
  if (form) {
    el.onkeydown = (event) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        el.querySelector('[data-action="cancel-poll"]').click();
      }
    };
    form.oninput = () => {
      t.draft = [...form.querySelectorAll('input')].map((input) => {
        input.setCustomValidity('');
        return input.value;
      });
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      submitPoll(form, t, ctx);
    };
  }
  el.onchange = (event) => {
    const input = event.target;
    if (!input.matches('[data-task]:enabled')) return;
    t.tasks[input.dataset.task][2] = input.checked;
    const done = t.tasks.filter((task) => task[2]).length;
    el.querySelector('[role=status]').textContent = `${done} of ${t.tasks.length} done`;
    el.querySelector('.np-bar > span').style.transform = `scaleX(${done / t.tasks.length})`;
  };
  el.onclick = (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const [key, detail, destination] = target.dataset.action.split('/');
    if (key === 'back') return ctx.back(detail);
    if (key === 'polls' && detail === 'create') {
      t.editing = true;
      ctx.redraw();
      root.querySelector('[name=question]').focus();
      return;
    }
    if (key === 'cancel-poll') {
      closeEditor(t, ctx);
      root.querySelector('[data-action="polls/create"]')?.focus();
      return;
    }
    if (key === 'trip') return ctx.switchTrip(detail, destination);
    if (key === 'more' || key === 'less') {
      const draft = (t.draft ??= ['', '', '']);
      if (key === 'more') draft.push('');
      else draft.pop();
      ctx.redraw();
      root.querySelectorAll('[name=choice]')[draft.length - 2].focus();
      return;
    }
    if (key === 'vote') {
      const poll = t.polls[detail];
      if (poll.choice === Number(destination)) return;
      poll.choice = Number(destination);
      updateResults(target.closest('.np-poll'), poll);
      return;
    }
    if (key === 'confirm') {
      const dialog = el.querySelector('dialog');
      dialog.returnValue = '';
      dialog.onclose = () => {
        if (dialog.returnValue === 'simulate') {
          el.querySelector('[role=status]').textContent =
            'Simulation complete. The trip and your membership are unchanged.';
        }
        target.focus();
      };
      dialog.showModal();
      return;
    }
    if (key === 'document' || (key === 'review' && detail)) {
      const open = target.getAttribute('aria-expanded') !== 'true';
      target.setAttribute('aria-expanded', String(open));
      document.getElementById(target.getAttribute('aria-controls')).hidden = !open;
      if (open) (t.open ??= new Set()).add(target.dataset.action);
      else t.open?.delete(target.dataset.action);
      if (open && key === 'review') ctx.mission(detail === 'money' ? 'settlement' : 'outstanding');
      return;
    }
    ctx.go(key, detail);
  };
}
