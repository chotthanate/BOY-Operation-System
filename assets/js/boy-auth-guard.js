(() => {
  "use strict";
  if (document.documentElement?.dataset?.bigcChooseBranch === "true") return;
  const style = document.querySelector("#boyAuthPendingStyle");
  const reveal = () => { window.BOY_AUTH_SCREEN?.ready(); document.querySelector('#boyAuthFallback')?.remove(); if (style) style.remove(); };
  const ready = (context) => {
    window.BOY_AUTH_CONTEXT = context;
    reveal();
    window.dispatchEvent(new CustomEvent("boy-auth-ready", { detail: context }));
  };
  const block = (message) => {
    if (window.BOY_AUTH_SCREEN) { window.BOY_AUTH_SCREEN.failed(message); return; }
    reveal();
    document.body.innerHTML = `<main style="max-width:420px;margin:15vh auto;padding:24px;font-family:system-ui;text-align:center"><h1>ยังเปิดหน้านี้ไม่ได้</h1><p>${message}</p><a href="burger.html" style="display:inline-block;margin-top:12px;padding:12px 18px;border-radius:12px;background:#08735e;color:white;text-decoration:none;font-weight:700">ไปหน้าเข้าสู่ระบบ</a></main>`;
  };
  const config = window.BOY_CENTRAL_CONFIG || {};
  const requireOnlineLogin = document.body?.dataset.requireOnline === "1";
  const requireOnline = requireOnlineLogin || new URLSearchParams(location.search).get("online") === "1";
  const allowLocalAccess = () => {
    if (!window.BOY_LOCAL_ACCESS?.hasAccess()) return false;
    const context = window.BOY_LOCAL_ACCESS.session();
    document.documentElement.dataset.boyAccess = "local";
    ready(context);
    return true;
  };
  if (!requireOnline && allowLocalAccess()) return;
  if (!window.supabase || !config.url || !config.publishableKey) { block("ระบบเข้าสู่ระบบเชื่อมต่อไม่สำเร็จ"); return; }
  let client;
  try { client = window.supabase.createClient(config.url, config.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, lockAcquireTimeout: 5000,
      ...(window.BOY_SESSION_STORAGE ? {storage:window.BOY_SESSION_STORAGE.storage} : {}) }
  }); } catch (_) { block('ระบบเข้าสู่ระบบเชื่อมต่อไม่สำเร็จ กรุณาลองใหม่'); return; }
  window.BOY_AUTH_CLIENT = client;
  const deadline = (promise,message) => {
    let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),8000);})]).finally(()=>clearTimeout(timer));
  };
  let running;
  const check = () => {
    if(running)return running;
    window.BOY_AUTH_SCREEN?.checking?.('กำลังอ่านสถานะเข้าใช้…');
    running=(async()=>{
    const {data,error}=await deadline(client.auth.getSession(),'อ่านสถานะเข้าใช้ไม่สำเร็จ กรุณาลองใหม่หรือเข้าสู่ระบบอีกครั้ง');
    if (!error && data?.session) {
      const requiredRole = document.body?.dataset.requiredRole;
      const page = location.pathname.split("/").pop() || "index.html";
      if (requiredRole || page !== "bigc-v2.html") {
        window.BOY_AUTH_SCREEN?.checking?.('กำลังตรวจสิทธิ์บัญชี…');
        const { data: profile, error: profileError } = await deadline(client.schema("boy_central").from("profiles").select("company_role,active,employee_code").eq("user_id", data.session.user.id).maybeSingle(),'ตรวจสิทธิ์บัญชีใช้เวลานาน กรุณาลองใหม่');
        if (profileError) { block("ตรวจสิทธิ์บัญชีไม่สำเร็จ กรุณาลองใหม่"); return; }
        if (!profile?.active) { block("บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้งาน"); return; }
        if (profile.employee_code === "BIGC-SHARED-STAFF" && page !== "bigc-v2.html") {
          window.BOY_LOCAL_ACCESS?.clear();
          location.replace("bigc-v2.html?online=1"); return;
        }
        if (requiredRole && profile.company_role !== requiredRole) { block("บัญชีนี้ไม่มีสิทธิ์แก้ข้อมูลกลาง"); return; }
        data.session.profile = profile;
      }
      ready(data.session);
      return;
    }
    if (!requireOnline && allowLocalAccess()) return;
    const next = `${location.pathname.split("/").pop() || "index.html"}${location.search}${location.hash}`;
    location.replace(`burger.html?${requireOnlineLogin ? 'online=1&' : ''}next=${encodeURIComponent(next)}`);
    })().catch(error => { if (requireOnline || !allowLocalAccess()) block(/^[ก-๙]/.test(error.message||'')?error.message:"ตรวจการเข้าใช้ไม่สำเร็จ กรุณาลองใหม่"); }).finally(()=>{running=null;});
    return running;
  };
  window.BOY_AUTH_RETRY=check;check();
})();
