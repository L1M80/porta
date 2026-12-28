import type { CodexConnection, ConnectionEvents } from "./connection.js";

/** One process for every lookup. It ends when nobody has asked for a while. */
export class LookupProcess {
  private connection: Promise<CodexConnection> | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private asking = 0;
  private isOutdated = false;

  constructor(
    private readonly start: (
      events: ConnectionEvents,
    ) => Promise<CodexConnection>,
    private readonly idleMs: number,
  ) {}

  async ask<T>(question: (codex: CodexConnection) => Promise<T>): Promise<T> {
    this.asking++;
    clearTimeout(this.idleTimer);
    try {
      return await question(await (this.connection ??= this.open()));
    } finally {
      this.asking--;
      if (this.asking === 0 && this.connection) {
        if (this.isOutdated) void this.close();
        else this.idleTimer = setTimeout(() => void this.close(), this.idleMs);
      }
    }
  }

  /** Ends the process once every question has its answer, also the current one. */
  endSoon(): void {
    this.isOutdated = true;
  }

  async close(): Promise<void> {
    clearTimeout(this.idleTimer);
    const closing = this.connection;
    // Whoever asks from now on needs a new process.
    this.connection = undefined;
    const connection = await closing?.catch(() => undefined);
    await connection?.close();
  }

  private open(): Promise<CodexConnection> {
    this.isOutdated = false;
    const forget = () => {
      if (this.connection === opening) this.connection = undefined;
    };
    const opening = this.start({ onClose: forget });
    opening.catch(forget);
    return opening;
  }
}
