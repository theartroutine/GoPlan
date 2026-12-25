// Run with the isolated tools site already served on loopback.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { chromium } = createRequire(resolve(__dirname, '../frontend/package.json'))('@playwright/test');
const url = 'http://127.0.0.1:41871/navigation/';
const direct = ['Overview', 'Timeline', 'Expenses', 'Chat'];
const secondary = ['Polls', 'Checklist', 'Documents', 'Members', 'Photos', 'Memories'];
const sections = [...direct, 'Members', 'Polls', 'Checklist', 'Documents', 'Photos', 'Memories'];

async function compareLayouts(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(4000);
  const choose = (layout) => page.click(`button[data-layout="${layout}"]`);
  const resize = (width) => page.setViewportSize({ width, height: 800 });
  async function expectLayout(layout, width, preview = false) {
    await page.locator(`#device[data-layout="${layout}"]`).waitFor();
    assert.equal(await page.locator('#device').evaluate((el) => el.clientWidth), width);
    assert.equal(await page.getAttribute('#width', 'aria-pressed'), String(preview));
    const compact = layout === 'compact';
    assert.equal(await page.locator('#menu-toggle').isVisible(), compact);
    assert.deepEqual(
      await page.locator('.variants [aria-pressed=true]:visible').allInnerTexts(),
      compact ? [] : [layout.toUpperCase()],
    );
  }

  try {
    await page.goto(url + '#/hoi-an/chat');
    await expectLayout('b', 1280);
    await page.click('#width');
    await expectLayout('compact', 375, true);
    await page.click('#width');
    await expectLayout('b', 1280);
    await choose('a');
    await expectLayout('a', 1280);
    const message = page.getByRole('textbox', { name: 'Message' });
    await message.fill('Draft across sizes');
    await resize(850);
    await expectLayout('compact', 850);
    await resize(851);
    await expectLayout('a', 851);
    assert(await message.evaluate((el) => el === document.activeElement));
    assert.equal(await message.inputValue(), 'Draft across sizes');
    await choose('b');
    await resize(375);
    await expectLayout('compact', 375);
    await page.click('#menu-toggle');
    await resize(1280);
    await expectLayout('b', 1280);
    await page.locator('#trip-menu').waitFor({ state: 'hidden' });
    await resize(375);
    await expectLayout('compact', 375);
    assert.equal(await message.inputValue(), 'Draft across sizes');

    for (const width of [375, 1280]) {
      await resize(width);
      for (const alias of ['compact', 'a', 'b']) {
        await page.goto(url + '?phone=' + alias + '#/hoi-an/overview');
        await expectLayout('compact', 375, true);
        await page.click('#frequent a[href="#/hoi-an/timeline"]');
        await page.goBack();
        await page.waitForURL(url + '?phone=compact#/hoi-an/overview');
        await expectLayout('compact', 375, true);
        if (width === 1280) {
          await page.click('#width');
          await expectLayout('b', 1280);
          assert.equal(page.url(), url + '#/hoi-an/overview');
        }
      }
    }
    await page.goto(url + '#/da-lat/overview');
    await page.locator('#trip-chooser summary', { hasText: 'Đà Lạt' }).waitFor();
    assert.equal(page.url(), url + '#/da-lat/overview');
  } finally {
    await page.close();
  }
}

// A browser can send a scroll event before the resize observer runs. Force that order on a new
// page, with the height limit the shell applies above a keyboard.
async function checkChatResize(browser) {
  const page = await browser.newPage({ viewport: { width: 375, height: 640 }, hasTouch: true });
  page.setDefaultTimeout(4000);
  try {
    await page.goto(url + '#/hoi-an/chat');
    const message = page.getByRole('textbox', { name: 'Message' });
    await message.fill('Meet at the bridge?');
    // After the chat grows, scroll anchoring can restore the end by itself and hide the problem.
    await page.addStyleTag({ content: '[role=log] { overflow-anchor: none }' });
    const log = page.getByRole('log');
    const move = (change) =>
      log.evaluate(async (el, { height, top }) => {
        const below = () => el.scrollHeight - el.clientHeight - el.scrollTop;
        if (height) document.body.style.maxHeight = height + 'px';
        if (top !== undefined) el.scrollTop = top;
        const early = below();
        if (height) el.dispatchEvent(new Event('scroll'));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { early, top: el.scrollTop, below: below() };
      }, change);
    const follows = async (heights) => {
      for (const height of heights) {
        const { early, below } = await move({ height });
        if (height === 400) assert(early >= 2, 'The smaller chat must start above its end');
        assert(below < 2);
      }
    };
    await follows([540, 400, 600, 400]);
    // Someone reading earlier messages stays there, also when they scroll as the height changes.
    assert.equal((await move({ height: 540, top: 50 })).top, 50);
    for (const height of [460, 400, 460]) assert.equal((await move({ height })).top, 50);
    // From the latest message the chat follows again.
    await move({ top: 10000 });
    await follows([400, 540, 400]);
    assert.equal((await move({ height: 300, top: 50 })).top, 50);
    assert(await message.evaluate((el) => el === document.activeElement));
    assert.equal(await message.inputValue(), 'Meet at the bridge?');
  } finally {
    await page.close();
  }
}

