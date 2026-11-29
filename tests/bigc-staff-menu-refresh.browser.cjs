const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  try {
    for (const branch of ['BIGC-CENTRAL-PATTAYA', 'BIGC-SOUTH-PATTAYA']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } }), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'fixture.local') return route.abort();
        if (url.pathname.endsWith('.css')) return route.fulfill({ contentType: 'text/css', body: read(url.pathname.slice(1)) });
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: read('bigc-v2.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') });
      });
      await page.goto(`https://fixture.local/bigc-v2.html?view=staff&branch=${branch}`);
      await page.evaluate(() => { document.querySelector('#boyAuthPendingStyle')?.remove(); document.querySelector('#boyAuthFallback')?.remove(); });
      await page.addScriptTag({ content: read('assets/js/bigc-master-mapping.js') });
      await page.addScriptTag({ content: read('assets/js/bigc-v2.js').replace(/\}\)\(\);\s*$/, 'window.qa={state,loadPage,refreshPublishedStaffMenu};})();') });
      await page.evaluate(async (code) => {
        const { state } = qa;
        const item = (key, name) => ({ key, name, displayName: name, category: 'อื่นๆ', unit: 'ชิ้น', active: true });
        const old = item('old', 'สินค้าเดิม'), first = item('first', 'เพิ่มจากแอดมิน'), newer = item('newer', 'สินค้าเพิ่มล่าสุด');
        const settings = (version, rows) => ({ version, menu_config: rows, default_return_keys: [] });
        const branch = { id: code, code };
        const context = { branch, settings: settings(3, [old, first]), workflows: [], draft: {} };
        state.session = { user: { id: 'staff' } };
        state.access = { canManage: false };
        for (const id of ['orderDate', 'receiveDate', 'returnDate']) document.querySelector('#' + id).value = '2026-11-29';
        const prefix = code.includes('SOUTH') ? 'boy-bigc-south-v2-' : 'boy-bigc-v2-';
        localStorage.setItem(prefix+'settings-cache', JSON.stringify(settings(2, [old])));
        localStorage.setItem(prefix+'draft:order:2026-11-29', JSON.stringify({savedAt:1,order:{old:4}}));
        state.client = { schema() { return {
          async rpc(name, args) {
            const operation = name === 'bigc_branch_request' ? args.operation : name;
            if (operation === 'get_bigc_v2_context') return { data: context };
            return { error: new Error('unavailable optional request') };
          },
          from(table) {
            if (table === 'items') return { select: () => ({ eq: () => ({ limit: async () => ({ data: [] }) }) }) };
            if (table !== 'bigc_workflow_settings') throw Error(table);
            return { select: () => ({ eq: (field, id) => {
              if (field !== 'branch_id' || id !== code) throw Error('wrong branch');
              return { gt: (column, version) => ({ maybeSingle: async () => ({
                data: column === 'version' && version === 3 ? settings(4, [old, first, newer]) : null
              }) }) };
            } }) };
          }
        }; } };
        if (!await qa.loadPage()) throw Error('optional failed request prevented menu load');
      }, branch);
      assert.equal(await page.locator('[data-order-key="first"]').count(), 1);
      assert.equal(await page.locator('[data-order-key="newer"]').count(), 0);
      assert.match(await page.locator('#pageNotice').innerText(), /เมนูสั่งของอัปเดตแล้ว/);
      await page.evaluate(async () => {
        qa.state.receive = { kept: { checked: true, receipt_key: 'kept' } };
        await qa.refreshPublishedStaffMenu();
      });
      assert.equal(await page.locator('[data-order-key="newer"]').count(), 1);
      assert.deepEqual(await page.evaluate(() => [qa.state.order, qa.state.receive]), [{ old: 4 }, { kept: {checked: true, receipt_key:'kept'} }]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
  console.log('Both staff branches at 390px: fresh menu despite optional failures, background refresh preserves drafts');
})().catch(error => { console.error(error); process.exitCode = 1; });
