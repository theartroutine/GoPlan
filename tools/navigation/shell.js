import { icon } from '../design-system/icons.js';
import { routes, trip as hoiAn } from '../design-system/sample.js';
import { renderTrip, resetTrip } from './trip.js';
import { renderPage, resetPage } from './pages.js';

const $ = (selector) => document.querySelector(selector);
const device = $('#device');
const view = $('#view');
const role = $('#role');
const chooser = $('#trip-chooser');
const guide = $('#missions');
const trips = {
  'hoi-an': [hoiAn, 'Ongoing'],
  'da-lat': ['Cuối tuần ở Đà Lạt', 'Planning'],
};
const globalKeys = ['trips', 'friends', 'payments', 'notifications', 'profile', 'settings', 'create'];
const frequent = ['overview', 'timeline', 'expenses', 'chat', 'members'];
const group = ['polls', 'checklist', 'documents', 'photos', 'memories'];
const parentSection = { review: 'expenses', manage: 'members' };
const localKeys = [...frequent, ...group, ...Object.keys(parentSection)];
const tripKeys = Object.keys(routes).map((name) => name.toLowerCase());
const toolPaths = {
  polls: 'M3 3v16a2 2 0 0 0 2 2h16M8 16v-5m5 5V5m5 11V8',
  checklist: 'M3 6l2 2 4-5M3 16l2 2 4-5M13 6h8m-8 10h8',
  documents: 'M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v7h7M8 13h8m-8 4h6',
};
const label = (key) =>
  ['trips', 'payments'].includes(key) ? 'My ' + key : key[0].toUpperCase() + key.slice(1);
const positions = new Map();
const timelineDays = new Map();
let current;
let cleanup;

function path(trip, key, detail = '') {
  const prefix = globalKeys.includes(key) ? '' : trip + '/';
  return '#/' + prefix + key + (detail ? '/' + encodeURIComponent(detail) : '');
}

function route(hash) {
  const [first, second, ...rest] = hash.slice(2).split('/');
  const local = Object.hasOwn(trips, first);
  const trip = local ? first : (history.state?.trip ?? current?.trip ?? 'hoi-an');
  const key = local ? second : first;
  const detail = (local ? rest : [second, ...rest]).join('/');
  if (hash.startsWith('#/') && (local ? localKeys : globalKeys).includes(key)) {
    try {
      return { trip, key, detail: decodeURIComponent(detail) };
    } catch {
      // An incomplete URL escape falls back to a known destination.
    }
  }
  return { trip: 'hoi-an', key: 'overview', detail: '' };
}

function pageLabel({ key, trip, detail }) {
  if (key === 'create') return 'New trip';
  if (key === 'manage') return role.value === 'captain' ? 'Manage trip' : 'Trip settings';
  if (key === 'review') {
    if (detail === 'money' || role.value !== 'captain' || trips[trip][1] !== 'Ongoing') return 'Settlement';
    return detail === 'tasks' ? 'Outstanding work' : 'Review before completion';
  }
  return label(key);
}

function sectionLink(key) {
  const symbol = toolPaths[key]
    ? `<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-linecap="round"
        stroke-linejoin="round" stroke-width="1.7" fill="none" aria-hidden="true"><path d="${toolPaths[key]}"/></svg>`
    : icon(routes[label(key)]);
  return link(key, symbol);
}

function link(key, symbol = '') {
  const active = (parentSection[current.key] ?? current.key) === key ? ' aria-current="page"' : '';
  const detail = key === 'timeline' ? timelineDays.get(current.trip) : '';
  const text =
    key === 'documents'
      ? '<span class="full-name">Documents</span><span class="short-name">Docs</span>'
      : label(key);
  return `<a href="${path(current.trip, key, detail)}" aria-label="${label(key)}"${active}>${symbol}${text}</a>`;
}

