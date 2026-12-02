// The HTTPS listener, held from the turn it starts serving (#313). The listener is serving the moment it listens, so it is adopted in the
// same turn `startTls` resolves: a valid client certificate is trusted from the first connection. (Until #683 this also held the first-run
// decision about reporters on HTTP, which the HTTP gate waited for; there is no such decision now.)
import type { TlsListener } from './tlsServer.js';

export class TlsBoot {
  private current: TlsListener | null = null;

  /** The running listener, or null while it is off, failed to start, or has not started. */
  get listener(): TlsListener | null {
    return this.current;
  }

  /** Takes the listener, or null when TLS is off or could not start. */
  adopt(listener: TlsListener | null): void {
    this.current = listener;
  }
}
