const test = require("node:test");
const assert = require("node:assert/strict");
const { decodeAuthBundle, restoreLogin, readToday } = require("../scripts/gpos-cloud/run.cjs");
const { chromium } = require("playwright");
const { gzipSync } = require("node:zlib");

test("decodes a compressed browser session", () => {
  const state = { storageState: { cookies: [], origins: [] }, sessionStorage: { entries: [["key", "value"]] } };
  const encoded = gzipSync(Buffer.from(JSON.stringify(state))).toString("base64");
  assert.deepEqual(decodeAuthBundle(encoded), state);
});

test("expired GPOS session never accepts service terms automatically", async () => {
  const actions = [];
  process.env.GPOS_LOGIN_EMAIL = "test@example.invalid";
  process.env.GPOS_LOGIN_PASSWORD = "test-only";
  const page = {
    url: () => "https://gpos.example/login",
    locator: () => ({ nth: () => ({ isChecked: async () => false, check: async () => actions.push("checked") }) }),
    getByPlaceholder: () => ({ fill: async () => actions.push("filled") }),
    getByRole: () => ({ click: async () => actions.push("clicked") })
  };
  await assert.rejects(restoreLogin(page), /person must accept/);
  assert.deepEqual(actions, []);
  delete process.env.GPOS_LOGIN_EMAIL;
  delete process.env.GPOS_LOGIN_PASSWORD;
});

test("reads a dated report with no picker and uses Today when an old range is open", async () => {
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    for (const before of ["25/11/2026","24/11/2026"]) {
      const page=await browser.newPage();
      await page.route("**/*",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:`<!doctype html>
        ${before.startsWith("24") ? '<button onclick="document.querySelector(\'#preset\').hidden=false">24/11/2026 – 24/11/2026</button><button id="preset" hidden onclick="document.querySelector(\'#reportDate\').textContent=\'25/11/2569\'">วันนี้</button>' : ''}
        <table><thead><tr>${["วันที่","ช่องทาง","ช่องทางการขาย","ยอดขายสุทธิ (฿)","จำนวนออเดอร์"].map(h=>"<th>"+h+"</th>").join("")}</tr></thead>
        <tbody><tr><td id="reportDate">${before}</td><td>ทั้งหมด</td><td>ทั้งหมด</td><td>1,234.50</td><td>42</td></tr></tbody></table>`}));
      assert.deepEqual(await readToday(page,"2026-11-25"),{date:"2026-11-25",netSales:1234.5,orders:42});
      await page.close();
    }
  } finally { await browser.close(); }
});