function masthead() {
  const { trip, key } = current;
  const local = localKeys.includes(key);
  const [name, status] = trips[trip];
  device.classList.toggle('in-trip', local);
  chooser.hidden = $('#destinations').hidden = !local;
  $('#trip-chooser summary').innerHTML =
    `<span>${name}<small>${status}</small></span>${icon('ChevronDown', 16)}`;
  $('#trip-chooser summary').setAttribute('aria-label', `Switch trip, ${name}, ${status}`);
  $('#trip-chooser nav').innerHTML =
    Object.entries(trips)
      .map(
        ([id, [title, phase]]) =>
          `<a href="${path(id, 'overview')}" ${id === trip ? 'aria-current="true"' : ''}>
      <span>${title}<small>${phase}</small></span>${id === trip ? icon('Check') : ''}
    </a>`,
      )
      .join('') + `<a href="#/trips">View all trips ${icon('ChevronRight', 16)}</a>`;

  const globalLinks = globalKeys
    .slice(0, 3)
    .map((key) => link(key))
    .join('');
  $('#global-links').innerHTML = globalLinks;
  $('#account nav').innerHTML = `<div class="phone-links">${globalLinks}</div>
    ${link('profile', icon('UserRound'))}${link('settings', icon('SlidersHorizontal'))}`;
  if (key === 'notifications') $('#alerts').setAttribute('aria-current', 'page');
  else $('#alerts').removeAttribute('aria-current');
  $('#account').classList.toggle('selected', ['profile', 'settings'].includes(key));
  $('#frequent').innerHTML = frequent.map(sectionLink).join('');
  $('#group').innerHTML = group.map(sectionLink).join('');
  const title = pageLabel(current) + (local ? ' · ' + name : '');
  document.title = title + ' · GoPlan';
  view.setAttribute('aria-label', title);
}

function mount({ redraw = false, returning = false, reset = false } = {}) {
  const previous = view.scrollTop;
  cleanup?.();
  if (reset) {
    resetTrip(current.trip);
    resetPage(current.trip);
    timelineDays.delete(current.trip);
    for (const hash of positions.keys()) {
      if (hash.startsWith('#/' + current.trip + '/') || hash === current.hash) positions.delete(hash);
    }
  }
  view.replaceChildren();
  if (!redraw) masthead();
  const render = tripKeys.includes(current.key) ? renderTrip : renderPage;
  const saved = positions.get(current.hash);
  const ctx = {
    ...current,
    role: role.value,
    go,
    switchTrip,
    back,
    returnLabel: history.state?.caller ? pageLabel(route(history.state.caller)) : '',
    mission,
    redraw: () => mount({ redraw: true }),
  };
  cleanup = render(view, ctx);
  view.scrollTop = redraw ? previous : (saved?.scroll ?? 0);
  if (!redraw) {
    const caller =
      returning && saved?.action && view.querySelector(`[data-action="${CSS.escape(saved.action)}"]`);
    if (!view.contains(document.activeElement)) {
      const target = caller && caller.getClientRects().length ? caller : view;
      target.focus({ preventScroll: true });
    }
    mission(current.key);
  }
}

function navigate(target, { returning = false, replace = false, reset = false } = {}) {
  const { trip, key, detail = '' } = target;
  const hash = path(trip, key, detail);
  if (current) {
    positions.set(current.hash, {
      scroll: view.scrollTop,
      action: view.contains(document.activeElement) ? document.activeElement.dataset.action : undefined,
    });
  }
  closeMenus();
  if (guide.open) guide.close();
  if (returning || replace || current?.hash === hash) {
    history.replaceState({ trip, caller: history.state?.caller }, '', hash);
  } else {
    history.pushState({ trip, caller: current?.hash }, '', hash);
  }
  current = { trip, key, detail, hash };
  if (key === 'timeline' && (!detail || /^day-[012]$/.test(detail))) timelineDays.set(trip, detail);
  mount({ returning, reset });
}

function switchTrip(trip, key = 'overview', detail = '') {
  navigate({ trip, key, detail });
}

function go(key, detail = '', { replace = false } = {}) {
  const destination = path(current.trip, key, detail);
  if (replace && destination === history.state?.caller) {
    // Retire submitted forms. Read-only details can still be revisited with Forward.
    const form = view.querySelector('form');
    if (form) {
      history.replaceState(history.state, '', destination);
      form.setAttribute('inert', '');
    }
    history.back();
    return;
  }
  navigate({ trip: current.trip, key, detail }, { replace });
}

function back(fallbackKey = 'overview') {
  if (history.state?.caller) history.back();
  else navigate({ trip: current.trip, key: fallbackKey }, { replace: true });
}

function closeMenus(except) {
  for (const menu of document.querySelectorAll('#masthead details[open]')) {
    if (menu !== except) menu.open = false;
  }
}

