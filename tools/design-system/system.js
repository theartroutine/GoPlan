import { curves, moveMarker } from './motion.js';
import { stops as itinerary, expenses, names } from './sample.js';
import { icon } from './icons.js';
import { mountControls } from './controls.js';
import { mountTrip } from './trip.js';

const $ = (selector) => document.querySelector(selector);
const chapters = {
  motion: [
    'Motion',
    'Activity',
    'Select a stop on the day ruler. Replay the same change with different timing.',
  ],
  typography: ['Typography', 'Type', 'Check Vietnamese names, times and balances in Be Vietnam Pro.'],
  color: [
    'Color',
    'Contrast',
    'Switch themes to inspect the same roles in daylight and at night. Select a value to copy it.',
  ],
  spacing: [
    'Spacing & icons',
    'Ruler',
    'A four-pixel base connects text, controls and larger reading areas.',
  ],
  components: [
    'Components',
    'SlidersHorizontal',
    'Try the controls with a real meeting point and a group of five.',
  ],
  dialogs: [
    'Dialogs & menus',
    'PanelsTopLeft',
    'Compare a focused decision with lightweight, contextual actions.',
  ],
  feedback: ['Feedback', 'CircleCheck', 'See how a task starts, finishes and recovers from an error.'],
  navigation: [
    'Navigation',
    'Route',
    'Try the Phase 2D prototype. Check that the trip name stays visible as you move between tasks.',
  ],
  data: ['Data & amounts', 'Wallet', 'Compare group costs with one person’s share across three expenses.'],
  trip: ['Phase 1 archive', 'ArrowUpRight', ''],
};
const groups = [
  ['Foundations', 'motion', 'typography', 'color', 'spacing'],
  ['Patterns', 'components', 'dialogs', 'feedback', 'navigation', 'data'],
];
const dark = matchMedia('(prefers-color-scheme: dark)');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let theme = dark.matches ? 'dark' : 'light';
let phone = false;
let section = 'motion';
let previous = section;
let cleanup;
const shell = $('#shell');
const content = $('#content');
const nav = $('#chapters');
const settings = $('#settings');
const base = document.documentElement;
const motion = { index: 3, from: 2, curve: 'Standard', duration: 200, instant: false };
const token = (name) =>
  getComputedStyle(base)
    .getPropertyValue('--' + name)
    .trim();
const button = (k, label, cls = 'btn') =>
  '<button type="button" class="' + cls + '" data-id="' + k + '">' + label + '</button>';
const switcher = (items, selected) =>
  '<div class="sys-switch">' +
  items
    .map(
      (n) =>
        '<button type="button" data-id="' +
        n +
        '" aria-pressed="' +
        (n === selected) +
        '">' +
        n +
        '</button>',
    )
    .join('') +
  '</div>';
const row = (heading, hint, body) =>
  '<section class="sys-row"><div><h3>' + heading + '</h3><p>' + hint + '</p></div>' + body + '</section>';
const pilot =
  location.port === '41861' ? 'http://' + location.hostname + ':41871/navigation/' : '../navigation/';
const preview = (tab = 'Overview', compact = false) =>
  pilot + (compact ? '?phone=compact' : '') + '#/hoi-an/' + tab.toLowerCase();
const link = (text, href) =>
  '<a class="sample-link" href="' + href + '">' + text + icon('ChevronRight') + '</a>';
