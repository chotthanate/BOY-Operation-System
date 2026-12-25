(() => {
  window.boyStandalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (!window.boyStandalone) return;
  const root = new URL('./', location.href);
  // Let form/draft navigation guards handle their own links first.
  window.addEventListener('click', event => {
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]:not([download])');
    if (!link || link.getAttribute('href').startsWith('#')) return;
    const url = new URL(link.href, root);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname) ||
        !/^[\w-]*\.html$/.test(url.pathname.slice(root.pathname.length))) return;
    event.preventDefault();
    location.assign(url.href);
  });
})();
