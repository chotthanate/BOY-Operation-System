(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const list = byId('list');
  const dialog = byId('settle-dialog');
  const rosterDialog = byId('roster-dialog');
  const rosterList = byId('roster-list');
  const form = byId('settle-form');
  const fields = [byId('pay-amount'), byId('pay-method')];
  const labels = { cash: 'เงินสด', transfer: 'เงินโอน' };
  const formatMoney = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatDate = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' });
  const nameOrder = new Intl.Collator('th-TH', { numeric: true });
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const money = value => '฿' + formatMoney.format(value / 100);
  const cents = value => Math.round(Number(value) * 100);
  const date = value => {
    const parsed = new Date(value || '');
    return Number.isNaN(parsed.getTime()) ? '—' : formatDate.format(parsed);
  };

  let rows = [], filter = 'open', selected, pending, storageKey, loading = false, submitting = false, started = false;
  let roster = null, rosterBusy = false;
  let pinEmployee = null;
  const rosterChanges = new Map();
  const chosenBills = new Set();

  function show(id, message = '') {
    const element = byId(id);
    element.textContent = message;
    element.hidden = !message;
  }

  async function rpc(name, args) {
    if (!navigator.onLine) throw new Error('กรุณาเชื่อมต่ออินเทอร์เน็ต');
    const result = await window.BOY_AUTH_CLIENT.rpc(name, args).abortSignal(AbortSignal.timeout(12000));
    if (result.error) throw Object.assign(new Error(result.error.message), { code: result.error.code, status: result.status });
    return result.data;
  }

  function errorMessage(error, fallback) {
    if (error.status === 401) return 'กรุณาเข้าสู่ระบบ BOY อีกครั้ง';
    if (error.code === '42501' || error.status === 403) return 'บัญชีนี้ไม่มีสิทธิ์จัดการยอดเซ็นร้านเนื้อย่าง';
    if (error.code === 'PGRST202') return 'ฟังก์ชันยอดเซ็นยังไม่เปิดใช้งาน';
    if (!navigator.onLine) return 'กรุณาเชื่อมต่ออินเทอร์เน็ต';
    return fallback;
  }

  function readPending() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey));
      const validLine = line => uuid.test(line.tab_id) && Number.isSafeInteger(cents(line.amount)) && cents(line.amount)>0;
      if (saved && uuid.test(saved.request_id) && Object.hasOwn(labels, saved.method)
        && (Array.isArray(saved.entries) ? saved.entries.length && saved.entries.every(validLine) : validLine(saved))) return saved;
    } catch (_) { /* New window or storage is unavailable. */ }
    return null;
  }

  function writePending(next) {
    if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
    else sessionStorage.removeItem(storageKey);
    pending = next;
  }

  function employeeGroups() {
    const grouped = new Map();
    for (const row of rows) {
      const group = grouped.get(row.employeeId) || { id: row.employeeId, name: row.employeeName, balance: 0, total: 0, bills: [] };
      group.balance += row.balance;
      group.total += row.total;
      group.bills.push(row);
      grouped.set(row.employeeId, group);
    }
    return [...grouped.values()].sort((left, right) => right.balance - left.balance || nameOrder.compare(left.name, right.name));
  }

  function renderBill(row, expanded) {
    const items = (row.items || []).map(item => `<li><span>${esc(item.name)} × ${esc(item.quantity)}${item.note ? `<br><small>${esc(item.note)}</small>` : ''}</span><span>${money(cents(item.total))}</span></li>`).join('');
    const payments = (row.payments || []).map(payment => `<li><span>${esc(labels[payment.method] || 'รับชำระ')} · ${esc(date(payment.paidAt))}</span><span>${money(cents(payment.amount))}</span></li>`).join('');
    return `<details class="bill" data-bill="${esc(row.id)}"${expanded ? ' open' : ''}>
      <summary class="bill-heading"><div><strong>บิล ${esc(row.orderNo)}</strong><small>${esc(date(row.orderedAt))}</small></div>
        <div class="bill-amount"><small>${row.balance > 0 ? 'ค้างชำระ' : 'ชำระครบ'}</small><strong>${money(row.balance || row.total)}</strong></div><span class="chevron" aria-hidden="true">›</span></summary>
      <div class="bill-body"><ul class="bill-lines">${items}</ul>${row.note ? `<p class="note">${esc(row.note)}</p>` : ''}
        ${payments ? `<div class="payment-history"><strong>ประวัติรับชำระ</strong><ul class="bill-lines">${payments}</ul></div>` : ''}
        <div class="bill-footer"><small>ยอดเซ็น ${money(row.total)}</small>${row.balance > 0 ? `<button type="button" class="primary-button" data-pay="${esc(row.id)}"${pending ? ' disabled' : ''}>รับชำระ</button>` : ''}</div>
      </div></details>`;
  }

  function render() {
    const open = new Set([...list.querySelectorAll('details[open]')].map(details => details.dataset.bill));
    const total = rows.reduce((sum, row) => ({ balance: sum.balance + row.balance, paid: sum.paid + row.paid, sale: sum.sale + row.total }), { balance: 0, paid: 0, sale: 0 });
    for (const [key, value] of Object.entries(total)) byId(`${key}-total`).textContent = money(value);
    const groups = employeeGroups();
    const names = groups.reduce((counts, group) => counts.set(group.name, (counts.get(group.name) || 0) + 1), new Map());
    list.innerHTML = groups.map(group => {
      const bills = group.bills.filter(row => filter === 'all' || (filter === 'open' ? row.balance > 0 : row.balance === 0));
      if (!bills.length) return '';
      const openBills = bills.filter(row => row.balance > 0);
      const chosen = openBills.filter(row => chosenBills.has(row.id));
      return `<article class="employee"><header class="employee-header"><div><h2>${esc(group.name)}${names.get(group.name) > 1 ? ` <small>${esc(group.id)}</small>` : ''}</h2><small>ยอดเซ็นสะสม ${money(group.total)}</small></div>
        <div class="em-balance"><small>ค้างชำระ</small><strong>${money(group.balance)}</strong></div></header>
        ${openBills.length ? `<div class="batch-tools"><label><input type="checkbox" data-all-bills="${esc(group.id)}"${chosen.length === openBills.length ? ' checked' : ''}> เลือกทุกบิลค้าง</label>
          <button type="button" data-pay-batch="${esc(group.id)}"${chosen.length && !pending ? '' : ' disabled'}>รับชำระ ${chosen.length} บิล · ${money(chosen.reduce((sum,row) => sum+row.balance,0))}</button></div>` : ''}
        <div class="bills">${bills.map(row => `<div>${row.balance > 0 ? `<label class="select-bill"><input type="checkbox" data-choose-bill="${esc(row.id)}"${chosenBills.has(row.id) ? ' checked' : ''}> เลือกบิล ${esc(row.orderNo)}</label>` : ''}${renderBill(row, open.has(row.id))}</div>`).join('')}</div></article>`;
    }).join('') || `<div class="list-empty">${filter === 'open' ? 'ไม่มียอดค้างชำระ' : filter === 'paid' ? 'ยังไม่มีบิลที่ชำระครบ' : 'ยังไม่มีรายการเซ็น'}</div>`;
    byId('pending-box').hidden = !pending;
    if (pending) byId('pending-order').textContent = pending.orderNo || 'เดิม';
  }

  function setBusy(busy) {
    byId('reload').disabled = busy;
    list.setAttribute('aria-busy', String(busy));
  }

  async function load() {
    if (loading || submitting) return;
    loading = true;
    setBusy(true);
    if (!rows.length) list.textContent = 'กำลังโหลดยอดเซ็น…';
    show('error');
    try {
      const data = await rpc('grill_employee_tabs', {});
      if (!Array.isArray(data)) throw new Error('invalid tabs response');
      rows = data.map(row => ({ ...row, balance: cents(row.balance), paid: cents(row.paid), total: cents(row.total) }));
      render();
    } catch (error) {
      rows = [];
      list.replaceChildren();
      for (const key of ['balance', 'paid', 'sale']) byId(`${key}-total`).textContent = '—';
      show('error', errorMessage(error, 'โหลดยอดเซ็นไม่สำเร็จ กรุณาลองใหม่'));
    } finally {
      loading = false;
      setBusy(false);
    }
  }

  function updateRosterActions() {
    byId('save-roster').disabled = rosterBusy || !rosterChanges.size;
    byId('close-roster').disabled = rosterBusy;
    byId('roster-search').disabled = rosterBusy || !roster;
    for (const checkbox of rosterList.querySelectorAll('input')) checkbox.disabled = rosterBusy;
    for (const button of rosterList.querySelectorAll('button')) button.disabled = rosterBusy;
    byId('save-pin').disabled = rosterBusy;
    byId('remove-pin').disabled = rosterBusy || !pinEmployee?.pinRequired;
    byId('employee-pin').disabled = rosterBusy;
    byId('roster-count').textContent = roster
      ? `เลือกแล้ว ${roster.filter(row => rosterChanges.get(row.id) ?? row.selected).length} คน` : '';
  }

  function renderRoster() {
    if (!roster) return;
    const term = byId('roster-search').value.trim().toLocaleLowerCase('th-TH');
    const branches = new Map();
    for (const row of roster) {
      const title = row.branchName || row.branch;
      if (term && !`${row.name} ${row.id} ${title} ${row.branch}`.toLocaleLowerCase('th-TH').includes(term)) continue;
      if (!branches.has(row.branch)) branches.set(row.branch, { title, people: [] });
      branches.get(row.branch).people.push(row);
    }
    rosterList.innerHTML = [...branches.values()].sort((left, right) => nameOrder.compare(left.title, right.title)).map(({ title, people }) => {
      return `<fieldset><legend>${esc(title)}</legend>${people.map(row =>
        `<div class="roster-option"><label style="flex:1;min-width:0"><input type="checkbox" value="${esc(row.id)}"${(rosterChanges.get(row.id) ?? row.selected) ? ' checked' : ''}> <span>${esc(row.name)} <small>· ${esc(row.id)}</small></span></label><button type="button" data-pin="${esc(row.id)}">${row.pinRequired ? 'แก้ไขรหัส' : 'ตั้ง PIN'}</button></div>`
      ).join('')}</fieldset>`;
    }).join('') || `<p class="list-empty">${term ? 'ไม่พบรายชื่อ' : 'ไม่มีพนักงานที่เปิดใช้งาน'}</p>`;
    updateRosterActions();
  }

  async function loadRoster() {
    if (rosterBusy) return;
    rosterBusy = true;
    roster = null;
    pinEmployee = null;
    byId('pin-editor').hidden = true;
    byId('employee-pin').value = '';
    rosterChanges.clear();
    rosterList.textContent = 'กำลังโหลดรายชื่อ…';
    rosterList.setAttribute('aria-busy', 'true');
    byId('reload-roster').hidden = true;
    show('roster-error');
    updateRosterActions();
    try {
      const data = await rpc('grill_tab_employee_settings', {});
      if (!Array.isArray(data)) throw new Error('invalid roster response');
      roster = data;
    } catch (error) {
      rosterList.replaceChildren();
      byId('reload-roster').hidden = false;
      show('roster-error', errorMessage(error, 'โหลดรายชื่อไม่สำเร็จ กรุณาลองใหม่'));
    } finally {
      rosterBusy = false;
      rosterList.setAttribute('aria-busy', 'false');
      renderRoster();
      updateRosterActions();
    }
  }

  async function saveRoster(event) {
    event.preventDefault();
    if (!roster || !rosterChanges.size || rosterBusy) return;
    rosterBusy = true;
    show('roster-error');
    updateRosterActions();
    const changes = [...rosterChanges];
    try {
      const saved = await rpc('save_grill_tab_employee_settings', {
        enable_ids: changes.filter(([, checked]) => checked).map(([id]) => id),
        disable_ids: changes.filter(([, checked]) => !checked).map(([id]) => id),
      });
      if (!Array.isArray(saved)) throw new Error('invalid roster response');
      rosterDialog.close();
      show('status', `บันทึกแล้ว · เลือกได้ที่ POS ${saved.filter(row => row.selected).length} คน`);
    } catch (error) {
      show('roster-error', errorMessage(error, 'บันทึกไม่สำเร็จ กรุณาลองใหม่'));
    } finally {
      rosterBusy = false;
      updateRosterActions();
    }
  }

  async function savePin(remove) {
    if (!pinEmployee || rosterBusy) return;
    const newPin = remove ? null : byId('employee-pin').value;
    if (!remove && !/^[0-9]{4}$/.test(newPin)) {
      show('roster-error', 'กรอก PIN เป็นตัวเลข 4 หลัก');
      return;
    }
    rosterBusy = true;
    show('roster-error');
    updateRosterActions();
    try {
      const result = await rpc('set_grill_tab_employee_pin', { target_employee: pinEmployee.id, new_pin: newPin });
      if (result?.pinRequired !== !remove) throw new Error('invalid PIN response');
      pinEmployee.pinRequired = result.pinRequired;
      byId('pin-editor').hidden = true;
      show('status', remove ? 'เอา PIN ออกแล้ว' : 'บันทึก PIN แล้ว');
    } catch (error) {
      show('roster-error', errorMessage(error, 'บันทึก PIN ไม่สำเร็จ กรุณาลองใหม่'));
    } finally {
      byId('employee-pin').value = '';
      rosterBusy = false;
      renderRoster();
    }
  }

  function displayPayment(row, retry = false) {
    selected = row;
    form.reset();
    show('payment-error');
    const batch = Array.isArray(row.entries);
    byId('bill-ref').textContent = [row.employeeName, row.employeeId, batch ? row.orderNo : `บิล ${row.orderNo}`].filter(Boolean).join(' · ');
    byId('bill-balance').textContent = retry ? 'ตรวจสอบรายการรับเงินที่ส่งไปแล้ว' : 'ยอดค้าง ' + money(row.balance);
    fields[0].value = retry ? pending.amount : (row.balance / 100).toFixed(2);
    fields[0].max = retry ? String(pending.amount) : String(row.balance / 100);
    fields[1].value = retry ? pending.method : '';
    byId('amount-field').hidden = batch;
    fields[0].disabled = batch || retry;
    fields[1].disabled = retry;
    byId('record-payment').textContent = retry ? 'ตรวจสอบรายการเดิม' : 'ยืนยันรับเงิน';
    if (!dialog.open) dialog.showModal();
  }

  async function submit(event) {
    event.preventDefault();
    if (!selected || submitting || loading) return;
    show('payment-error');
    if (!pending) {
      const amount = selected.entries ? selected.balance : cents(fields[0].value);
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > selected.balance || !Object.hasOwn(labels, fields[1].value)) {
        show('payment-error', 'ตรวจสอบจำนวนเงินและช่องทางรับชำระ');
        return;
      }
      if (!navigator.onLine) { show('payment-error', 'กรุณาเชื่อมต่ออินเทอร์เน็ต'); return; }
      try {
        writePending({ request_id: crypto.randomUUID(), ...(selected.entries ? { entries: selected.entries } : { tab_id: selected.id, amount: amount / 100 }), method: fields[1].value, orderNo: selected.orderNo, employeeName: selected.employeeName, employeeId: selected.employeeId });
      } catch (_) {
        show('payment-error', 'เบราว์เซอร์ไม่พร้อมบันทึกรายการ กรุณาเปิด BOY ใหม่');
        return;
      }
    }
    submitting = true;
    fields.forEach(field => { field.disabled = true; });
    byId('record-payment').disabled = byId('cancel-payment').disabled = true;
    byId('record-payment').textContent = 'กำลังตรวจสอบ…';
    const { orderNo, employeeName, employeeId, ...request } = pending;
    try {
      const result = await rpc(request.entries ? 'settle_grill_employee_tabs' : 'settle_grill_employee_tab', request);
      if (!['saved', 'duplicate'].includes(result?.status) || result.balance == null || !Number.isFinite(Number(result.balance))) throw new Error('invalid payment response');
      writePending(null);
      for (const entry of request.entries || [request]) chosenBills.delete(entry.tab_id);
      dialog.close();
      show('status', `บันทึกรับชำระบิล ${orderNo} แล้ว · ${cents(result.balance) === 0 ? 'ชำระครบ' : 'คงเหลือ ' + money(cents(result.balance))}`);
    } catch (error) {
      if ((error.status === 400 && ['22023', 'P0001', '23514'].includes(error.code)) || [401, 403, 404].includes(error.status)) {
        writePending(null);
        dialog.close();
        show('status');
        submitting = false;
        await load();
        show('error', errorMessage(error, 'รับชำระไม่สำเร็จ กรุณาตรวจยอดค้างล่าสุดแล้วลองใหม่'));
        return;
      }
      displayPayment(pending, true);
      show('payment-error', 'ยังไม่ทราบผลรับชำระ กรุณาตรวจสอบรายการเดิม ไม่ต้องบันทึกซ้ำ');
    } finally {
      submitting = false;
      byId('record-payment').disabled = byId('cancel-payment').disabled = false;
    }
    if (!pending) await load();
    else render();
  }

  list.addEventListener('click', event => {
    const batch = event.target.closest('[data-pay-batch]');
    if (batch && !pending && !loading) {
      const selectedRows = rows.filter(row => row.employeeId === batch.dataset.payBatch && chosenBills.has(row.id) && row.balance>0);
      if (!selectedRows.length) return;
      const first = selectedRows[0];
      displayPayment({ employeeId:first.employeeId, employeeName:first.employeeName, orderNo:`${selectedRows.length} บิล`,
        balance:selectedRows.reduce((sum,row) => sum+row.balance,0),
        entries:selectedRows.map(row => ({ tab_id:row.id, amount:row.balance/100 })) });
      return;
    }
    const button = event.target.closest('[data-pay]');
    const row = rows.find(entry => entry.id === button?.dataset.pay);
    if (row?.balance > 0 && !pending && !loading) displayPayment(row);
  });
  list.addEventListener('change', event => {
    const {chooseBill,allBills} = event.target.dataset;
    if (!chooseBill && !allBills) return;
    const ids = chooseBill ? [chooseBill] : rows.filter(row => row.employeeId === allBills && row.balance>0).map(row => row.id);
    for (const id of ids) {
      if (event.target.checked) chosenBills.add(id);
      else chosenBills.delete(id);
    }
    render();
  });
  byId('filters').addEventListener('click', event => {
    const clicked = event.target.closest('[data-filter]');
    if (!clicked || loading) return;
    filter = clicked.dataset.filter;
    for (const button of byId('filters').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button === clicked));
    if (byId('error').hidden) render();
  });
  byId('reload').onclick = load;
  byId('resume').onclick = () => { if (pending) displayPayment(pending, true); };
  byId('cancel-payment').onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
  form.addEventListener('submit', submit);
  byId('edit-roster').onclick = () => {
    byId('roster-search').value = '';
    rosterDialog.showModal();
    loadRoster();
  };
  byId('close-roster').onclick = () => rosterDialog.close();
  byId('reload-roster').onclick = loadRoster;
  byId('roster-search').oninput = renderRoster;
  rosterDialog.addEventListener('cancel', event => { if (rosterBusy) event.preventDefault(); });
  byId('roster-form').addEventListener('submit', saveRoster);
  byId('save-pin').onclick = () => savePin(false);
  byId('remove-pin').onclick = () => savePin(true);
  rosterDialog.addEventListener('close', () => { byId('employee-pin').value = ''; });
  rosterList.addEventListener('click', event => {
    const id = event.target.closest('[data-pin]')?.dataset.pin;
    if (!id || rosterBusy) return;
    pinEmployee = roster?.find(row => row.id === id);
    if (!pinEmployee) return;
    show('roster-error');
    byId('pin-employee').textContent = `PIN 4 หลัก · ${pinEmployee.name}`;
    byId('pin-editor').hidden = false;
    byId('employee-pin').value = '';
    updateRosterActions();
    byId('employee-pin').focus();
  });
  rosterList.addEventListener('change', event => {
    const row = roster?.find(entry => entry.id === event.target.value);
    if (!row) return;
    if (event.target.checked === row.selected) rosterChanges.delete(row.id);
    else rosterChanges.set(row.id, event.target.checked);
    updateRosterActions();
  });
  function start() {
    const userId = window.BOY_AUTH_CONTEXT?.user?.id;
    if (started || !userId || !window.BOY_AUTH_CLIENT) return;
    started = true;
    byId('roster-tools').hidden = window.BOY_AUTH_CONTEXT.profile?.company_role !== 'admin';
    storageKey = 'boy-grill-tab-payment:' + userId;
    pending = readPending();
    if (pending) {
      byId('pending-box').hidden = false;
      byId('pending-order').textContent = pending.orderNo || 'เดิม';
    }
    load();
  }
  window.addEventListener('boy-auth-ready', start);
  start();
})();
