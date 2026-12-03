const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const origin = 'http://localhost:4177';

async function fixture(browser, width, authorized = true, companyRole = 'admin') {
  const page = await browser.newPage({ viewport: { width, height: 850 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ authorized, companyRole }) => {
    const first = 'a28270ed-5c44-46b9-a8a8-5f6fb662882a';
    const second = '2717c8e7-36e1-497f-b815-c74b239b963d';
    const sameEmployee = 'c27cd50b-71ba-4dc1-a810-f22658991650';
    const rows = [
      { id: first, employeeId: 'EMP-001', employeeName: 'เอ', orderNo: 'T-1', orderedAt: '2026-12-02T12:00:00+07:00', total: '85.25', paid: 0, balance: '85.25', items: [{ name: 'เนื้อย่าง & ข้าวเหนียว', quantity: 3, total: '85.25' }], payments: [], note: '<script>fixture</script>' },
      { id: sameEmployee, employeeId: 'EMP-001', employeeName: 'เอ', orderNo: 'T-2', orderedAt: '2026-12-01T12:00:00+07:00', total: 14.75, paid: 14.75, balance: 0, items: [{ name: 'ข้าวเหนียว', quantity: 1, total: 14.75 }], payments: [{ method: 'cash', amount: 14.75, paidAt: '2026-12-02T16:00:00+07:00' }] },
      { id: second, employeeId: 'EMP-002', employeeName: 'เอ', orderNo: 'T-3', orderedAt: '2026-12-01T11:00:00+07:00', total: 20, paid: 0, balance: 20, items: [{ name: 'ข้าวเหนียว', quantity: 2, total: 20 }], payments: [] },
    ];
    const receipts = new Map();
    const roster = [
      { id: 'EMP-GRILL', name: 'หมูย่าง', branch: 'GRILL', branchName: 'เนื้อย่าง', selected: true },
      { id: 'EMP-TAWANA', name: 'ทาวน่าหนึ่ง', branch: 'TAWANA', branchName: 'ทาวน่า', selected: false },
      { id: 'EMP-OTHER', name: 'ทาวน่าสอง', branch: 'TAWANA', branchName: 'ทาวน่า', selected: false },
      { id: 'EMP-BIGC', name: 'สมใจ', branch: 'BIGC-CENTRAL-PATTAYA', branchName: 'บิ๊กซีพัทยากลาง', selected: false },
    ];
    const calls = [];
    window.fixture = { calls, rows };
    window.BOY_LOCAL_ACCESS = { hasAccess: () => true, session: () => ({ user: { id: 'local-owner' } }) };
    const profile = { company_role: companyRole, active: true };
    const client = {
      auth: { getSession: async () => ({ data: { session: authorized ? { user: { id: 'owner' } } : null } }) },
      schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile }) }) }) }) }),
      rpc(name, args) {
        return { abortSignal: async () => {
          calls.push({ name, args });
          if (name === 'grill_employee_tabs') return { data: structuredClone(rows) };
          if (name === 'grill_tab_employee_settings') {
            if (window.fixture.failRoster) {
              window.fixture.failRoster = false;
              return { error: { message: 'offline fixture' }, status: 0 };
            }
            return { data: structuredClone(roster) };
          }
          if (name === 'save_grill_tab_employee_settings') {
            for (const employee of roster) {
              if (args.enable_ids.includes(employee.id)) employee.selected = true;
              if (args.disable_ids.includes(employee.id)) employee.selected = false;
            }
            return { data: structuredClone(roster) };
          }
          if (name === 'set_grill_tab_employee_pin') {
            const employee = roster.find(row => row.id === args.target_employee);
            employee.pinRequired = args.new_pin !== null;
            return { data: { pinRequired: employee.pinRequired } };
          }
          if (name === 'settle_grill_employee_tabs') {
            for (const item of args.entries) {
              const bill = rows.find(entry => entry.id === item.tab_id);
              bill.paid += item.amount;
              bill.balance = 0;
            }
            return { data: { status:'saved',balance:0,count:args.entries.length } };
          }
          const row = rows.find(entry => entry.id === args.tab_id);
          if (receipts.has(args.request_id)) return { data: { status: 'duplicate', balance: row.balance } };
          row.balance = Math.round((row.balance - args.amount) * 100) / 100;
          row.paid += args.amount;
          row.payments.push({ method: args.method, amount: args.amount, paidAt: '2026-12-02T16:10:00+07:00' });
          receipts.set(args.request_id, true);
          if (window.fixture.failNext) {
            window.fixture.failNext = false;
            return { error: { message: 'lost response' }, status: 0 };
          }
          return { data: { status: 'saved', balance: row.balance } };
        } };
      },
    };
    window.supabase = { createClient: () => client };
  }, { authorized, companyRole });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/burger.html') return route.fulfill({ body: '<p>Login fixture</p>', contentType: 'text/html' });
    if (url.pathname.includes('/assets/vendor/')) return route.fulfill({ body: '', contentType: 'text/javascript' });
    if (url.pathname.endsWith('/boy-central-config.js')) return route.fulfill({ body: "window.BOY_CENTRAL_CONFIG={url:'https://fixture.invalid', publishableKey:'fixture'}", contentType: 'text/javascript' });
    const file = path.join(root, url.pathname);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: file.endsWith('.html') ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript' });
  });
  await page.goto(`${origin}/grill-employee-tabs.html`);
  return { page, errors };
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page: locked } = await fixture(browser, 390, false);
    await locked.waitForURL('**/burger.html?online=1&next=grill-employee-tabs.html');
    assert.deepEqual(await locked.evaluate(() => window.fixture.calls), []);
    await locked.close();
    const { page: manager } = await fixture(browser, 390, true, 'staff');
    await manager.waitForFunction(() => document.querySelector('#balance-total').textContent === '฿105.25');
    assert.equal(await manager.locator('#edit-roster').isVisible(), false);
    assert.deepEqual(await manager.evaluate(() => window.fixture.calls.filter(call => call.name.includes('settings'))), []);
    await manager.close();
    for (const width of [390, 1440]) {
      const { page, errors } = await fixture(browser, width);
      await page.waitForFunction(() => document.querySelector('#balance-total').textContent === '฿105.25');
      assert.equal(await page.locator('#paid-total').textContent(), '฿14.75');
      assert.equal(await page.locator('#sale-total').textContent(), '฿120.00');
      assert.equal(await page.locator('.employee').count(), 2, 'employees sharing a name must not merge');
      assert.equal(await page.locator('.employee').first().locator('h2 small').textContent(), 'EMP-001');
      assert.match(await page.locator('.employee').first().locator('.employee-header').textContent(), /ยอดเซ็นสะสม ฿100.00/);
      await page.locator('.bill-heading').first().click();
      assert.match(await page.locator('.bill-body').first().textContent(), /เนื้อย่าง & ข้าวเหนียว × 3/);
      assert.equal(await page.locator('.bill-body script').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

      await page.evaluate(() => { window.fixture.failRoster = true; });
      await page.locator('#edit-roster').click();
      await page.locator('#reload-roster').click();
      await page.locator('.roster-option').first().waitFor();
      assert.equal(await page.locator('#roster-dialog').evaluate(el => el.scrollWidth > el.clientWidth), false);
      await page.locator('#roster-search').fill('EMP-TAWANA');
      await page.locator('[value="EMP-TAWANA"]').check();
      await page.locator('#roster-search').fill('บิ๊กซี');
      assert.equal(await page.locator('#roster-list legend').textContent(), 'บิ๊กซีพัทยากลาง');
      await page.locator('[value="EMP-BIGC"]').check();
      await page.locator('#roster-search').fill('');
      await page.locator('[value="EMP-GRILL"]').uncheck();
      assert.equal(await page.locator('#roster-count').textContent(), 'เลือกแล้ว 2 คน');
      await page.locator('#save-roster').click();
      await page.locator('#roster-dialog').waitFor({ state: 'hidden' });
      assert.deepEqual(await page.evaluate(() => window.fixture.calls.find(call => call.name === 'save_grill_tab_employee_settings').args),
        { enable_ids: ['EMP-TAWANA', 'EMP-BIGC'], disable_ids: ['EMP-GRILL'] });
      await page.locator('#edit-roster').click();
      assert.equal(await page.locator('[value="EMP-TAWANA"]').isChecked(), true);
      assert.equal(await page.locator('[value="EMP-OTHER"]').isChecked(), false);
      assert.equal(await page.locator('[value="EMP-BIGC"]').isChecked(), true);
      const pinButton = page.locator('[data-pin="EMP-BIGC"]');
      await pinButton.click();
      await page.locator('#employee-pin').fill('0123');
      await page.locator('#save-pin').click();
      await page.waitForFunction(() => document.querySelector('[data-pin="EMP-BIGC"]').textContent === 'แก้ไขรหัส');
      await pinButton.click();
      assert.equal(await page.locator('#employee-pin').inputValue(), '');
      await page.locator('#remove-pin').click();
      await page.waitForFunction(() => document.querySelector('[data-pin="EMP-BIGC"]').textContent === 'ตั้ง PIN');
      await page.locator('#close-roster').click();
      assert.equal(await page.locator('#balance-total').textContent(), '฿105.25');

      await page.locator('[data-pay]').first().click();
      assert.equal(await page.locator('#pay-amount').inputValue(), '85.25');
      assert.equal(await page.locator('#pay-method').inputValue(), '');
      await page.locator('#record-payment').click();
      assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.name === 'settle_grill_employee_tab').length), 0);
      await page.locator('#pay-amount').fill('35.25');
      await page.locator('#pay-method').selectOption('transfer');
      await page.evaluate(() => { window.fixture.failNext = true; });
      await page.locator('#record-payment').click();
      await page.waitForFunction(() => document.querySelector('#payment-error').textContent.includes('ยังไม่ทราบผล'));
      assert.equal(await page.locator('#pay-amount').isDisabled(), true);
      await page.locator('#cancel-payment').click();
      await page.locator('#resume').click();
      await page.locator('#record-payment').click();
      await page.waitForFunction(() => document.querySelector('#balance-total').textContent === '฿70.00');
      const calls = await page.evaluate(() => window.fixture.calls.filter(call => call.name === 'settle_grill_employee_tab'));
      assert.equal(calls.length, 2);
      assert.equal(calls[0].args.amount, 35.25);
      assert.equal(calls[0].args.method, 'transfer');
      assert.deepEqual(calls[1].args, calls[0].args);
      assert.equal(await page.locator('#paid-total').textContent(), '฿50.00');

      await page.locator('[data-pay]').first().click();
      await page.locator('#pay-method').selectOption('cash');
      await page.locator('#record-payment').click();
      await page.waitForFunction(() => document.querySelector('#balance-total').textContent === '฿20.00');
      await page.locator('[data-filter="paid"]').click();
      assert.equal(await page.locator('.bill').count(), 2);
      await page.locator('.bill-heading').first().click();
      assert.match(await page.locator('.payment-history').first().textContent(), /เงินโอน/);
      assert.equal(await page.locator('[data-pay]').count(), 0);

      await page.locator('[data-filter="open"]').click();
      await page.locator('[data-all-bills="EMP-002"]').check();
      await page.locator('[data-pay-batch="EMP-002"]').click();
      assert.equal(await page.locator('#amount-field').isVisible(), false);
      await page.locator('#pay-method').selectOption('cash');
      await page.locator('#record-payment').click();
      await page.waitForFunction(() => document.querySelector('#list').textContent.includes('ไม่มียอดค้างชำระ'));
      assert.equal(await page.locator('#balance-total').textContent(), '฿0.00');
      assert.deepEqual(errors, []);
      await page.close();
      console.log(`GRILL employee tabs ${width}px: grouping, details, partial/full payment, duplicate recovery, cleared history, empty state`);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
