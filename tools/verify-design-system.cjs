// Run against the local reference site, using GoPlan's existing Playwright.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { chromium } = createRequire(resolve(__dirname, '../frontend/package.json'))('@playwright/test');
const standalone = process.argv.includes('--standalone');
const site = standalone ? 'http://localhost:41871/' : 'http://127.0.0.1:41871/';
const url = standalone ? 'http://localhost:41861/' : site + 'design-system/';
const pilot = site + 'navigation/';
const shots = process.argv.slice(2).find((arg) => arg !== '--standalone');

async function exercise(browser, width, dark) {
  const errors = [];
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 812 : 850 },
    colorScheme: dark ? 'dark' : 'light',
    reducedMotion: dark ? 'reduce' : 'no-preference',
    hasTouch: true,
  });
  page.setDefaultTimeout(3000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (!response.ok() && response.status() !== 304) errors.push(response.url());
  });
  const tap = (selector) =>
    page
      .locator(selector + ':visible')
      .first()
      .tap();
  const trip = (key) => tap('[data-trip="' + key + '"]');
  const href = (selector) => page.locator(selector).evaluate((el) => el.href);
  const shot = async (name) => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect.getTiming().iterations === 1)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 1, name + ' overflows ' + width + ' by ' + overflow);
    if (shots) await page.screenshot({ path: resolve(shots, name + '-' + width + '.png') });
  };
  const chapter = async (id) => {
    await page.goto(url + '#' + id);
    await page.waitForFunction(
      (id) =>
        document.querySelector('.chapter[aria-current]')?.hash === '#' + id ||
        (id === 'trip' && document.querySelector('#trip')),
      id,
    );
    await shot(id);
  };
  await chapter('motion');
  assert.equal(await href('.sys-link'), pilot + '#/hoi-an/overview');
  assert.equal(await href('.sample-link'), pilot + '#/hoi-an/overview');
  await tap('[data-id="stop0"]');
  assert.equal(await page.textContent('.demo-focus time'), '08:30');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('.demo-focus time'), '12:30');
  if (!dark) {
    await tap('[data-id="Spring"]');
    await page.locator('input[type=range]').press('End');
    await tap('[data-id="replay"]');
    assert(await page.evaluate(() => document.querySelector('.needle').getAnimations().length > 0));
    await tap('[data-id="Reduce"]');
  }
  await tap('[data-id="next"]');
  assert.equal(await page.evaluate(() => document.querySelector('.needle').getAnimations().length), 0);
  await chapter('typography');
  await page.fill('#example-text', 'Đường Trần Hưng Đạo');
  assert.match(await page.textContent('.font-line output'), /Đường/);
  await chapter('color');
  await tap('[data-id="theme"]');
  await tap('[data-id="theme"]');
  await chapter('spacing');
  await chapter('components');
  await page.fill('input[name=venue]', '   ');
  await tap('.spec-form .primary');
  assert.match(await page.textContent('#place-error'), /Enter/);
  await tap('.spec-form [type=reset]');
  await tap('[popovertarget=stop-sort]');
  await tap('[data-order="-1"]');
  assert.equal(await page.textContent('.spec-order time'), '21:30');
  await chapter('dialogs');
  await tap('[data-open=edit-stop]');
  await page.fill('dialog[open] input', 'Cầu An Hội 2');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#saved-place').textContent.endsWith('2'));
  await tap('[data-open=discard]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement.dataset.open === 'discard');
  await tap('[data-open=choose-host]');
  await tap('[value="Hà Nguyễn"]');
  await page.waitForFunction(() => document.querySelector('#saved-host').textContent === 'Hà Nguyễn');
  await chapter('feedback');
  await tap('#retry');
  assert.match(await page.textContent('#retry-state'), /updated/);
  await tap('#toast-trigger');
  await page.waitForSelector('.spec-toast');
  await chapter('data');
  await tap('[data-id="Per person"]');
  assert.match(await page.textContent('#ledger'), /846.000/);
  assert.equal(await href('.sample-link'), pilot + '#/hoi-an/expenses');
  await chapter('navigation');
  const tabs = [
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
  assert.deepEqual(
    await page.locator('.nav-draft a').evaluateAll((links) => links.map((a) => [a.textContent, a.href])),
    tabs.map((tab) => [tab, pilot + '#/hoi-an/' + tab.toLowerCase()]),
  );
  assert.equal(await href('#specimens > .sample-link'), pilot + '#/hoi-an/overview');
  assert.equal(await page.locator('.nav-draft').isVisible(), width > 850);
  assert.equal(await page.locator('.nav-guide a[href*="?phone="]').count(), 2);
  if (width > 850) {
    await tap('[data-id="phone"]');
    assert.equal(await page.locator('.nav-draft').isVisible(), false);
    assert.equal(await href('.sys-link'), pilot + '?phone=compact#/hoi-an/overview');
    await tap('[data-id="phone"]');
  }
  const labels = (selector) =>
    page
      .locator(selector + ' a:visible')
      .evaluateAll((links) => links.map((a) => a.getAttribute('aria-label')));
  for (const tab of ['Overview', 'Chat']) {
    const suffix = '?phone=compact#/hoi-an/' + tab.toLowerCase();
    const selector = `.nav-guide a[href$="${suffix}"]`;
    assert.equal(await href(selector), pilot + suffix);
    await tap(selector);
    await page.locator('#device.phone[data-layout="compact"] #menu-toggle').waitFor();
    // A wide browser simulates a phone. Narrow windows keep their native width.
    assert.equal(await page.locator('#device').evaluate((el) => el.clientWidth), width > 850 ? 375 : width);
    assert.equal(await page.getAttribute('#frequent [aria-current=page]', 'aria-label'), tab);
    assert.deepEqual(await labels('#frequent'), ['Overview', 'Timeline', 'Expenses', 'Chat']);
    if (tab === 'Chat') await page.locator('#view [role=log]').waitFor();
    assert.equal(await page.locator('#trip-menu').isVisible(), false);
    await tap('#menu-toggle');
    await page.locator('#trip-menu[open]').waitFor();
    assert.deepEqual(await labels('#trip-menu'), [
      'Polls',
      'Checklist',
      'Documents',
      'Members',
      'Photos',
      'Memories',
    ]);
    await page.keyboard.press('Escape');
    await page.locator('#trip-menu').waitFor({ state: 'hidden' });
    await page.goBack();
  }
  if (width > 850) {
    await page.locator('.nav-draft').getByRole('link', { name: 'Chat' }).press('Enter');
  } else {
    await page.locator('.sys-link').press('Enter');
    await page.locator('#frequent').getByRole('link', { name: 'Chat' }).press('Enter');
  }
  await page.locator('#view [role=log]').waitFor();
  assert.equal(await page.getAttribute('#destinations [aria-current=page]', 'aria-label'), 'Chat');
  assert.equal(await page.getAttribute('#device', 'data-layout'), width > 850 ? 'b' : 'compact');

  // The bookmarked Phase 1 archive retains its own seven-tab regression cases.
  await chapter('trip');
  assert.match(await page.textContent('#content > .annotation'), /Phase 1 archive/);
  assert.equal(await href('#content > .annotation a'), pilot + '#/hoi-an/overview');
  await trip('Chat');
  await page.waitForSelector('.t-chat');
  await trip('Overview');
  await shot('trip-overview');
  assert.equal(await page.locator('#trip nav button:visible').count(), 7);
  assert(
    await page
      .locator('.t-hour')
      .evaluateAll((nodes) =>
        nodes.every((n) => n.offsetHeight <= parseFloat(getComputedStyle(n).lineHeight) + 1),
      ),
  );
  await page.evaluate(() => {
    const button = document.querySelector('[data-trip=dot0]');
    button.click();
  });
  const marker = page.locator('.t-pointer');
  assert.equal(await marker.evaluate((el) => el.getAnimations().length), dark ? 0 : 1);
  assert.equal(await page.textContent('.t-feature time'), '08:30');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('.t-feature time'), '12:30');
  await trip('dot3');
  await trip('earlier');
  assert.equal(
    await page
      .locator('.t-feature span')
      .first()
      .evaluate((el) => el.getAnimations().length),
    0,
  );
  await trip('stop3');
  assert.match(await page.textContent('.t-inset'), /Cầu An Hội/);
  await trip('Overview');
  await trip('Planning');
  await shot('planning');
  assert.equal(await page.locator('.t-days .t-open-day').count(), 1);
  await trip('addStop');
  await page.fill('input[name=name]', 'Morning walk');
  await trip('Chat');
  await trip('stop3');
  assert.match(await page.textContent('.t-inset'), /Cầu An Hội/);
  await trip('Overview');
  await trip('addStop');
  assert.equal(await page.inputValue('input[name=name]'), 'Morning walk');
  await tap('form .primary');
  assert.match(await page.textContent('.t-inset'), /Chùa Cầu/);
  await trip('Overview');
  assert.equal(await page.locator('.t-days .t-open-day').count(), 0);
  await trip('Ongoing');
  await trip('Expenses');
  await shot('expenses');
  await trip('bill0');
  assert(await page.locator('.t-content .t-back').evaluate((el) => el === document.activeElement));
  await trip('Expenses');
  await trip('addBill');
  await page.fill('[name=name]', 'Dinner');
  await page.fill('[name=amount]', '-4');
  await tap('form .primary');
  assert(await page.evaluate(() => document.querySelector('[name=amount]').matches(':invalid')));
  await page.fill('[name=amount]', '100002');
  const shares = await page.locator('[data-split] b').allTextContents();
  assert.equal(
    shares.reduce((sum, s) => sum + Number(s.replace(/\D/g, '')), 0),
    100002,
  );
  await tap('form .primary');
  assert.match(await page.textContent('.t-totals'), /4.330.002/);
  await trip('addBill');
  await page.fill('[name=name]', 'Maximum amount');
  await page.fill('[name=amount]', '999999999');
  await tap('form .primary');
  await shot('large-balance');
  assert(
    await page
      .locator('button.t-bill span:nth-child(2)')
      .first()
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.offsetHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1,
      ),
  );
  await trip('Chat');
  await shot('chat');
  await page.fill('textarea', '<hello>');
  await trip('Members');
  await trip('Chat');
  assert.equal(await page.inputValue('textarea'), '<hello>');
  await page.press('textarea', 'Enter');
  assert.equal(await page.textContent('.t-message:last-child p'), '<hello>');
  await page.fill('textarea', 'A long message. '.repeat(35));
  await page.press('textarea', 'Enter');
  const position = await page.locator('[role=log]').evaluate((el) => {
    el.scrollTop = 18;
    return el.scrollTop;
  });
  assert(position > 0);
  await trip('Members');
  await trip('Chat');
  assert.equal(await page.locator('[role=log]').evaluate((el) => el.scrollTop), position);
  await trip('Memories');
  await trip('Photos');
  assert.deepEqual(errors, []);
  console.log('Passed', width, dark ? 'dark, reduced' : 'light, motion');
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await Promise.all([exercise(browser, 1280, false), exercise(browser, 375, true)]);
    await Promise.all([exercise(browser, 820, true), exercise(browser, 390, false)]);
  } finally {
    await browser.close();
  }
})();
