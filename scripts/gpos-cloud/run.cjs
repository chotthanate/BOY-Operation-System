"use strict";

const { chromium } = require("playwright");
const { gunzipSync } = require("node:zlib");
const { bangkokDate, parseDailyReport, dailyRows } = require("../gpos-report.cjs");

const gposUrl = "https://gpos_web-1pq8t2.th.biot-apps.com/branch/reports_sales_by_day";
const required = (key) => { const value = process.env[key]; if (!value) throw new Error(`Missing ${key}`); return value; };

function decodeAuthBundle(value) {
  const bytes = Buffer.from(value, "base64");
  return JSON.parse((bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString("utf8"));
}

async function restoreLogin(page) {
  if (!new URL(page.url()).pathname.startsWith("/login")) return;
  const username = process.env.GPOS_LOGIN_EMAIL;
  const password = process.env.GPOS_LOGIN_PASSWORD;
  if (!username || !password) throw new Error("GPOS session expired; login credentials are not configured");
  const acceptance = page.locator('input[type="checkbox"]').nth(1);
  if (!(await acceptance.isChecked())) {
    throw new Error("GPOS session expired; a person must accept the login terms again");
  }
  await page.getByPlaceholder("กรุณากรอกบัญชี").fill(username);
  await page.getByPlaceholder("กรุณากรอกรหัสผ่านเข้าสู่ระบบ").fill(password);
  await page.getByRole("button", { name: "เข้าสู่ระบบ" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20000 }).catch(() => {
    throw new Error("GPOS login did not complete after submitting the configured credentials");
  });
  if (new URL(page.url()).pathname !== new URL(gposUrl).pathname) {
    await page.goto(gposUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
  }
}

async function selectReportRange(page, label) {
  const presets = page.locator("a:visible,button:visible,[role=option]:visible,[role=menuitem]:visible")
    .filter({hasText:label});
  const openDatePicker = async () => {
    const clicked = await page.evaluate(() => {
      const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
      const matches = [...document.querySelectorAll("button,input,[role=button],[aria-haspopup]")].filter((el) => {
        if (!visible(el) || el.disabled) return false;
        const value = [el.value, el.innerText, el.getAttribute("aria-label"), el.getAttribute("placeholder")].filter(Boolean).join(" ");
        return el.type === "date" || /\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|เลือก(?:ช่วง)?วันที่|date range/i.test(value);
      });
      matches[0]?.click();
      return matches.length > 0;
    });
    if (!clicked) throw new Error("GPOS report date controls unavailable and today's row is not present");
  };
  if (!(await presets.first().isVisible())) await openDatePicker();
  const ready = await presets.first().waitFor({ state: "visible", timeout: 4000 }).then(() => true, () => false);
  if (!ready) return false;
  // Some versions render the preset below the report or inside an overflow container.
  await presets.first().evaluate((el) => el.click());
  return true;
}

const selectToday = (page) => selectReportRange(page, /^\s*(วันนี้|Today)\s*$/i);
const selectLastWeek = (page) => selectReportRange(page, /^\s*(7\s*วันที่ผ่านมา|Last\s+7\s+days)\s*$/i);

async function readReport(page) {
  return page.evaluate(() => {
    const header = [...document.querySelectorAll("th,[role=columnheader]")].find((cell) =>
      cell.textContent.replace(/\s+/g, " ").trim() === "ยอดขายสุทธิ (฿)" && cell.getClientRects().length
    );
    if (!header) return null;
    const headerRow = header.closest("tr,[role=row]");
    const table = header.closest("table,[role=table],[role=grid]");
    if (!headerRow || !table) throw new Error("GPOS report header has no table or grid");
    const headers = [...headerRow.querySelectorAll("th,[role=columnheader]")].map((cell) => cell.textContent.trim());
    const rows = [...table.querySelectorAll("tr,[role=row]")].filter((row) => row !== headerRow).map((row) =>
      [...row.querySelectorAll("td,[role=cell],[role=gridcell]")].map((cell) => cell.textContent.trim())
    ).filter((row) => row.length);
    return { headers, rows };
  });
}
async function readToday(page, date, afterLogin = false) {
  if (!afterLogin) await page.goto(gposUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForFunction(() => location.pathname === "/login" || [...document.querySelectorAll("th,[role=columnheader]")].some((cell) => cell.textContent.includes("ยอดขายสุทธิ")), null, { timeout: 30000 });
  await restoreLogin(page);
  await page.getByRole("columnheader", { name: "ยอดขายสุทธิ (฿)" }).waitFor({ timeout: 30000 });
  const initial = await readReport(page);
  if (initial && dailyRows(initial, date).rows.length) return parseDailyReport(initial, date);
  console.log(`GPOS report opened; initial rows: ${initial?.rows.length ?? 0}`);
  let lastDates = [];
  for (const [name, selectRange] of [["Today", selectToday], ["Last 7 days", selectLastWeek]]) {
    if (!(await selectRange(page))) continue;
    const deadline = Date.now() + 15000;
    do {
      if (new URL(page.url()).pathname.startsWith("/login")) {
        if (afterLogin) throw new Error("GPOS login expired again while loading the selected date");
        console.log("GPOS requested login after date selection; retrying once");
        await restoreLogin(page);
        return readToday(page, date, true);
      }
      const report = await readReport(page).catch((error) => {
        if (/execution context was destroyed|cannot find context/i.test(error.message)) return null;
        throw error;
      });
      if (report) {
        if (dailyRows(report, date).rows.length) return parseDailyReport(report, date);
        lastDates = report.rows.map((row) => /^[\d/.-]{6,12}$/.test(row[0]) ? row[0] : "other");
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    } while (Date.now() < deadline);
    console.log(`GPOS ${name} did not contain the requested daily row`);
  }
  const state = await page.evaluate(() => ({
    stillOnReport: location.pathname === "/branch/reports_sales_by_day",
    login: location.pathname.startsWith("/login"),
    explicitEmpty: /ไม่พบข้อมูล|ไม่มีข้อมูล|No data available/i.test(document.body.innerText),
    dateControls: [...document.querySelectorAll("button,input,[role=button]")].flatMap((el) =>
      el.getClientRects().length ? [el.value || el.textContent.trim()].filter((value) => /^\d{4}-\d{2}-\d{2}$|^\d{1,2}\/\d{1,2}\/\d{4}$/.test(value)) : []
    ).slice(0, 8)
  }));
  console.log(`GPOS report after date presets: ${JSON.stringify({ ...state, lastDates })}`);
  throw new Error("GPOS report did not return today's all-channel row after checking the date presets");
}

async function publishPreview(snapshot) {
  if (snapshot.date !== bangkokDate()) throw new Error("Bangkok date changed during extraction");
  const response = await fetch(`${required("BOY_SUPABASE_URL")}/rest/v1/rpc/save_gpos_dashboard_snapshot_worker`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: required("BOY_SUPABASE_PUBLISHABLE_KEY") },
    body: JSON.stringify({ target_date: snapshot.date, sales_amount: snapshot.netSales, sales_orders: snapshot.orders, ingest_token: required("BOY_GPOS_INGEST_TOKEN") })
  });
  if (!response.ok) throw new Error(`Supabase rejected GPOS preview (${response.status})`);
}

async function main() {
  const authBundle = decodeAuthBundle(required("GPOS_AUTH_STATE_B64"));
  const authState = authBundle.storageState || authBundle;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ storageState: authState, timezoneId: "Asia/Bangkok", locale: "th-TH" });
    if (authBundle.sessionStorage?.entries?.length) {
      await context.addInitScript(({ origin, entries }) => {
        if (location.origin === origin) for (const [key, value] of entries) sessionStorage.setItem(key, value);
      }, authBundle.sessionStorage);
    }
    const page = await context.newPage();
    const snapshot = await readToday(page, bangkokDate());
    await publishPreview(snapshot);
    console.log(`GPOS preview updated: ${snapshot.date}, ${snapshot.orders} orders`);
  } finally { await browser.close(); }
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { decodeAuthBundle, restoreLogin, selectToday, readToday };
