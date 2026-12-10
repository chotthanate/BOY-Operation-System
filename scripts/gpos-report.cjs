"use strict";

function bangkokDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function dailyRows({ headers, rows }, date) {
  const find = (label) => headers.findIndex((header) => header.trim() === label);
  const dateIndex = find("วันที่");
  const channelIndex = find("ช่องทาง");
  const saleChannelIndex = find("ช่องทางการขาย");
  const netIndex = find("ยอดขายสุทธิ (฿)");
  const ordersIndex = find("จำนวนออเดอร์");
  if ([dateIndex, channelIndex, saleChannelIndex, netIndex, ordersIndex].some((index) => index < 0)) {
    throw new Error("หัวตารางรายงาน GPOS เปลี่ยนไป");
  }
  const [year, month, day] = date.split("-").map(Number);
  const matching = rows.filter((row) => {
    const value = String(row[dateIndex] ?? "").trim();
    const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
    const sameDay = value === date || (dmy && +dmy[1] === day && +dmy[2] === month && (+dmy[3] === year || +dmy[3] === year + 543));
    return sameDay && row[channelIndex] === "ทั้งหมด" && row[saleChannelIndex] === "ทั้งหมด";
  });
  return {rows:matching,netIndex,ordersIndex};
}

function parseDailyReport(report, date) {
  const {rows:matching,netIndex,ordersIndex}=dailyRows(report,date);
  if (matching.length !== 1) throw new Error(`คาดว่า 1 แถวของ ${date} แต่พบ ${matching.length} แถว`);
  const amountText = String(matching[0][netIndex] ?? "").replaceAll(",", "").trim();
  const ordersText = String(matching[0][ordersIndex] ?? "").replaceAll(",", "").trim();
  const amount = amountText ? Number(amountText) : NaN;
  const orders = ordersText ? Number(ordersText) : NaN;
  if (!Number.isFinite(amount) || amount < 0 || !Number.isInteger(orders) || orders < 0) throw new Error("ยอด GPOS ไม่ใช่ตัวเลขที่ถูกต้อง");
  return { date, netSales: amount, orders };
}

module.exports = { bangkokDate, parseDailyReport, dailyRows };
