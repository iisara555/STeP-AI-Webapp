import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/noto-sans-thai-looped/thai-400.css';
import '@fontsource/noto-sans-thai-looped/thai-500.css';
import '@fontsource/noto-sans-thai-looped/thai-600.css';
import '@fontsource/noto-sans-thai-looped/thai-700.css';
import '@fontsource/noto-sans-thai-looped/latin-400.css';
import '@fontsource/noto-sans-thai-looped/latin-500.css';
import '@fontsource/noto-sans-thai-looped/latin-600.css';
import '@fontsource/noto-sans-thai-looped/latin-700.css';
import '@fontsource/noto-sans-thai/thai-400.css';
import '@fontsource/noto-sans-thai/thai-500.css';
import '@fontsource/noto-sans-thai/thai-600.css';
import '@fontsource/noto-sans-thai/thai-700.css';
import '@fontsource/noto-sans-thai/latin-400.css';
import '@fontsource/noto-sans-thai/latin-500.css';
import '@fontsource/noto-sans-thai/latin-600.css';
import '@fontsource/noto-sans-thai/latin-700.css';
import './styles.css';
import './desktop-ui.css';
import './touch-layout.css';
import './mobile-chat.css';
import './zones-dark.css';
import './setup-wizard.css';
import { App } from './App.tsx';
import { onForeground } from './foreground.ts';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js')
    .then((registration) => {
      const ready = () => {
        if (registration.waiting && navigator.serviceWorker.controller)
          window.dispatchEvent(new Event('step-update-ready'));
      };
      ready();
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed') ready();
        });
      });
      let lastCheck = Date.now();
      const check = () => {
        lastCheck = Date.now();
        void registration
          .update()
          .then(ready)
          .catch(() => undefined);
      };
      onForeground(() => {
        ready();
        if (Date.now() - lastCheck >= 60_000) check();
      });
      // An app that stays open all day never comes back to the foreground, so look for a new version now and then too.
      window.setInterval(() => {
        if (document.visibilityState === 'visible' && navigator.onLine) check();
      }, 10 * 60_000);
    })
    .catch(() => {});
}
