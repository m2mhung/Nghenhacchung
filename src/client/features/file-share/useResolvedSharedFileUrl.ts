import { useSyncExternalStore } from 'react';

function subscribe(update: () => void) {
  window.addEventListener('nnc:p2p-file-ready', update);
  return () => window.removeEventListener('nnc:p2p-file-ready', update);
}

export function useResolvedSharedFileUrl(url: string) {
  const peer = /^p2p-(file|audio):\/\//.test(url);
  const resolvedUrl = useSyncExternalStore(peer ? subscribe : () => () => {}, () =>
    peer ? window.__nncResolveP2PFileUrl?.(url) ?? window.__nncResolveP2PAudioUrl?.(url) ?? null : url
  );
  return { resolvedUrl, isSyncingP2P: peer && !resolvedUrl };
}
