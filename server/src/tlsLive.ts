// The TLS settings over the async storage (#313). The renewer's status and the issuer's lifetime read them synchronously, so they are
// loaded once and held; a write goes to storage first and the held copy changes when it has resolved. Writes run one at a time. This
// server is the only writer of these rows.
import { SERVING_DEFAULTS, type ServingSettings } from './tlsRenew.js';
import type { ReporterSettings } from './tlsReporterRenew.js';
import { REPORTER_DAYS } from './tlsPeople.js';
import { Serializer } from './fleet/serial.js';
import type { Storage, TlsSettingsApi } from './storage/types.js';

/** What `TlsSettingsStore.set` answers. */
export type TlsSetResult = Awaited<ReturnType<TlsSettingsApi['set']>>;

type Held = { serving: ServingSettings; reporter: ReporterSettings };

export class LiveTlsSettings {
  private serving: ServingSettings = { ...SERVING_DEFAULTS };
  private reporter: ReporterSettings = { lifetimeDays: REPORTER_DAYS };
  private readonly writes = new Serializer();

  constructor(
    private readonly store: TlsSettingsApi,
    private readonly tx: Storage['tx'],
  ) {}

  async load(): Promise<void> {
    this.hold(await this.tx(() => this.read()));
  }

  /** The stored values. The held copy changes only after the transaction around the read has committed, so a rollback leaves it alone. */
  private async read(): Promise<Held> {
    return { serving: await this.store.get(), reporter: await this.store.getReporter() };
  }

  private hold(h: Held): void {
    this.serving = h.serving;
    this.reporter = h.reporter;
  }

  get(): ServingSettings {
    return { ...this.serving };
  }

  getReporter(): ReporterSettings {
    return { ...this.reporter };
  }

  /** Saves the given settings and holds what is stored. Every value is checked first and nothing is saved when one fails. */
  set(patch: Record<string, unknown>): Promise<TlsSetResult> {
    return this.writes.run('write', async () => {
      const { saved, held } = await this.tx(async () => {
        const saved = await this.store.set(patch);
        return { saved, held: saved.ok ? await this.read() : null };
      });
      if (held) this.hold(held);
      return saved;
    });
  }
}
