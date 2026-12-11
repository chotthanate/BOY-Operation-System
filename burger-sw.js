const CACHE_NAME = "boy-burger-v30";
const APP_SHELL = [
  "./burger.html",
  "./assets/css/burger.css?v=20260926-2",
  "./assets/css/burger-expense.css?v=20260927-1",
  "./assets/css/burger-history.css",
  "./assets/css/burger-central.css?v=20261008-3",
  "./assets/css/boy-pin-login.css?v=20260915-1",
  "./assets/css/store-chrome.css?v=20261008-2",
  "./assets/js/boy-central-config.js?v=20261002-3",
  "./assets/js/boy-local-access.js?v=20260922-1",
  "./assets/js/burger.js?v=20261121-expense1",
  "./assets/js/boy-branches.js?v=20261105-2",
  "./assets/js/expense-app.js?v=20261121-expense1",
  "./assets/css/expense-app.css?v=20261121-expense1",
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("boy-burger-") && key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const request = event.request;
  const url = new URL(request.url);
  const expenseNavigation = request.mode === "navigate" && url.origin === self.location.origin
    && ["expenses.html", "household-expenses.html", "reimbursements.html"].some(page => url.pathname === new URL(page, self.registration.scope).pathname);
  // A deployment can change the expense dialog while an old HTML shell is
  // still fresh in the browser HTTP cache. Validate HTML before opening it.
  let persist = Promise.resolve();
  const responsePromise = fetch(request, expenseNavigation ? {cache: "no-cache"} : undefined).then((response) => {
    if (response.ok) {
      const copy = response.clone();
      persist = caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => {});
    }
    return response;
  }).catch(async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    if (expenseNavigation) return new Response("ยังเปิดหน้ารายจ่ายไม่ได้ กรุณาเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่", {
      status: 503, headers: {"Content-Type": "text/plain; charset=utf-8"}
    });
    if (request.mode === "navigate") return caches.match("./burger.html");
    return Response.error();
  });
  event.respondWith(responsePromise);
  event.waitUntil(responsePromise.then(() => persist).catch(() => {}));
});
