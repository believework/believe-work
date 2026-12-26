import { mountAppController } from './ui/appController';

document.addEventListener('DOMContentLoaded', () => {
  const rootEl = document.getElementById('app-root');
  if (!rootEl) return;
  mountAppController(rootEl);
});
