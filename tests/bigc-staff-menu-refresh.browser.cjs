const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  try {
    const chooser = await browser.newPage({viewport:{width:390,height:900}});
    await chooser.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.hostname!=='fixture.local')return route.abort();
      if(url.pathname.endsWith('.css'))return route.fulfill({contentType:'text/css',body:read(url.pathname.slice(1))});
      return route.fulfill({contentType:'text/html; charset=utf-8',body:read('bigc-v2.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')});
    });
    await chooser.goto('https://fixture.local/bigc-v2.html?view=staff');
    await chooser.addScriptTag({content:read('assets/js/bigc-master-mapping.js')});
    await chooser.addScriptTag({content:read('assets/js/bigc-v2.js')});
    const picker=chooser.getByRole('dialog',{name:'เลือกสาขา BigC'});
    await picker.waitFor();
    assert.match(await picker.getByRole('link',{name:'พัทยากลาง'}).getAttribute('href'),/branch=BIGC-CENTRAL-PATTAYA.*view=staff/);
    assert.match(await picker.getByRole('link',{name:'พัทยาใต้'}).getAttribute('href'),/bigc-south-order\.html.*view=staff/);
    assert.equal(await chooser.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await chooser.close();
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
      const branchHead = [...read('bigc-v2.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].find(match=>match[1].includes("dataset.bigcBranch"));
      await page.addScriptTag({content:branchHead[1]});
      if (branch.includes('SOUTH')) {
        assert.equal(await page.title(),'BigC พัทยาใต้');
        assert.equal(await page.locator('meta[name="apple-mobile-web-app-title"]').getAttribute('content'),'BigC พัทยาใต้');
        assert.equal(await page.locator('link[rel="manifest"]').getAttribute('href'),'bigc-south-order.webmanifest');
        const manifest=JSON.parse(read('bigc-south-order.webmanifest'));
        assert.equal(new URL(manifest.start_url,'https://fixture.local/').searchParams.get('branch'),branch);
      }
      await page.evaluate(() => { document.querySelector('#boyAuthPendingStyle')?.remove(); document.querySelector('#boyAuthFallback')?.remove(); });
      await page.addScriptTag({ content: read('assets/js/bigc-master-mapping.js') });
      await page.addScriptTag({ content: read('assets/js/bigc-v2.js').replace(/\}\)\(\);\s*$/, 'window.qa={state,loadPage,refreshPublishedStaffMenu,refreshActiveReceive,refreshVisibleWorkflow,staffLink,openPicker,renderOrderSummary,renderReceive,applyAccessMode,lineFromMenu,linesFor,bindStaticEvents,selectWorkflowTab};saveDraft=()=>{};})();') });
      const copied = new URL(await page.evaluate(()=>qa.staffLink()));
      assert.equal(copied.searchParams.get('view'),'staff');
      assert.equal(copied.searchParams.get('branch'),branch);
      assert.equal(await page.getByRole('link',{name:'สลับสาขา',exact:true}).count(),0);
      assert.equal(await page.locator('#bigcBranchChoice').isVisible(),false);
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
      await page.evaluate(() => {
        const { state, lineFromMenu } = qa;
        state.menu.forEach((item, index) => { item.category = index === 1 ? 'หมวด ข' : 'หมวด ก'; });
        state.order = { first: 3, newer: 2, old: 4 };
        state.receiveRounds = [{id:'round1',business_date:'2026-12-01'},{id:'round2',business_date:'2026-12-01'}];
        state.receive = {};
        for (const item of [...state.menu].reverse()) {
          const key = 'receipt-'+item.key;
          state.receive[key] = {...lineFromMenu(item, state.order[item.key]), source_round_id:'round1', receipt_key:key, checked:true};
        }
        state.receive.r2 = {...lineFromMenu(state.menu[1],1),source_round_id:'round2',receipt_key:'r2'};
        qa.renderOrderSummary();
        qa.renderReceive();
        document.querySelector('#orderSummaryModal').classList.remove('hidden');
      });
      const titles = (selector) => page.locator(selector+' > .workflow-category > h3').allTextContents();
      assert.deepEqual(await titles('#orderSummaryList'), ['หมวด ก','หมวด ข']);
      assert.deepEqual(await page.locator('#orderSummaryList .summary-row strong').allTextContents(), ['สินค้าเดิม','สินค้าเพิ่มล่าสุด','เพิ่มจากแอดมิน']);
      assert.deepEqual(await titles('[data-receive-round="round1"] .receive-order-lines'), ['หมวด ก','หมวด ข']);
      assert.deepEqual(await titles('[data-receive-round="round2"] .receive-order-lines'), ['หมวด ข']);
      assert.equal(await page.evaluate(() => qa.linesFor('receive').filter(l => l.receipt_key.startsWith('receipt-')).length),3);
      await page.evaluate(() => {
        document.querySelector('#orderSummaryModal').classList.add('hidden');
        document.querySelectorAll('.workflow-panel').forEach(panel=>panel.classList.toggle('active',panel.id==='panel-return'));
      });
      assert.equal(await page.locator('#cashAmount').isVisible(), branch.includes('CENTRAL'));
      await page.evaluate(() => { qa.state.access = {canManage:true}; qa.applyAccessMode(); });
      assert.equal(await page.locator('#cashAmount').isVisible(),branch.includes('CENTRAL'));
      assert.equal(await page.locator('#transferAmount').isVisible(),branch.includes('CENTRAL'));
      assert.equal(await page.locator('#thaiAmount').isVisible(),branch.includes('CENTRAL'));
      await page.evaluate(async () => {
        const {state,lineFromMenu} = qa;
        state.activeTab = 'receive';
        document.querySelectorAll('.workflow-panel').forEach(panel => panel.classList.toggle('active',panel.id==='panel-receive'));
        const fresh = {key:'snack',name:'บิสกิตแบน',displayName:'บิสกิตแบน (กล่อง)',category:'🍬 ขนม',unit:'กล่อง',inputMode:'quantity',active:true};
        const ordered = state.menu[0];
        const slip = (id, item) => ({id,business_date:'2026-11-28',lines:[lineFromMenu(item, 3)]});
        const rounds = [slip('latest',fresh),slip('earlier',ordered)];
        const context = {
          branch: state.branch, settings: {version:5,menu_config:[...state.menu,fresh],default_return_keys:[]},
          workflows: [{workflow_type:'receive',lines:[{line_key:'already-received',source_line_key:'earlier:'+ordered.key}]}]
        };
        state.receive = { original: {...lineFromMenu(state.menu[1], 2),receipt_key:'receipt-original',checked:true} };
        let reply = (requested, args) => {
          const operation = requested === 'bigc_branch_request' ? args.operation : requested;
          return {data: operation === 'get_bigc_v2_context' ? context : rounds};
        };
        state.client = {schema: () => ({rpc:reply})};
        await qa.refreshActiveReceive({forPicker:true});
        qa.state.session = null;
        qa.openPicker('receive');
      });
      assert.deepEqual(await page.locator('[data-receive-round]').evaluateAll(rows=>rows.map(row=>[row.dataset.receiveRound,row.open])),[['latest',true]]);
      assert.match(await page.locator('[data-pick="snack"]').innerText(),/รับได้ · ยังไม่ลงสต็อกกลาง/);
      await page.locator('[data-pick="snack"]').click();
      assert.equal(await page.locator('[data-swipe-key="snack"]').count(),1);
      await page.locator('input[data-qty-target="receive"][data-key="snack"]').fill('2');
      assert.deepEqual(await page.evaluate(()=>qa.linesFor('receive').find(l=>l.item_name==='บิสกิตแบน (กล่อง)')?.quantity),2);
      await page.evaluate(()=>qa.openPicker('receive'));
      assert.match(await page.locator('[data-pick="snack"]').innerText(),/เพิ่มในร่างแล้ว/);
      await page.locator('[data-pick="snack"]').click();
      assert.equal(await page.locator('[data-swipe-key="snack"]').count(),1);
      await page.evaluate(code=>{
        const {state}=qa;
        state.session={user:{id:'staff-on-second-device'}};
        state.access={canManage:false};
        const previous=state.receiveRounds;
        const context={branch:state.branch,settings:{version:5,menu_config:state.menu},workflows:[],server_mirror:true};
        window.receiptLists=previous;
        window.savedRecord=null;window.failReturn=true;window.returnCalls=0;
        state.contexts.returns=context;state.context=context;
        state.client={schema:()=>({async rpc(name,args){
          const op=args.operation;
          if(name!=='bigc_branch_request'||args.target_branch_code!==code)throw Error('incorrect branch');
          if(op==='get_bigc_v2_context')return {data:{...context,workflows:window.savedRecord?[window.savedRecord]:[]}};
          if(op==='get_bigc_v2_receive_order_rounds')return {data:window.receiptLists};
          if(op==='get_bigc_v2_receive_history')return {data:[]};
          if(op==='get_bigc_v2_order_history')return {data:window.receiptLists};
          if(op==='save_bigc_v2_workflow'){
            window.returnCalls++;
            if(window.failReturn)return {error:Error('เครือข่ายไม่พร้อม')};
            const payload=(args.arguments||args).payload;
            window.savedRecord={...payload,revision:1,status:'submitted',submitted_at:'2026-11-29T03:04:00Z'};
            return {data:{status:'saved'}};
          }
          throw Error(op);
        }})};
        document.querySelector('#pickerModal').classList.add('hidden');
        qa.bindStaticEvents();
        window.receiptLists=[...previous,{id:'second-device',workflow_id:'wf',business_date:'2026-11-28',lines:[qa.lineFromMenu(state.menu[0],1)]}];
        qa.selectWorkflowTab('receive');
        state.lastReceiveRefresh=0;qa.refreshVisibleWorkflow();
      },branch);
      await page.locator('[data-receive-round="second-device"]').waitFor();
      assert.equal(await page.locator('input[data-qty-target="receive"][data-key="snack"]').inputValue(),'2');
      await page.getByRole('button',{name:/สรุปยอด\/คืนของ|คืนของ/}).filter({has:page.locator('.workflow-tab-label')}).click();
      if(branch.includes('CENTRAL'))await page.locator('#cashAmount').fill('345.25');
      await page.locator('#submitReturn').click();
      assert.match(await page.locator('#returnResultMessage').innerText(),/เครือข่ายไม่พร้อม/);
      await page.locator('#closeReturnResult').click();
      if(branch.includes('CENTRAL'))assert.equal(await page.locator('#cashAmount').inputValue(),'345.25');
      await page.evaluate(()=>window.failReturn=false);
      await page.locator('#submitReturn').click();
      assert.equal(await page.locator('#returnResultTitle').innerText(),'บันทึกสำเร็จ');
      assert.match(await page.locator('#returnResultMessage').innerText(),branch.includes('SOUTH')?/พัทยาใต้/:/พัทยากลาง/);
      await page.locator('#closeReturnResult').click();
      assert.match(await page.locator('#returnSaveStatus').innerText(),/บันทึกแล้ว · 10:04/);
      assert.equal(await page.locator('#submitReturn').isDisabled(),true);
      assert.equal(await page.evaluate(()=>window.savedRecord.cash_amount),branch.includes('CENTRAL')?345.25:0);
      await page.locator('#editSavedReturn').click();
      assert.equal(await page.locator('#submitReturn').isEnabled(),true);
      assert.equal(await page.evaluate(()=>window.returnCalls),2);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
  console.log('Both BigC branches at 390px: shared receipt refresh, unmapped item picker, preserved receipts and category order');
})().catch(error => { console.error(error); process.exitCode = 1; });
