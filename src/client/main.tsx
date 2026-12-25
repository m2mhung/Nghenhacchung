import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { RoomProvider } from './context/RoomContext.js';
import { App } from './App.js';
import { registerServiceWorker } from './features/pwa/index.js';
import { SleepTimerProvider } from './features/sleep-timer/index.js';
import { initThemeStore } from './features/theme/themeStore.js';
import { initAccount } from './features/account/accountStore.js';
import { AppErrorBoundary } from './features/AppErrorBoundary.js';
import { AppVersionBadge } from './features/AppVersionBadge.js';

void registerServiceWorker();
initThemeStore();
initAccount();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found in index.html');
}

createRoot(rootEl).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <SleepTimerProvider>
        <RoomProvider>
          <App />
          <AppVersionBadge />
        </RoomProvider>
      </SleepTimerProvider>
    </AppErrorBoundary>
  </React.StrictMode>
);
