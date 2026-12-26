import { mountAppController } from './ui/appController';

function redirectOutOfLineBrowserIfNeeded(): boolean {
  const ua = navigator.userAgent || '';
  if (!/\bLine\//i.test(ua)) return false;

  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('openExternalBrowser') === '1') {
      return false;
    }
    url.searchParams.set('openExternalBrowser', '1');
    window.location.replace(url.toString());
    return true;
  } catch {
    return false;
  }
}

const redirecting = redirectOutOfLineBrowserIfNeeded();

if (!redirecting) {
  document.addEventListener('DOMContentLoaded', () => {
    const rootEl = document.getElementById('app-root');
    if (!rootEl) return;
    mountAppController(rootEl);
  });
}
