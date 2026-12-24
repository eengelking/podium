// While the server starts, TLS is made before anything listens (#683), and creating the CA writes a folder. A SIGTERM or SIGINT in that window
// would kill the process with the default action, in the middle of the write and without closing the databases. This holds the signal until
// the start-up reaches a point where it can stop cleanly.
const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

export interface StartupHold {
  /** The first signal that arrived since the hold began, or null. */
  received(): string | null;
  /** Gives the signals back: from here they are the normal shutdown's. */
  release(): void;
}

export function holdSignalsDuringStart(proc: Pick<NodeJS.Process, 'on' | 'off'>, log: (event: string, signal: string) => void): StartupHold {
  let first: string | null = null;
  const handlers = SIGNALS.map((signal) => {
    const handler = (): void => {
      if (first !== null) return;
      first = signal;
      log('server.stop_during_start', signal);
    };
    proc.on(signal, handler);
    return [signal, handler] as const;
  });
  return {
    received: () => first,
    release: () => {
      for (const [signal, handler] of handlers) proc.off(signal, handler);
    },
  };
}
