// Run with the isolated tools site already served on loopback.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { chromium } = createRequire(resolve(__dirname, '../frontend/package.json'))('@playwright/test');
const url = 'http://127.0.0.1:41871/navigation/';
const sections = [
  'Overview',
  'Timeline',
  'Expenses',
  'Chat',
  'Members',
  'Polls',
  'Checklist',
  'Documents',
  'Photos',
  'Memories',
];

async function compareLayouts(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(4000);
  const choose = (layout) => page.click(`button[data-layout="${layout}"]`);
  const resize = (width) => page.setViewportSize({ width, height: 800 });
  async function expectLayout(layout, width, preview = false) {
    await page.locator(`#device[data-layout="${layout}"]`).waitFor();
    assert.equal(await page.locator('#device').evaluate((el) => el.clientWidth), width);
    assert.equal(await page.getAttribute('#width', 'aria-pressed'), String(preview));
    assert.deepEqual(await page.locator('.variants [aria-pressed=true]').allInnerTexts(), [layout.toUpperCase()]);
  }

  try {
    await page.goto(url + '#/hoi-an/chat');
    await expectLayout('b', 1280);
    await page.click('#width');
    await expectLayout('a', 375, true);
    await choose('b');
    await page.click('#width');
    await expectLayout('b', 1280);
    await choose('a');
    await expectLayout('a', 1280);
    const message = page.getByRole('textbox', { name: 'Message' });
    await message.fill('Draft across sizes');
    await resize(850);
    await expectLayout('b', 850);
    await resize(851);
    await expectLayout('a', 851);
    assert(await message.evaluate((el) => el === document.activeElement));
    assert.equal(await message.inputValue(), 'Draft across sizes');
    await page.click('#width');
    await expectLayout('b', 375, true);

    for (const layout of ['a', 'b']) {
      const link = url + '?phone=' + layout + '#/hoi-an/overview';
      await page.goto(link);
      await expectLayout(layout, 375, true);
      assert.equal(page.url(), link);
      await page.click('#frequent a[href="#/hoi-an/timeline"]');
      const other = layout === 'a' ? 'b' : 'a';
      await choose(other);
      await page.goBack();
      await expectLayout(other, 375, true);
      assert.equal(page.url(), url + '?phone=' + other + '#/hoi-an/overview');
      await page.click('#width');
      await expectLayout('b', 851);
      assert.equal(page.url(), url + '#/hoi-an/overview');
    }
    await page.goto(url + '#/da-lat/overview');
    await page.locator('#trip-chooser summary', { hasText: 'Đà Lạt' }).waitFor();
    assert.equal(page.url(), url + '#/da-lat/overview');
  } finally {
    await page.close();
  }
}

async function exercise(browser, layout, width) {
  const phone = width === 375;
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
  const visit = (name) => press(nav.locator(`a[href$="/${name.toLowerCase()}"]`));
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
  async function start(number, path, expectedRole = 'member') {
    await press(page.locator('#guide'));
    await press(page.locator(`#missions [data-start="${number - 1}"]`));
    route(path);
    assert.equal(await role.inputValue(), expectedRole);
    if (number === 2 || number === 6) {
      await page.locator('#guide').click();
      const prompt = await page.locator('#missions li[aria-current=step]').innerText();
      assert.doesNotMatch(prompt, /21:30|Cầu An Hội|Nam Trần|settlement|outstanding work/i);
      await page.locator('[data-continue]').click();
    }
    clicks = 0;
  }
  async function finish(number) {
    const status = await page.innerText('#progress');
    assert.equal(status, `Task ${number} · Complete · ${clicks} action${clicks === 1 ? '' : 's'}`);
    counts.push(clicks);
  }

  try {
    await page.goto(url);
    assert.equal(await page.getAttribute('#device', 'data-layout'), phone ? 'a' : 'b');
    await press(page.locator(`button[data-layout="${layout}"]`));
    assert.equal(await page.getAttribute('#device', 'data-layout'), layout);
    const labels = await nav.locator('a:visible').allInnerTexts();
    assert.deepEqual(
      labels.map((label) => (phone && label === 'Docs' ? 'Documents' : label)),
      sections,
    );
    assert(await nav.getByRole('link', { name: 'Documents', exact: true }).isVisible());
    const boxes = await nav.locator('a:visible').evaluateAll((links) =>
      links.map((link) => {
        const { left, right, top, bottom } = link.getBoundingClientRect();
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return { left, right, top, bottom, reachable: link.contains(hit) };
      }),
    );
    for (const [index, box] of boxes.entries()) {
      assert(
        box.reachable && box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= viewport.height,
        sections[index] + ' not immediately reachable',
      );
    }
    if (phone) assert.equal(boxes[0].top > boxes[5].top, layout === 'a');
    else assert.equal(boxes[0].left === boxes[1].left, layout === 'b');
    for (const name of sections) {
      await visit(name);
      route('hoi-an/' + name.toLowerCase());
      const current = nav.locator('[aria-current=page]');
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

    await start(1, 'trips');
    await press(action('trip/hoi-an'));
    await visit('Timeline');
    assert.match(await view.innerText(), /Thả đèn hoa đăng/);
    await visit('Checklist');
    route('hoi-an/checklist');
    assert(await view.getByRole('checkbox', { name: /Pack a raincoat/ }).isEnabled());
    assert(await view.getByRole('checkbox', { name: /Confirm the Sơn Trà pickup/ }).isDisabled());
    await finish(1);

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
    await role.selectOption('member');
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
    await page.locator('#guide').click();
    assert.equal(await page.locator('#missions .step .done').count(), 1);
    await page.locator('#missions [data-continue]').click();
    assert.equal(await message.inputValue(), draft);
    await visit('Timeline');
    assert.match(await view.innerText(), /21:30/);
    await visit('Chat');
    assert.equal(await message.inputValue(), draft);
    assert(!(await view.getByRole('log').innerText()).includes(draft));
    await finish(5);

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

    await press(page.locator('#guide'));
    assert.deepEqual(
      await page.locator('#missions li small').allInnerTexts(),
      counts.map((n) => `${layout.toUpperCase()} · ${n} action${n === 1 ? '' : 's'}`),
    );
    await page.keyboard.press('Escape');

    // Exercise the account policy once. All four routes already check layout and reachability.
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
      await page.click('button[data-layout="b"]');
      await start(2, 'hoi-an/overview');
      await visit('Chat');
      await finish(2);
      await page.click('#guide');
      const result = await page.locator('#missions li').nth(1).innerText();
      for (const expected of [
        'A · 1 action at 375 px',
        'B · 1 action at 375 px',
        'A · 1 action at 1280 px',
      ]) {
        assert(result.includes(expected), result);
      }
    }
    assert.deepEqual(errors, []);
    console.log(
      layout.toUpperCase(),
      viewport,
      'Tasks 1-6, scripted clicks/taps (proxy only)',
      counts.slice(0, 6),
    );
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
    for (const layout of ['a', 'b']) {
      for (const width of [1280, 375]) await exercise(browser, layout, width);
    }
  } finally {
    await browser.close();
  }
})();
