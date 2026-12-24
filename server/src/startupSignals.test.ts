// A signal that arrives while the server is still starting (the CA is being made, #683) is held, not allowed to kill the process in the middle of
// writing the TLS folder: the start-up finishes that step and then stops cleanly.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { holdSignalsDuringStart } from './startupSignals.js';

const proc = () => new EventEmitter() as unknown as NodeJS.Process & EventEmitter;
const logger = () => {
  const lines: Array<{ event: string; signal?: string }> = [];
  return { lines, log: (event: string, signal: string) => lines.push({ event, signal }) };
};

describe('holdSignalsDuringStart', () => {
  it('records the first SIGTERM or SIGINT, says so once, and stays quiet about later ones', () => {
    const p = proc();
    const l = logger();
    const hold = holdSignalsDuringStart(p, l.log);
    expect(hold.received()).toBeNull();
    p.emit('SIGTERM');
    p.emit('SIGINT');
    expect(hold.received()).toBe('SIGTERM');
    expect(l.lines).toEqual([{ event: 'server.stop_during_start', signal: 'SIGTERM' }]);
    hold.release();
  });

  it('has a handler for both signals while it holds them, so the default (kill at once) does not apply, and none after release', () => {
    const p = proc();
    const hold = holdSignalsDuringStart(p, () => undefined);
    expect(p.listenerCount('SIGTERM')).toBe(1);
    expect(p.listenerCount('SIGINT')).toBe(1);
    hold.release();
    expect(p.listenerCount('SIGTERM')).toBe(0);
    expect(p.listenerCount('SIGINT')).toBe(0);
    // A signal after release is the normal shutdown's to take; it is not recorded.
    p.emit('SIGTERM');
    expect(hold.received()).toBeNull();
  });
});
