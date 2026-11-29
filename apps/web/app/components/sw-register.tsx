'use client';

import { useEffect } from 'react';

// Registers the service worker for installable-PWA + offline support.
// Production only — a SW in dev fights Turbopack HMR. Renders nothing.
export function SwRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    // A script URL per deploy installs a new worker on each deploy, and its
    // activate step drops the previous deploy's cache (public/sw.js).
    const register = () => {
      navigator.serviceWorker.register(`/sw.js?v=${process.env.SW_VERSION}`).catch(() => {
        /* registration failures are non-fatal */
      });
    };
    // Hydration usually runs after `load` has fired, and a listener added then
    // never runs: the worker was never registered in production.
    if (document.readyState === 'complete') {
      register();
      return;
    }
    window.addEventListener('load', register);
    return () => window.removeEventListener('load', register);
  }, []);

  return null;
}
