import { io } from 'socket.io-client';
import type { TypedClientSocket } from '../context/RoomContext.js';
import {
  createLocalBroadcastDriver,
  createP2PSocketAdapter,
  createPeerJsDriver,
} from './p2pSocketAdapter.js';
import type {
  PeerTransportDriver,
  ResolvedTransportKind,
  TransportSelectionMode,
} from './types.js';

export interface AdaptiveSocketOptions {
  serverUrl?: string;
  search?: string;
  mode?: TransportSelectionMode;
  p2pDriver?: PeerTransportDriver;
  fetchFn?: typeof fetch;
}

export interface AdaptiveClientSocket extends TypedClientSocket {
  getResolvedTransport: () => ResolvedTransportKind | null;
  waitUntilTransportResolved: () => Promise<ResolvedTransportKind>;
}

type GenericHandler = (...args: unknown[]) => void;

export function detectExplicitTransportFromSearch(
  rawSearch?: string
): TransportSelectionMode {
  try {
    const search =
      rawSearch ?? (typeof window !== 'undefined' ? window.location.search : '');
    if (!search) return 'auto';
    const params = new URLSearchParams(search);
    const val = (params.get('transport') ?? '').trim().toLowerCase();
    if (val === 'socketio' || val === 'socket.io' || val === 'ws') {
      return 'socketio';
    }
    if (val === 'p2p') {
      return 'p2p';
    }
    if (val === 'p2p-local' || val === 'local-p2p' || val === 'broadcast') {
      return 'p2p-local';
    }
    return 'auto';
  } catch {
    return 'auto';
  }
}

