import { mountAppController } from './ui/appController';

// Tier 1 Demo Key quota defense — installed before any Google Maps script loads
function installGlobalMapsQuotaListener(): void {
  const triggerBanner = () => {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  };

  (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
    triggerBanner();
  };

  const origConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    origConsoleError(...args);
    const joined = args.map((a) => String(a ?? '')).join(' ');
    if (/OverQuotaMapError|QuotaExceededError|OVER_QUERY_LIMIT|RESOURCE_EXHAUSTED/i.test(joined)) {
      triggerBanner();
    }
  };
}

installGlobalMapsQuotaListener();

document.addEventListener('DOMContentLoaded', () => {
  const rootEl = document.getElementById('app-root');
  if (!rootEl) return;
  mountAppController(rootEl);
});