document.addEventListener('pointerdown', (event) => closeMenus(event.target.closest('#masthead details')));
document.addEventListener('focusin', (event) => closeMenus(event.target.closest('#masthead details')));
document.addEventListener('keydown', (event) => {
  const menu = $('#masthead details[open]');
  if (menu && event.key === 'Escape') {
    closeMenus();
    menu.querySelector('summary').focus();
  }
});
$('.skip').addEventListener('click', (event) => {
  event.preventDefault();
  view.focus();
});
device.addEventListener('click', (event) => {
  const anchor = event.target.closest('#masthead a, #destinations a');
  if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
    return;
  event.preventDefault();
  navigate(route(anchor.hash));
});
history.scrollRestoration = 'manual';
window.addEventListener('popstate', () => {
  syncPhoneLink();
  navigate(route(location.hash), { returning: true });
});

// The guide observes named outcomes only. Drafts, field values and interaction logs stay out of the counter.
const tasks = [
  {
    title: 'Join the group',
    start: 'trips',
    text: 'You just joined the Hội An trip. Use the trip tabs to check the schedule and find what to pack.',
    goals: ['schedule-inspected', 'checklist'],
  },
  {
    title: 'Meet tonight',
    text: 'Find tonight’s meeting time, place and host in Hội An. Then open the group chat.',
    goals: ['chat'],
  },
  {
    title: 'Plan a free day',
    trip: 'da-lat',
    role: 'captain',
    text: 'For the Đà Lạt trip, add a stop for 20 Dec, invite a friend and create a poll.',
    goals: ['stop-added', 'invited', 'poll-created'],
  },
  {
    title: 'Share a cost',
    role: 'captain',
    text: 'Record a taxi ride in Hội An after checking the split between travelers.',
    goals: ['expense-added'],
  },
  {
    title: 'Keep your place',
    start: 'chat',
    text: 'Type a message without sending it. Check the schedule, then return to your draft.',
    goals: ['chat-draft', 'timeline', 'draft-restored'],
    ordered: true,
  },
  {
    title: 'Prepare to finish',
    role: 'captain',
    text: 'Can this trip finish now? Check what is owed and what still needs doing.',
    goals: ['settlement', 'outstanding'],
  },
];
const outcomes = {
  'schedule-inspected': 'Check the trip schedule',
  timeline: 'Check the schedule',
  checklist: 'Find what to pack',
  chat: 'Open the group chat',
  'stop-added': 'Add a stop',
  invited: 'Invite a friend',
  'poll-created': 'Create a poll',
  'expense-added': 'Save the expense',
  'chat-draft': 'Type a draft',
  'draft-restored': 'Return to your draft',
  settlement: 'Check what is owed',
  outstanding: 'Find what is left to do',
};
const results = tasks.map(() => ({}));
let run;

function progress() {
  const status = $('#progress');
  if (!run) {
    status.textContent = '';
    return;
  }
  const state = run.done ? 'Complete' : `${run.hits.size}/${run.task.goals.length} steps`;
  status.textContent = `Task ${run.index + 1} · ${state} · ${run.count} action${run.count === 1 ? '' : 's'}`;
}

function endRun(reason = 'Run ended.') {
  if (!run) return;
  $('#progress').textContent = run.done ? '' : reason + ' Start again in Task guide.';
  run = null;
}

function mission(eventName) {
  if (!run || run.done || current.trip !== (run.task.trip ?? 'hoi-an')) return;
  const { goals, ordered } = run.task;
  if (eventName === 'timeline' && goals.includes('schedule-inspected')) eventName = 'schedule-inspected';
  if (!goals.includes(eventName) || (ordered && eventName !== goals[run.hits.size])) return;
  run.hits.add(eventName);
  if (run.hits.size === goals.length) {
    run.done = true;
    const counts = (results[run.index][device.clientWidth] ??= {});
    counts[device.dataset.layout] = run.count;
  }
  progress();
}

function countAction(event) {
  if (!run || run.done) return;
  if (event.type === 'click') {
    const control = event.target.closest('a, button, summary, input, select, textarea, [role="button"]');
    if (!control || (control.type === 'submit' && control.form)) return;
  }
  run.count++;
  progress();
}
device.addEventListener('click', countAction, true);
device.addEventListener('submit', countAction, true);

function checklist() {
  return (
    run.task.goals
      .map((goal) => {
        const done = run.hits.has(goal);
        return `<p class="step"><b class="${done ? 'done' : ''}">${done ? 'Done' : 'To do'}</b>${outcomes[goal]}</p>`;
      })
      .join('') + '<button class="btn primary" data-continue>Continue</button>'
  );
}

