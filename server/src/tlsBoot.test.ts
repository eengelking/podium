import { describe, it, expect } from 'vitest';
import { TlsBoot } from './tlsBoot.js';
import type { TlsListener } from './tlsServer.js';

const listener = { port: 4318 } as TlsListener;

describe('adopting the TLS listener', () => {
  it('holds nothing before TLS has started, and when it did not start', () => {
    const boot = new TlsBoot();
    expect(boot.listener).toBeNull();
    boot.adopt(null);
    expect(boot.listener).toBeNull();
  });

  it('has the listener from the same turn it is adopted, so a certificate is trusted from the first connection', () => {
    const boot = new TlsBoot();
    boot.adopt(listener);
    expect(boot.listener).toBe(listener);
  });
});
