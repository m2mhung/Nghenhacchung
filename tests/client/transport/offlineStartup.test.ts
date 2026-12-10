import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdaptiveSocket } from '../../../src/client/transport/createAdaptiveSocket.js';

const mocks = vi.hoisted(() => {
  const socket = { on: vi.fn(), off: vi.fn(), emit: vi.fn(), disconnect: vi.fn() };
  return { socket, io: vi.fn(() => socket), p2p: vi.fn(() => socket) };
});
vi.mock('socket.io-client', () => ({ io: mocks.io }));
vi.mock('../../../src/client/transport/p2pSocketAdapter.js', () => ({
  createP2PSocketAdapter: mocks.p2p,
  createLocalBroadcastDriver: vi.fn(),
  createPeerJsDriver: vi.fn(),
}));

afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('offline transport startup', () => {
  it('waits for network before probing and starting the normal transport', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const fetchFn = vi.fn(async () => Response.json({ ok: true }));
    const socket = createAdaptiveSocket({ mode: 'auto', search: '', fetchFn });
    socket.emit('meeting:generate', {});
    expect(fetchFn).not.toHaveBeenCalled();
    expect(mocks.io).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(await socket.waitUntilTransportResolved()).toBe('socketio');
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(mocks.io).toHaveBeenCalledOnce();
    expect(mocks.socket.emit).toHaveBeenCalledWith('meeting:generate', {});
    socket.disconnect();
  });

  it.each(['socketio', 'p2p'] as const)('cleans up deferred %s startup on disconnect', async (mode) => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const removeListener = vi.spyOn(window, 'removeEventListener');
    const socket = createAdaptiveSocket({ mode });
    socket.disconnect();
    expect(removeListener).toHaveBeenCalledWith('online', expect.any(Function));
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await socket.waitUntilTransportResolved();
    expect(mocks.io).not.toHaveBeenCalled();
    expect(mocks.p2p).not.toHaveBeenCalled();
  });

  it('starts the local P2P adapter immediately offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const socket = createAdaptiveSocket({ mode: 'p2p-local' });
    expect(socket.getResolvedTransport()).toBe('p2p-local');
    expect(mocks.p2p).toHaveBeenCalledOnce();
    socket.disconnect();
  });
});
