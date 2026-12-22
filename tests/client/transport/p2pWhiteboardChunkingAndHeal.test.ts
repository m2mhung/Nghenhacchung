import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createPeerJsDriver, createWireQueue } from '../../../src/client/transport/p2pSocketAdapter.js';

it('delivers every 350-point stroke and sharing through strict 16 KiB PeerJS JSON channels', async () => {
  const peers = new Map<string, Peer>();
  let largest = 0;
  let rejected = 0;
  class Link extends EventEmitter {
    open = true;
    dataChannel = { bufferedAmount: 0 };
    other!: Link;
    constructor(public peer: string) { super(); }
    send(frame: unknown) {
      const json = JSON.stringify(frame);
      const bytes = Buffer.byteLength(json);
      largest = Math.max(largest, bytes);
      if (bytes > 16384) {
        rejected++;
        throw new Error('SCTP message too large');
      }
      this.other.emit('data', JSON.parse(json));
    }
    close() { this.emit('close'); }
  }
  class Peer extends EventEmitter {
    constructor(public id: string) {
      super();
      peers.set(id, this);
      queueMicrotask(() => this.emit('open', id));
    }
    connect(target: string) {
      const out = new Link(target);
      out.other = new Link(this.id);
      out.other.other = out;
      peers.get(target)!.emit('connection', out.other);
      return out;
    }
    destroy() { peers.delete(this.id); }
  }
  const driver = createPeerJsDriver({ peerCtor: Peer });
  const a = await driver.acquirePeer('a');
  const b = await driver.acquirePeer('b');
  const received: unknown[] = [];
  b.onIncomingConnection(link => link.onData(data => received.push(data)));
  const link = a.connect('b');
  const elements = Array.from({ length: 15 }, (_, id) => ({
    id: String(id), kind: 'stroke', authorName: 'Hưng 🎨',
    points: Array.from({ length: 350 }, (_, i) => ({ x: i, y: i + id, p: 0.625 })),
  }));
  const payload = { pages: [{ id: 'page-1', elements }], isShared: true };
  expect(JSON.stringify(payload).length).toBeGreaterThan(120 * 1024);
  for (let i = 1; i <= 15; i++) {
    link.send({ event: 'whiteboard:updated', payload: { elements: elements.slice(0, i) } });
  }
  link.send({ event: 'whiteboard:updated', payload });
  link.send({ text: '🎨"'.repeat(14000) });
  expect(received).toHaveLength(17);
  expect(received[15]).toEqual({ event: 'whiteboard:updated', payload });
  expect(received[16]).toEqual({ text: '🎨"'.repeat(14000) });
  expect(rejected).toBe(0);
  expect(largest).toBeLessThanOrEqual(16384);
  link.close();
  a.destroy();
  b.destroy();
});

it('retains the FIFO head on buffer pressure and transient errors, reassembles reordered duplicates', () => {
  vi.useFakeTimers();
  try {
    const dc = { bufferedAmount: 600000 } as RTCDataChannel;
    const frames: unknown[] = [];
    const messages: unknown[] = [];
    let fail = true;
    const wire = createWireQueue(() => dc, () => true, frame => {
      if (fail) { fail = false; throw new Error('busy'); }
      frames.push(frame);
    }, data => messages.push(data), 100);
    const large = { data: 'A'.repeat(300) };
    wire.send(large);
    wire.send({ ping: 1 });
    expect(frames).toHaveLength(0);
    Object.assign(dc, { bufferedAmount: 0 });
    vi.advanceTimersByTime(32);
    expect(frames.pop()).toEqual({ ping: 1 });
    wire.receive(frames[1]);
    frames.reverse().forEach(wire.receive);
    expect(messages).toEqual([large]);
    wire.close();
  } finally { vi.useRealTimers(); }
});