async function checkChoices(controls, names, viewport) {
  assert.deepEqual(await controls.allInnerTexts(), names);
  const boxes = await controls.evaluateAll((items) =>
    items.map((item) => {
      const { left, right, top, bottom } = item.getBoundingClientRect();
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      return { left, right, top, bottom, reachable: item.contains(hit) };
    }),
  );
  for (const [index, box] of boxes.entries()) {
    assert(
      box.reachable &&
        box.left >= 0 &&
        box.right <= viewport.width &&
        box.top >= 0 &&
        box.bottom <= viewport.height,
      names[index] + ' not immediately reachable',
    );
    if (viewport.width === 375) {
      assert(box.right - box.left >= 44 && box.bottom - box.top >= 44, names[index] + ' touch target');
    }
  }
  return boxes;
}

async function exercise(browser, layout) {
  const phone = layout === 'compact';
  const width = phone ? 375 : 1280;
  const label = phone ? 'Compact' : layout.toUpperCase();
  const viewport = { width, height: phone ? 812 : 800 };
  const page = await browser.newPage({ viewport, hasTouch: phone });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (!response.ok() && response.status() !== 304) errors.push(response.url());
  });
  const view = page.locator('#view');
  const nav = page.locator('#destinations');
  const menu = page.locator('dialog#trip-menu');
  const toggle = page.locator('#menu-toggle');
  const role = page.locator('#role');
  const message = view.getByRole('textbox', { name: 'Message' });
  const bill = view.locator('[data-form="bill"]');
  const action = (key) => view.locator(`[data-action="${key}"]`);
  const duplicateTools = view.locator(
    '[data-action^="polls"], [data-action="checklist"], [data-action="documents"], [data-action="contact"]',
  );
  // Count explicit activations only. Form filling, typing and guide setup are excluded.
  const counts = [];
  let clicks = 0;
  async function press(control) {
    if (phone) await control.tap();
    else await control.click();
    clicks++;
  }
  async function openMenu() {
    const before = page.url();
    await press(toggle);
    await page.locator('dialog#trip-menu:modal').waitFor();
    assert.equal(page.url(), before);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert(await menu.evaluate((el) => el.contains(document.activeElement)));
  }
  async function visit(name) {
    const viaMenu = phone && secondary.includes(name);
    if (viaMenu) await openMenu();
    const target = viaMenu ? menu : nav;
    await press(target.getByRole('link', { name, exact: true }));
    if (viaMenu) {
      assert(await menu.isHidden());
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert(await view.evaluate((el) => el === document.activeElement));
    }
  }
  const submit = () => press(view.locator('form button.primary'));
  const fill = (name, value) => view.locator(`[name="${name}"]`).fill(value);
  const numbers = async (selector) =>
    (await view.locator(selector).allInnerTexts()).map((amount) => Number(amount.replace(/\D/g, '')));
  const route = (path) => assert.equal(page.url(), url + '#/' + path);
  async function fillBill(name, amount) {
    await press(action('expenses/add'));
    route('hoi-an/expenses');
    assert(await view.locator('.nt-totals').isVisible());
    await bill.locator('[name=name]').fill(name);
    await bill.locator('[name=amount]').fill(amount);
  }
  async function checkDisclosure(control, expected) {
    const before = page.url();
    const panel = view.locator('#' + (await control.getAttribute('aria-controls')));
    assert.equal(await control.getAttribute('aria-expanded'), 'false');
    await press(control);
    assert.equal(page.url(), before);
    assert.equal(await control.getAttribute('aria-expanded'), 'true');
    assert(await panel.isVisible());
    assert.match(await panel.innerText(), expected);
    await press(control);
    assert.equal(page.url(), before);
    assert.equal(await control.getAttribute('aria-expanded'), 'false');
    assert(await panel.isHidden());
  }
  async function openTools() {
    if (!phone) return;
    if (await toggle.isVisible()) await openMenu();
    else await press(page.locator('#account summary'));
    const prototype = page.locator('#lab-toggle');
    if ((await prototype.getAttribute('aria-expanded')) === 'false') await press(prototype);
    assert(await role.isVisible());
  }
  async function openGuide() {
    await openTools();
    await press(page.locator('#guide'));
  }
  async function start(number, path, expectedRole = 'member') {
    await openGuide();
    await press(page.locator(`#missions [data-start="${number - 1}"]`));
    await page.locator('#missions').waitFor({ state: 'hidden' });
    await menu.waitFor({ state: 'hidden' });
    route(path);
    assert.equal(await role.inputValue(), expectedRole);
    clicks = 0;
  }
  async function checkPrompt(number, expectedRole) {
    await start(number, 'hoi-an/overview', expectedRole);
    await openGuide();
    const prompt = await page.locator('#missions li[aria-current=step]').innerText();
    assert.doesNotMatch(prompt, /21:30|Cầu An Hội|Nam Trần|settlement|outstanding work/i);
    await press(page.locator('[data-continue]'));
    await menu.waitFor({ state: 'hidden' });
  }
  async function finish(number) {
    const status = await page.innerText('#progress');
    assert.equal(status, `Task ${number} · Complete · ${clicks} action${clicks === 1 ? '' : 's'}`);
    counts.push(clicks);
  }

  try {
    await page.goto(url);
    assert.equal(await page.getAttribute('#device', 'data-layout'), phone ? 'compact' : 'b');
    if (phone) {
      assert(await page.locator('#lab').isHidden());
      assert(await page.getByRole('button', { name: 'Menu', exact: true }).isVisible());
      const dock = await checkChoices(nav.locator('a:visible, #menu-toggle'), [...direct, 'Menu'], viewport);
      const bottom = await view.evaluate((el) => el.getBoundingClientRect().bottom);
      assert(dock.every((box) => box.top >= bottom && box.top === dock[0].top));
      await openMenu();
      await checkChoices(menu.locator('a:visible'), secondary, viewport);
      assert(await page.locator('#guide').isHidden());
      await page.keyboard.press('Escape');
      await page.locator('#menu-toggle:focus').waitFor();
      assert(await menu.isHidden());
      route('hoi-an/overview');
    } else {
      await press(page.locator(`button[data-layout="${layout}"]`));
      assert.equal(await page.getAttribute('#device', 'data-layout'), layout);
      const boxes = await checkChoices(nav.locator('a:visible'), sections, viewport);
      assert.equal(boxes[0].left === boxes[1].left, layout === 'b');
    }
    for (const name of sections) {
      await visit(name);
      route('hoi-an/' + name.toLowerCase());
      const viaMenu = phone && secondary.includes(name);
      if (phone) assert.equal(await toggle.evaluate((el) => el.hasAttribute('data-active')), viaMenu);
      if (viaMenu) assert.equal(await page.innerText('#trip-chooser summary small'), name);
      const current = (viaMenu ? menu : nav).locator('a[aria-current=page]');
      assert.equal(await current.getAttribute('href'), '#/hoi-an/' + name.toLowerCase());
      if (name === 'Chat') {
        assert(await view.getByRole('log').isVisible());
        assert(await message.isVisible());
        assert(await view.getByRole('button', { name: 'Send message' }).isVisible());
        assert.equal(await view.locator('h1, header, a, [data-action]').count(), 0);
        const fullChat = await view.evaluate((el) => {
          const chat = el.querySelector('.nt-chat');
          return (
            chat.children.length === 2 &&
            Math.abs(chat.clientHeight - el.clientHeight) <= 1 &&
            Math.abs(chat.clientWidth - el.clientWidth) <= 1
          );
        });
        assert(fullChat, 'Chat must fill the view with just the conversation and composer');
      } else {
        assert.equal(await view.locator('h1').innerText(), name === 'Overview' ? 'Sunday, 13 Dec' : name);
      }
      if (name === 'Overview' || name === 'Timeline') {
        assert.equal(await duplicateTools.count(), 0);
      }
      if (name === 'Overview') {
        await checkDisclosure(action('earlier'), /Faifo Coffee/);
        await checkDisclosure(action('tomorrow'), /Bán đảo Sơn Trà/);
      }
      if (name === 'Timeline') {
        assert.equal(await view.locator('.nt-stop:visible').count(), 4);
        assert.match(await view.locator('.nt-day-host').innerText(), /Nam Trần/);
        assert.match(await view.locator('.nt-marker + .nt-stop').innerText(), /21:30.*Cầu An Hội/s);
        assert.match(await view.locator('.nt-stop').first().innerText(), /Faifo Coffee/);
      }
      if (name === 'Documents') {
        await checkDisclosure(action('document/0'), /driver/);
        assert.equal(await view.locator('[data-action="timeline"]').count(), 0);
      }
      if (name === 'Expenses') {
        await checkDisclosure(view.locator('button.nt-bill').first(), /Paid by Mai Anh.*Equal split/s);
      }
      assert(await view.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), name + ' overflows');
    }

    if (phone) {
      await page.setViewportSize({ width, height: 420 });
      await visit('Overview');
      await press(action('earlier'));
      const offset = await view.evaluate((el) => {
        el.scrollTop = 120;
        return el.scrollTop;
      });
      assert(offset > 0);
      await openMenu();
      await page.goBack();
      await page.locator('#menu-toggle:focus').waitFor();
      route('hoi-an/overview');
      assert(await menu.isHidden());
      assert.equal(await view.evaluate((el) => el.scrollTop), offset);
      await visit('Documents');
      await openMenu();
      assert.equal(await menu.locator('a[aria-current=page]').innerText(), 'Documents');
      await press(page.locator('#menu-close'));
      await page.locator('#menu-toggle:focus').waitFor();
      await page.goBack();
      await page.waitForURL(url + '#/hoi-an/overview');
      assert.equal(await view.evaluate((el) => el.scrollTop), offset);
      await page.setViewportSize(viewport);
      await press(page.locator('#my-trips'));
      route('trips');
      assert(await toggle.isHidden());
    }

    await start(1, 'trips');
    await press(action('trip/hoi-an'));
    await visit('Timeline');
    assert.match(await view.innerText(), /Thả đèn hoa đăng/);
    await visit('Checklist');
    route('hoi-an/checklist');
    assert(await view.getByRole('checkbox', { name: /Pack a raincoat/ }).isEnabled());
    assert(await view.getByRole('checkbox', { name: /Confirm the Sơn Trà pickup/ }).isDisabled());
    await finish(1);

    await checkPrompt(2);
    await start(2, 'hoi-an/overview');
    assert.match(await view.locator('.nt-feature').innerText(), /21:30.*Cầu An Hội.*Nam Trần/s);
    await visit('Chat');
    route('hoi-an/chat');
    assert(await message.isEditable());
    await finish(2);

    await start(3, 'da-lat/overview', 'captain');
    assert.equal(await duplicateTools.count(), 0);
    await press(action('timeline/add'));
    await fill('name', 'Lake walk');
    await fill('place', 'Hồ Xuân Hương');
    await fill('time', '10:15');
    await submit();
    route('da-lat/timeline/day-2');
    assert.equal(await duplicateTools.count(), 0);
    assert.equal(await view.locator('.nt-tabs [aria-pressed=true]').innerText(), 'Sun 20');
    assert.match(await view.innerText(), /10:15.*Lake walk/s);
    await visit('Members');
    await press(action('members/invite'));
    await view.locator('select[name=friend]').selectOption({ label: 'Linh Võ' });
    await submit();
    await page.waitForURL(url + '#/da-lat/members');
    await view.getByText('Pending invitations').waitFor();
    assert.match(await view.innerText(), /Pending invitations.*Linh Võ/s);
    await visit('Polls');
    route('da-lat/polls');
    assert.equal(await view.locator('[name=question]:visible').count(), 0);
    await press(action('polls/create'));
    route('da-lat/polls');
    assert(await view.locator('.np-poll').first().isVisible());
    await fill('question', 'Where for lunch?');
    await view.getByLabel('Choice 1').fill('Market');
    await view.getByLabel('Choice 2').fill('Cafe');
    await submit();
    route('da-lat/polls');
    const newest = view.locator('.np-poll').first();
    assert.equal(await newest.getAttribute('data-poll'), '1');
    assert.match(await newest.innerText(), /Where for lunch\?.*Market.*0 votes.*Cafe.*0 votes/s);
    await finish(3);
    // The existing poll starts with one vote per option. Switching must move just our vote.
    const existing = view.locator('.np-poll[data-poll="0"]');
    for (const choice of [1, 0]) {
      await press(action('vote/0/' + choice));
      route('da-lat/polls');
      for (const index of [0, 1]) {
        const answer = action('vote/0/' + index);
        assert.equal(await answer.getAttribute('aria-pressed'), String(index === choice));
        assert.equal(await answer.locator('.np-count').innerText(), index === choice ? '2 votes' : '1 vote');
      }
      const bars = await existing
        .locator('.np-bar > span')
        .evaluateAll((items) =>
          items.map((item) => Math.round(100 * new DOMMatrixReadOnly(item.style.transform).a)),
        );
      assert.deepEqual(bars, choice ? [33, 67] : [67, 33]);
      assert.deepEqual(await newest.locator('.np-count').allInnerTexts(), ['0 votes', '0 votes']);
    }

    // Revoke access while the invite form is open, with a real pending sample to hide.
    await visit('Members');
    await press(action('members/invite'));
    assert(await view.locator('select[name=friend]').isVisible());
    await openTools();
    await role.selectOption('member');
    await page.waitForURL(url + '#/da-lat/members');
    await menu.waitFor({ state: 'hidden' });
    route('da-lat/members');
    assert.equal(await view.locator('form, [data-action="members/invite"]').count(), 0);
    assert.doesNotMatch(await view.innerText(), /Manage trip|Pending invitations|Linh Võ/);

    await start(4, 'hoi-an/overview', 'captain');
    await visit('Expenses');
    const totals = () => numbers('.nt-totals strong');
    assert.deepEqual(await totals(), [4230000, 846000]);
    await fillBill('Evening taxi', '100002');
    assert.doesNotMatch(await view.innerText(), /without separators/);
    assert.equal(await view.locator('#nt-amount-error').innerText(), '');
    assert.equal(await bill.locator('[name=amount]').inputValue(), '100.002');
    assert.deepEqual(await numbers('[data-split] b'), [20001, 20001, 20000, 20000, 20000]);
    await submit();
    route('hoi-an/expenses');
    assert(await bill.isHidden());
    assert.deepEqual(await totals(), [4330002, 866001]);
    assert.match(await view.locator('button.nt-bill').first().innerText(), /Evening taxi/);
    await finish(4);
    await page.goBack();
    await page.waitForURL(url + '#/hoi-an/overview');
    await page.goForward();
    await page.waitForURL(url + '#/hoi-an/expenses');
    assert.deepEqual(await totals(), [4330002, 866001]);

    await start(5, 'hoi-an/chat');
    const draft = 'Meet at the bridge?';
    await message.fill(draft);
    await openGuide();
    assert.equal(await page.locator('#missions .step .done').count(), 1);
    await press(page.locator('#missions [data-continue]'));
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await message.inputValue(), draft);
    // Reopening the guide on a phone includes a Menu tap. Score a clean run without reminders.
    await start(5, 'hoi-an/chat');
    await message.fill(draft);
    await visit('Timeline');
    assert.match(await view.innerText(), /21:30/);
    await visit('Chat');
    assert.equal(await message.inputValue(), draft);
    assert(!(await view.getByRole('log').innerText()).includes(draft));
    await finish(5);

    if (phone) {
      // Simulate a shrinking viewport without assuming a specific software keyboard.
      const log = view.getByRole('log');
      await message.focus();
      for (const height of [540, 400]) {
        await page.setViewportSize({ width, height });
        await page.waitForFunction((h) => {
          const el = document.querySelector('#view [role=log]');
          return (
            innerHeight === h &&
            el.scrollHeight > el.clientHeight &&
            el.scrollHeight - el.clientHeight - el.scrollTop < 2
          );
        }, height);
        assert(await message.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
      }
      await log.evaluate(
        (el) =>
          new Promise((resolve) => {
            el.addEventListener('scroll', () => resolve(), { once: true });
            el.scrollTop = 50;
          }),
      );
      await page.setViewportSize({ width, height: 460 });
      await log.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      assert.equal(await log.evaluate((el) => el.scrollTop), 50);
      assert.equal(await message.inputValue(), draft);
      await page.setViewportSize(viewport);
    }

    // Check return and trip isolation before the next task resets the sample.
    await visit('Timeline');
    route('hoi-an/timeline');
    assert.match(await view.innerText(), /Cầu An Hội/);
    await page.goBack();
    await page.waitForURL(url + '#/hoi-an/chat');
    assert.equal(await message.inputValue(), draft);
    assert(!(await view.getByRole('log').innerText()).includes(draft));
    for (const trip of ['da-lat', 'hoi-an']) {
      await press(page.locator('#trip-chooser summary'));
      await press(page.locator(`#trip-chooser a[href="#/${trip}/overview"]`));
      await visit('Chat');
      route(trip + '/chat');
      assert.equal(await message.inputValue(), trip === 'hoi-an' ? draft : '');
    }

    await checkPrompt(6, 'captain');
    await start(6, 'hoi-an/overview', 'captain');
    await visit('Expenses');
    await press(action('review'));
    route('hoi-an/review');
    assert.equal(await view.locator('.np-back').innerText(), 'Back to Expenses');
    await press(action('review/money'));
    route('hoi-an/review');
    assert.equal(await action('review/money').getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await numbers('.np-fact strong:visible'), [4230000, 4230000, 0, 846000, 3384000]);
    await press(action('review/tasks'));
    route('hoi-an/review');
    assert.equal(await action('review/tasks').getAttribute('aria-expanded'), 'true');
    assert.match(await view.innerText(), /2 of 3 unfinished/);
    const proposals = view.locator('.np-fact:visible').filter({ hasText: 'Pending proposals' });
    assert.equal(await proposals.locator('strong').innerText(), '0');
    await finish(6);

    await openGuide();
    assert.deepEqual(
      await page.locator('#missions li small').allInnerTexts(),
      counts.map((n) => `${label} · ${n} action${n === 1 ? '' : 's'}`),
    );
    await page.keyboard.press('Escape');

    // Exercise the account policy once. All layouts already check reachability.
    if (!phone && layout === 'a') {
      // The inline editor keeps a draft and delays range guidance until invalid input.
      await visit('Expenses');
      await fillBill('Draft', '100.000');
      await bill.locator('[name=amount]').fill('1.5');
      assert(await bill.locator('[name=amount]').evaluate((el) => el.matches(':invalid')));
      assert.match(await view.locator('#nt-amount-error').innerText(), /whole|amount/);
      await bill.locator('[name=amount]').fill('120.500 ₫');
      await page.keyboard.press('Escape');
      assert(await bill.isHidden());
      await press(action('expenses/add'));
      assert.equal(await bill.locator('[name=amount]').inputValue(), '120.500');
      await press(action('close-bill'));
      await visit('Members');
      await press(action('manage'));
      await press(action('review'));
      // Members cannot close a trip or add expenses directly.
      await role.selectOption('member');
      assert.equal(await action('review/tasks').count(), 0);
      assert.doesNotMatch(await view.innerText(), /Outstanding work|Review before completion/);
      await visit('Members');
      assert.match(await action('manage').innerText(), /Trip settings/);
      await press(action('manage'));
      assert.equal(await action('review').count(), 0);
      assert.match(await action('confirm').innerText(), /Leave trip/);
      assert.equal(await view.locator('.np-back').innerText(), 'Back to Members');
      await visit('Expenses');
      await fillBill('Member taxi', '70000');
      await submit();
      assert(await bill.isHidden());
      assert.match(await view.innerText(), /Awaiting approval.*Member taxi/s);
      assert.deepEqual(await totals(), [4230000, 846000]);

      // A second width or layout keeps the first run intact.
      await page.click('#width');
      await start(2, 'hoi-an/overview');
      await visit('Chat');
      await finish(2);
      await page.click('#width');
      await page.click('button[data-layout="b"]');
      await start(2, 'hoi-an/overview');
      await visit('Chat');
      await finish(2);
      await page.click('#guide');
      const result = await page.locator('#missions li').nth(1).innerText();
      for (const expected of [
        'Compact · 1 action at 375 px',
        'A · 1 action at 1280 px',
        'B · 1 action at 1280 px',
      ]) {
        assert(result.includes(expected), result);
      }
    }
    assert.deepEqual(errors, []);
    console.log(label, viewport, 'Tasks 1-6, scripted clicks/taps (proxy only)', counts.slice(0, 6));
  } catch (error) {
    console.error(layout, viewport, page.url(), errors);
    throw error;
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await compareLayouts(browser);
    await checkChatResize(browser);
    for (const layout of ['a', 'b', 'compact']) await exercise(browser, layout);
  } finally {
    await browser.close();
  }
})();
