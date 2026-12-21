import { useSyncExternalStore } from 'react';

function subscribe(update: () => void) {
  window.addEventListener('nnc:p2p-file-ready', update);
  return () => window.removeEventListener('nnc:p2p-file-ready', update);
}

const noopSubscribe = () => () => {};

export function useResolvedSharedFileUrl(url: string) {
  const peer = /^p2p-(file|audio):\/\//.test(url);
  const resolvedUrl = useSyncExternalStore(peer ? subscribe : noopSubscribe, () => {
    if (!peer) return url;
    // The legacy audio resolver returns the canonical URL until assembly finishes.
    const result = window.__nncResolveP2PFileUrl?.(url) ?? window.__nncResolveP2PAudioUrl?.(url);
    return result && result !== url ? result : null;
  });
  return { resolvedUrl, isSyncingP2P: peer && !resolvedUrl };
}