export async function probeBackendTransport(
  baseUrl: string,
  fetchFn?: typeof fetch,
  signal?: AbortSignal
): Promise<{ kind: ResolvedTransportKind; confirmedStatefulServer: boolean }> {
  const activeFetch =
    fetchFn ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);

  if (!activeFetch) {
    return { kind: 'socketio', confirmedStatefulServer: false };
  }

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const healthUrl = cleanBase ? `${cleanBase}/api/health` : '/api/health';

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 2500);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await activeFetch(healthUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: timeoutController.signal,
    });

    if (!res || !res.ok) {
      return { kind: 'p2p', confirmedStatefulServer: false };
    }

    const data = (await res.json()) as {
      ok?: boolean;
      mode?: string;
      transport?: string;
    };

    if (data?.mode === 'serverless' || data?.transport === 'p2p') {
      return { kind: 'p2p', confirmedStatefulServer: false };
    }

    if (data?.ok === true) {
      return { kind: 'socketio', confirmedStatefulServer: true };
    }

    return { kind: 'socketio', confirmedStatefulServer: false };
  } catch {
    return { kind: 'socketio', confirmedStatefulServer: false };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export function createAdaptiveSocket(
  options: AdaptiveSocketOptions = {}
): AdaptiveClientSocket {
  const baseUrl =
    options.serverUrl ??
    (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');

  const requestedMode =
    options.mode && options.mode !== 'auto'
      ? options.mode
      : detectExplicitTransportFromSearch(options.search);

  const registeredListeners = new Map<string, Set<GenericHandler>>();
  let innerSocket: TypedClientSocket | null = null;
  let resolvedKind: ResolvedTransportKind | null = null;
  let disposed = false;
  let wantsConnected = true;
  const probeAbortController = new AbortController();

  const attachAllListenersTo = (target: TypedClientSocket) => {
    for (const [event, handlers] of registeredListeners.entries()) {
      for (const fn of handlers) {
        (target as unknown as { on: (ev: string, cb: GenericHandler) => void }).on(event, fn);
      }
    }
  };

  const detachAllListenersFrom = (target: TypedClientSocket) => {
    for (const [event, handlers] of registeredListeners.entries()) {
      for (const fn of handlers) {
        (target as unknown as { off: (ev: string, cb: GenericHandler) => void }).off(event, fn);
      }
    }
  };

  const instantiateSocketForKind = (
    kind: ResolvedTransportKind,
    allowSocketIoFallbackToP2P: boolean
  ): TypedClientSocket => {
    resolvedKind = kind;

    if (kind === 'p2p' || kind === 'p2p-local') {
      const driver =
        options.p2pDriver ??
        (kind === 'p2p-local' ? createLocalBroadcastDriver() : createPeerJsDriver());
      const p2pSock = createP2PSocketAdapter({
        driver,
        autoConnect: wantsConnected,
        fetchFn: options.fetchFn,
      });
      attachAllListenersTo(p2pSock);
      return p2pSock;
    }

    const ioSock = io(baseUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      autoConnect: wantsConnected,
    }) as TypedClientSocket;

    if (allowSocketIoFallbackToP2P) {
      let everConnected = false;
      const onInitialConnect = () => {
        everConnected = true;
        ioSock.off('connect_error', onInitialConnectError);
      };
      const onInitialConnectError = () => {
        if (everConnected || disposed || innerSocket !== ioSock) return;
        ioSock.off('connect', onInitialConnect);
        ioSock.off('connect_error', onInitialConnectError);
        detachAllListenersFrom(ioSock);
        ioSock.disconnect();
        innerSocket = instantiateSocketForKind('p2p', false);
      };
      ioSock.on('connect', onInitialConnect);
      ioSock.on('connect_error', onInitialConnectError);
    }

    attachAllListenersTo(ioSock);
    return ioSock;
  };

  const isOffline = () => requestedMode !== 'p2p-local' &&
    typeof window !== 'undefined' && window.navigator.onLine === false;

  function waitForOnline(): Promise<void> {
    const signal = probeAbortController.signal;
    if (!isOffline() || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        window.removeEventListener('online', onOnline);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const onOnline = () => { if (!isOffline()) finish(); };
      window.addEventListener('online', onOnline);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  function startTransport(): Promise<ResolvedTransportKind> {
    if (requestedMode !== 'auto') {
      innerSocket = instantiateSocketForKind(requestedMode, false);
      return Promise.resolve(requestedMode);
    }
    return probeBackendTransport(baseUrl, options.fetchFn, probeAbortController.signal)
      .then(async ({ kind, confirmedStatefulServer }) => {
        // Connectivity may have changed while the backend probe was in flight.
        if (!disposed && isOffline()) {
          await waitForOnline();
          if (!disposed) return startTransport();
        }
        if (!disposed) innerSocket = instantiateSocketForKind(kind, !confirmedStatefulServer);
        return resolvedKind ?? kind;
      });
  }

  const readyPromise = isOffline()
    ? waitForOnline().then(() => disposed ? 'socketio' as const : startTransport())
    : startTransport();

  const wrapper = {
    get id() {
      return innerSocket?.id ?? '';
    },
    get connected() {
      return Boolean(innerSocket?.connected);
    },
    get disconnected() {
      return !wrapper.connected;
    },
    getResolvedTransport() {
      return resolvedKind;
    },
    waitUntilTransportResolved() {
      return readyPromise;
    },
    on(event: string, listener: GenericHandler) {
      let set = registeredListeners.get(event);
      if (!set) {
        set = new Set();
        registeredListeners.set(event, set);
      }
      if (!set.has(listener)) {
        set.add(listener);
        if (innerSocket) {
          (innerSocket as unknown as { on: (ev: string, cb: GenericHandler) => void }).on(
            event,
            listener
          );
        }
      }
      return wrapper;
    },
    once(event: string, listener: GenericHandler) {
      const onceWrapper: GenericHandler = (...args: unknown[]) => {
        wrapper.off(event, onceWrapper);
        listener(...args);
      };
      return wrapper.on(event, onceWrapper);
    },
    off(event: string, listener?: GenericHandler) {
      if (!listener) {
        registeredListeners.delete(event);
        if (innerSocket) {
          (innerSocket as unknown as { off: (ev: string) => void }).off(event);
        }
        return wrapper;
      }
      registeredListeners.get(event)?.delete(listener);
      if (innerSocket) {
        (innerSocket as unknown as { off: (ev: string, cb: GenericHandler) => void }).off(
          event,
          listener
        );
      }
      return wrapper;
    },
    removeListener(event: string, listener?: GenericHandler) {
      return wrapper.off(event, listener);
    },
    removeAllListeners(event?: string) {
      if (event) {
        return wrapper.off(event);
      }
      for (const ev of Array.from(registeredListeners.keys())) {
        wrapper.off(ev);
      }
      return wrapper;
    },
    connect() {
      wantsConnected = true;
      if (innerSocket) {
        innerSocket.connect();
      }
      return wrapper;
    },
    disconnect() {
      disposed = true;
      wantsConnected = false;
      probeAbortController.abort();
      if (innerSocket) {
        detachAllListenersFrom(innerSocket);
        innerSocket.disconnect();
      }
      return wrapper;
    },
    close() {
      return wrapper.disconnect();
    },
    emit(event: string, ...args: unknown[]) {
      if (innerSocket) {
        (innerSocket as unknown as { emit: (ev: string, ...a: unknown[]) => void }).emit(
          event,
          ...args
        );
        return wrapper;
      }
      void readyPromise.then(() => {
        if (disposed || !innerSocket) return;
        (innerSocket as unknown as { emit: (ev: string, ...a: unknown[]) => void }).emit(
          event,
          ...args
        );
      });
      return wrapper;
    },
  };

  return wrapper as unknown as AdaptiveClientSocket;
}