function renderGuide() {
  $('#missions ol').innerHTML = tasks
    .map((task, index) => {
      const active = run?.index === index;
      const pending = active && !run.done;
      const scores = Object.entries(results[index])
        .flatMap(([width, counts]) =>
          ['a', 'b']
            .filter((layout) => layout in counts)
            .map((layout) => {
              const count = counts[layout];
              return `<p><small>${layout.toUpperCase()} · ${count} action${count === 1 ? '' : 's'}</small> at ${width} px</p>`;
            }),
        )
        .join('');
      return `<li${pending ? ' aria-current="step"' : ''}><div><strong>${task.title}</strong>
      <button class="btn" data-start="${index}" aria-label="${active ? 'Restart' : 'Start'} task ${index + 1}">${active ? 'Restart' : 'Start'}</button></div>
      <p>${task.text}</p>${pending ? checklist() : ''}${scores}</li>`;
    })
    .join('');
}
$('#guide').onclick = () => {
  renderGuide();
  guide.showModal();
  const resume = $('#missions [data-continue]');
  if (resume) {
    resume.closest('li').scrollIntoView({ block: 'center' });
    resume.focus({ preventScroll: true });
  } else guide.scrollTop = 0;
};
$('#missions ol').onclick = (event) => {
  if (event.target.closest('[data-continue]')) return guide.close();
  const button = event.target.closest('[data-start]');
  if (!button) return;
  const index = Number(button.dataset.start);
  const task = tasks[index];
  role.value = task.role ?? 'member';
  run = { index, task, hits: new Set(), count: 0, done: false };
  progress();
  navigate({ trip: task.trip ?? 'hoi-an', key: task.start ?? 'overview' }, { reset: true });
};
$('#guide-close').innerHTML = icon('X');
$('#guide-close').onclick = () => guide.close();

$('#lab-toggle').innerHTML = icon('SlidersHorizontal', 16) + '<span>Prototype</span>';
$('#lab-toggle').onclick = (event) => {
  $('#tools').hidden = !$('#tools').hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!$('#tools').hidden));
};
// The preview can be narrower than the window. Match the device container query in shell.css.
const layoutMode = () => (device.getBoundingClientRect().width <= 850 ? 'phone' : 'desktop');
const layouts = { desktop: 'b', phone: 'a' };
const choices = document.querySelectorAll('.variants button');
const phone = new URLSearchParams(location.search).get('phone');
const linkedPhone = phone === 'a' || phone === 'b';
if (linkedPhone) {
  layouts.phone = phone;
  device.classList.add('phone');
}
let previousWidth = device.clientWidth;

function syncPhoneLink() {
  if (!linkedPhone) return;
  const url = new URL(location.href);
  if (device.classList.contains('phone')) url.searchParams.set('phone', layouts.phone);
  else url.searchParams.delete('phone');
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}

function syncLayout() {
  const width = device.clientWidth;
  if (width !== previousWidth) {
    previousWidth = width;
    if (run) {
      endRun('Preview width changed. Run ended.');
      if (guide.open) {
        renderGuide();
        $('#guide-close').focus({ preventScroll: true });
      }
    }
  }
  const layout = layouts[layoutMode()];
  device.dataset.layout = layout;
  for (const choice of choices) {
    choice.setAttribute('aria-pressed', String(choice.dataset.layout === layout));
  }
  $('#width').setAttribute('aria-pressed', String(device.classList.contains('phone')));
}

$('#width').innerHTML = icon('Smartphone', 16) + '<span>375 px</span>';
$('#width').onclick = () => {
  device.classList.toggle('phone');
  syncLayout();
  syncPhoneLink();
};
$('#theme').innerHTML = icon('Moon', 16);
$('#theme').onclick = (event) => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  event.currentTarget.setAttribute('aria-pressed', String(dark));
  event.currentTarget.innerHTML = icon(dark ? 'Sun' : 'Moon', 16);
};
for (const button of choices) {
  button.onclick = () => {
    if (device.dataset.layout === button.dataset.layout) return;
    layouts[layoutMode()] = button.dataset.layout;
    syncLayout();
    syncPhoneLink();
    endRun();
  };
}
role.onchange = () => {
  endRun();
  const key = current.key === 'manage' ? 'overview' : current.key;
  navigate({ trip: current.trip, key }, { replace: true });
};
$('#account summary').innerHTML = icon('UserRound', 20) + '<span>Account</span>' + icon('ChevronDown', 14);
syncLayout();
new ResizeObserver(syncLayout).observe(device);
navigate(route(location.hash), { replace: true });
