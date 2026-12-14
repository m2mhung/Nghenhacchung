import type { BrowserContext, Page } from '@playwright/test';
import type { LocalWebRtcSignalPacket } from '../src/client/transport/p2pSocketAdapter.js';

export async function wireStatelessWebRtcSignalRelay(
  contexts: BrowserContext[],
  getPages: () => Page[],
): Promise<void> {
  for (const context of contexts) {
    await context.exposeBinding('__nncLocalP2PSignalSend', (_source, packet: LocalWebRtcSignalPacket) => {
      for (const page of getPages()) {
        if (page.isClosed()) continue;
        void page.evaluate((signal) => window.__nncLocalP2PSignalReceive?.(signal), packet).catch(() => {
          // A peer may be navigating or closing.
        });
      }
    });
  }
}