const named = (name, text) => '<span>' + icon(name, 18) + text + '</span>';
const stops = itinerary[0];
function toolbar() {
  base.dataset.theme = theme;
  shell.classList.toggle('phone', phone);
  const trip = section === 'trip';
  shell.classList.toggle('in-trip', trip);
  settings.innerHTML =
    '<button class="theme" data-id="theme" aria-label="Dark theme" aria-pressed="' +
    (theme === 'dark') +
    '">' +
    icon(theme === 'light' ? 'Moon' : 'Sun') +
    '<span>' +
    (theme === 'light' ? 'Dark' : 'Light') +
    '</span></button>' +
    '<button class="screen" data-id="phone" aria-pressed="' +
    phone +
    '" aria-label="375 px preview">' +
    icon(phone ? 'Monitor' : 'Smartphone') +
    (phone ? 'Full width' : '375 px') +
    '</button>' +
    '<a class="sys-link" href="' +
    (trip ? '#' + previous : preview('Overview', phone)) +
    '">' +
    (trip ? icon('ArrowLeft', 16) + 'Design system' : 'Trip preview' + icon('ArrowUpRight', 16)) +
    '</a>';
}
settings.onclick = (event) => {
  const el = event.target.closest('button');
  if (!el) return;
  if (el.dataset.id === 'theme') theme = theme === 'dark' ? 'light' : 'dark';
  else phone = !phone;
  toolbar();
  settings.querySelector('[data-id="' + el.dataset.id + '"]').focus({ preventScroll: true });
  if (section === 'color') color($('#specimens'));
};
function navigation() {
  nav.innerHTML =
    groups
      .map(
        ([name, ...ids]) =>
          '<span class="chapter-group">' +
          name +
          '</span>' +
          ids
            .map(
              (id) =>
                '<a class="chapter" href="#' +
                id +
                '" ' +
                (section === id ? 'aria-current="page"' : '') +
                '>' +
                icon(chapters[id][1], 17) +
                chapters[id][0] +
                '</a>',
            )
            .join(''),
      )
      .join('') +
    '<select aria-label="Chapter">' +
    groups
      .map(
        ([name, ...ids]) =>
          '<optgroup label="' +
          name +
          '">' +
          ids
            .map(
              (id) =>
                '<option value="' +
                id +
                '" ' +
                (section === id ? 'selected' : '') +
                '>' +
                chapters[id][0] +
                '</option>',
            )
            .join('') +
          '</optgroup>',
      )
      .join('') +
    '</select>';
  nav.querySelector('select').onchange = (e) => (location.hash = e.target.value);
}
function render() {
  if (location.hash === '#content') {
    content.focus();
    return;
  }
  cleanup?.();
  const key = location.hash.slice(1);
  section = Object.hasOwn(chapters, key) ? key : 'motion';
  if (section !== 'trip') previous = section;
  toolbar();
  navigation();
  const [title, , intro] = chapters[section];
  document.title = title + ' | GoPlan Design System';
  content.innerHTML =
    section === 'trip'
      ? `<p class="annotation">Phase 1 archive. For current navigation, <a href="${preview()}">open the Phase 2D trip preview</a>.</p><div id="trip"></div>`
      : '<div class="introduction"><h1>' +
        title +
        '</h1><p>' +
        intro +
        '</p></div><div id="specimens"></div>';
  if (section === 'trip') {
    mountTrip($('#trip'));
    cleanup = undefined;
  } else {
    const demo =
      { motion: motionPage, typography, color, spacing, data, navigation: navigationPage }[section] ||
      mountControls;
    cleanup = demo($('#specimens'), section);
  }
  window.scrollTo(0, 0);
  content.focus({ preventScroll: true });
}
const position = (i) => {
  const [h, m] = stops[i][0].split(':').map(Number);
  return ((h + m / 60) / 24) * 100;
};
function scale() {
  const marks = Array.from({ length: 97 }, (_, j) => {
    const x = (j / 96) * 100 + '%',
      h = j % 24 === 0 ? 12 : j % 4 === 0 ? 8 : 4;
    return (
      '<line x1="' +
      x +
      '" x2="' +
      x +
      '" y1="' +
      (34 - h) +
      '" y2="' +
      (34 + h) +
      '" opacity="' +
      (h === 4 ? 0.23 : 0.6) +
      '"/>'
    );
  }).join('');
  return (
    '<div class="demo-scale"><svg stroke="currentColor" aria-hidden="true">' +
    marks +
    '</svg>' +
    [0, 6, 12, 18, 24]
      .map(
        (h) =>
          '<span class="demo-hour" style="--x:' +
          (h / 24) * 100 +
          '%">' +
          String(h).padStart(2, '0') +
          '</span>',
      )
      .join('') +
    stops
      .map(
        ([t, n], i) =>
          '<button class="demo-dot" data-id="stop' +
          i +
          '" style="--x:' +
          position(i) +
          '%" aria-label="' +
          t +
          ' ' +
          n +
          '" title="' +
          t +
          ' ' +
          n +
          '"></button>',
      )
      .join('') +
    '<span class="needle" aria-hidden="true">Selected</span></div>'
  );
}
function motionPage(root) {
  const m = motion;
  const arrow = (name, label, key) =>
    '<button data-id="' + key + '" aria-label="' + label + '">' + icon(name, 20) + '</button>';
  root.innerHTML =
    '<div class="motion-demo"><div class="demo-bar"><strong>Hội An & Đà Nẵng</strong>' +
    button('replay', icon('RotateCcw', 16) + 'Replay') +
    '</div>' +
    scale() +
    '<div class="demo-focus"><time></time><div class="stop-title" aria-live="polite"></div><div class="stepper">' +
    arrow('ChevronLeft', 'Previous stop', 'prev') +
    arrow('ChevronRight', 'Next stop', 'next') +
    '</div></div></div>' +
    '<div class="motion-controls">' +
    row('Easing', 'How the marker approaches a stop.', switcher(Object.keys(curves), m.curve)) +
    row(
      'Duration',
      'Compare a quick tap with a slower transition.',
      '<div class="speed"><input type="range" min="100" max="700" step="50" aria-label="Duration in milliseconds" value="' +
        m.duration +
        '"><output class="value"></output></div>',
    ) +
    row(
      'Reduced motion',
      'Your device preference takes priority.',
      switcher(['Follow device', 'Reduce'], m.instant ? 'Reduce' : 'Follow device'),
    ) +
    '<div class="curves"></div></div>' +
    link('Open the trip preview', preview());
  const needle = root.querySelector('.needle');
  const label = root.querySelector('.stop-title');
  const time = root.querySelector('time');
  const dots = [...root.querySelectorAll('.demo-dot')];
  const slider = root.querySelector('input');
  function controls() {
    const off = reduce.matches || m.instant;
    root.querySelector('output').textContent = off ? 'Instant' : m.duration + ' ms';
    slider.disabled = off;
    root.querySelectorAll('.sys-switch button').forEach((el) => {
      const id = el.dataset.id;
      el.setAttribute('aria-pressed', id === m.curve || id === (m.instant ? 'Reduce' : 'Follow device'));
      if (id in curves) el.disabled = off;
    });
    const fn = curves[m.curve];
    const points = Array.from({ length: 61 }, (_, i) => i * 4 + ',' + (46 - 40 * fn(i / 60))).join(' ');
    root.querySelector('.curves').innerHTML =
      '<div><h3>Travel over time</h3><svg viewBox="0 0 240 54" role="img" aria-label="' +
      (off ? 'Instant' : m.curve) +
      ' motion curve"><path stroke="var(--line)" fill="none" d="M0 6H240M0 46H240"/><polyline points="' +
      (off ? '0,46 0,6 240,6' : points) +
      '" stroke="var(--accent)" stroke-width="2" fill="none"/></svg></div><div><h3>' +
      (off ? 'Instant change' : m.curve) +
      '</h3><p class="annotation">' +
      (off
        ? 'The marker snaps to its destination. The time and place remain visible.'
        : {
            Standard: 'Fast at first, then gentle on arrival. Use for a change of selection.',
            Spring: 'A slight overshoot adds weight. Compare it here before using it in the product.',
            Linear: 'Constant speed. Useful for representing elapsed time.',
          }[m.curve]) +
      '</p></div>';
  }
  function show(play = false, replay = false) {
    const [t, n, p] = stops[m.index];
    const off = reduce.matches || m.instant;
    moveMarker(needle, position(m.index), {
      from: replay ? position(m.from) : undefined,
      duration: m.duration,
      curve: m.curve,
      instant: !play || off,
    });
    label.getAnimations().forEach((a) => a.cancel());
    time.textContent = t;
    label.innerHTML = `<h2>${n}</h2><p><span>${icon('MapPin', 16)}${p}</span><span>${icon('UserRound', 16)}${names[1]}</span></p>`;
    dots.forEach((el, i) => el.setAttribute('aria-pressed', m.index === i));
    if (play && !off) {
      label.animate(
        [
          { transform: 'translateY(4px)', opacity: 0.65 },
          { transform: 'none', opacity: 1 },
        ],
        { duration: Math.min(m.duration, 220), easing: token('ease') },
      );
    }
  }
  function pick(i) {
    if (i === m.index) return show(true, true);
    m.from = m.index;
    m.index = i;
    show(true);
  }
  root.onclick = (e) => {
    const k = e.target.closest('button')?.dataset.id;
    if (!k) return;
    if (k.startsWith('stop')) return pick(Number(k.at(-1)));
    if (k === 'prev' || k === 'next') return pick((m.index + (k === 'next' ? 1 : 3)) % 4);
    if (k in curves) m.curve = k;
    if (k === 'Reduce' || k === 'Follow device') m.instant = k === 'Reduce';
    controls();
    show(true, true);
  };
  root.onkeydown = (e) => {
    if (!e.target.matches('.demo-dot') || !['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    pick((dots.indexOf(e.target) + (e.key === 'ArrowRight' ? 1 : 3)) % 4);
    dots[m.index].focus();
  };
  slider.oninput = () => {
    m.duration = +slider.value;
    controls();
  };
  slider.onchange = () => show(true, true);
  const sync = () => {
    label.getAnimations().forEach((a) => a.cancel());
    controls();
    show();
  };
  reduce.addEventListener('change', sync);
  sync();
  return () => reduce.removeEventListener('change', sync);
}

function typography(root) {
  const roles = [
    ['Display', 'display', 500, '21:30'],
    ['Page title', 'title', 600, 'Hội An & Đà Nẵng'],
    ['Section', 'heading', 600, 'Thả đèn hoa đăng'],
    ['Body', 'body', 400, 'Meet Nam Trần at Cầu An Hội.'],
    ['Caption', 'caption', 400, 'Sunday, 13 December'],
  ];
  root.innerHTML =
    '<label for="example-text">Test your own text</label><input id="example-text" placeholder="Gặp nhau ở phố cổ" maxlength="100">' +
    roles
      .map(
        ([name, size, w, copy]) =>
          '<div class="font-line"><div class="font-info"><strong>' +
          name +
          '</strong><span>' +
          parseFloat(token(size)) * 16 +
          ' px / ' +
          w +
          '</span></div><output style="font-size:var(--' +
          size +
          ');font-weight:' +
          w +
          '">' +
          copy +
          '</output></div>',
      )
      .join('') +
    '<div class="system-block"><h2>Numbers that stay aligned</h2><p>Keep tabular digits for times, receipts and amounts. Allow Vietnamese tone marks room above and below the line.</p></div>';
  root.querySelector('input').oninput = (e) =>
    root
      .querySelectorAll('output')
      .forEach((line, i) => (line.textContent = e.target.value.trim() || roles[i][3]));
}
function color(root) {
  const palette = {
    paper: 'Page background',
    surface: 'Fields, dialogs and working examples',
    ink: 'Primary text and actions',
    muted: 'Supporting text and hour labels',
    line: 'Separators between related rows',
    edge: 'Input boundaries',
    soft: 'Selection and neutral feedback',
    accent: 'Time marker and keyboard focus',
    danger: 'Destructive actions and errors',
    success: 'Confirmed outcomes',
  };
  root.innerHTML =
    Object.entries(palette)
      .map(([key, desc]) => {
        const value = token(key);
        return (
          '<div class="color-row"><i style="--swatch:' +
          value +
          '"></i><strong>' +
          key[0].toUpperCase() +
          key.slice(1) +
          '</strong><button data-copy="' +
          value +
          '" title="Copy ' +
          value +
          '">' +
          value +
          icon('Copy', 15) +
          '</button><p>' +
          desc +
          '</p></div>'
        );
      })
      .join('') + '<div role="status" class="annotation"></div>';
  root.onclick = async (e) => {
    const el = e.target.closest('[data-copy]');
    if (!el) return;
    const v = el.dataset.copy;
    try {
      await navigator.clipboard.writeText(v);
      el.textContent = 'Copied';
      setTimeout(() => {
        el.innerHTML = v + icon('Copy', 15);
      }, 1300);
    } catch {
      root.querySelector('[role=status]').textContent = 'Copy this value manually: ' + v;
    }
  };
}
function spacing(root) {
  const gaps = {
    step: 'Icon to label adjustment',
    'space-sm': 'Within a control',
    'space-md': 'Field groups',
    'space-lg': 'Related sections',
    'space-xl': 'Page regions',
  };
  const glyphs = {
    CalendarDays: 'Dates',
    MapPin: 'Meeting point',
    Wallet: 'Expenses',
    Users: 'Members',
    MessageCircle: 'Chat',
    Images: 'Photos',
  };
  root.innerHTML =
    Object.entries(gaps)
      .map(
        ([k, v]) =>
          '<div class="space"><strong>' +
          token(k) +
          '</strong><i style="width:var(--' +
          k +
          ')"></i><span>' +
          v +
          '</span></div>',
      )
      .join('') +
    '<section class="system-block"><h2>Icons</h2><div class="symbols">' +
    Object.entries(glyphs)
      .map(([k, v]) => named(k, v))
      .join('') +
    '</div><p style="margin-top:22px">Use Lucide at 16 to 20 px. Pair unfamiliar actions with labels. Give touch controls at least 44 px when space permits.</p></section>';
}
function navigationPage(root) {
  const groups = [
    ['Overview', 'Timeline', 'Expenses', 'Chat', 'Members'],
    ['Polls', 'Checklist', 'Documents', 'Photos', 'Memories'],
  ];
  root.innerHTML = `
    <div class="nav-guide">
      <nav class="nav-draft desktop-guide" aria-label="Hội An trip preview">
        ${groups.map((tabs) => '<div>' + tabs.map((tab) => link(tab, preview(tab))).join('') + '</div>').join('')}
      </nav>
      <div>
        <section class="desktop-guide">
          <h2>Desktop B is approved</h2>
          <p>Keep global links at the top and trip tabs in the left rail. Mark the current tab. Give Chat the full workspace and keep its draft when someone checks Timeline.</p>
        </section>
        <section>
          <h2>Compact mobile trial</h2>
          <p>Overview, Timeline, Expenses and Chat stay visible. Open Menu to find the other six destinations in one sheet.</p>
          <p>Start a draft in Chat, check Timeline and return. Can you still see your draft?</p>
          ${link('Try compact Overview', preview('Overview', true))}
          ${link('Try compact Chat', preview('Chat', true))}
        </section>
        <section>
          <h2>Interaction cues</h2>
          <p>A leading down or up chevron expands or folds details here. A trailing right chevron opens a destination. A left arrow names the way back.</p>
          <p>Pair a plus with a verb to start an edit. Show errors beside the field. After a vote, update the check mark, counts and percentages in place.</p>
        </section>
      </div>
    </div>
    ${row('Planning', 'Show the organizer which day still needs a plan.', '')}
    ${row('Ongoing', 'Show the next meeting, location and host before earlier activities.', '')}
    ${link('Explore the trip', preview())}`;
}
function data(root) {
  const items = expenses;
  const cash = (n) => n.toLocaleString('vi-VN') + ' ₫';
  root.innerHTML =
    '<div class="sys-row"><h2>Hội An & Đà Nẵng</h2>' +
    switcher(['Total', 'Per person'], 'Total') +
    '</div><div id="ledger"></div>' +
    link('Open expenses', preview('Expenses'));
  const draw = (per) => {
    root
      .querySelectorAll('button')
      .forEach((el) => el.setAttribute('aria-pressed', el.dataset.id === (per ? 'Per person' : 'Total')));
    const sum = items.reduce((s, row) => s + row[1], 0);
    $('#ledger').innerHTML =
      items
        .concat([['All expenses', sum]])
        .map(
          ([label, value]) =>
            '<div class="sys-row"><div>' +
            label +
            '</div><strong>' +
            cash(value / (per ? 5 : 1)) +
            '</strong></div>',
        )
        .join('') +
      '<p class="annotation" style="margin-bottom:24px">Five equal shares. This preview shows costs before transfers.</p>';
  };
  root.onclick = (e) => {
    if (e.target.matches('button')) draw(e.target.dataset.id !== 'Total');
  };
  draw(false);
}
document.querySelector('.skip').onclick = (e) => {
  e.preventDefault();
  content.focus();
};
window.addEventListener('hashchange', render);
render();
