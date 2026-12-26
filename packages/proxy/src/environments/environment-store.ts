import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AddEnvironmentResponse } from "../contract/index.js";
import { offeredAgents, type OfferedAgent } from "./link-protocol.js";
import { list, matching, object, parseJson, text } from "../parse.js";

interface StoredEnvironment {
  id: string;
  name: string;
  /** SHA-256 in hex. The token itself is never stored. */
  tokenHash: string;
  /** What the machine offered last, to show it while it is offline. */
  agents: OfferedAgent[];
}

export type KnownEnvironment = Omit<StoredEnvironment, "tokenHash">;

const parseFile = object<{ environments: StoredEnvironment[] }>({
  environments: list(
    object<StoredEnvironment>({
      id: matching(/^env_[0-9a-f]{16}$/, "an environment ID"),
      name: text,
      tokenHash: matching(/^[0-9a-f]{64}$/, "a SHA-256 hash"),
      agents: offeredAgents,
    }),
  ),
});

const sha256 = (value: string) => createHash("sha256").update(value).digest();

const withoutHash = ({
  tokenHash: _tokenHash,
  ...known
}: StoredEnvironment): KnownEnvironment => known;

/**
 * The machines that may connect. Emits "removed" with the ID of a machine whose
 * token was revoked.
 *
 * The file has the last word. A second Porta server can use the same folder
 * while it waits to take over from this one, and a machine that was removed in
 * one of them must not get in through the other.
 */
export class EnvironmentStore extends EventEmitter<{ removed: [id: string] }> {
  private readonly file: string;
  /** The file as it was when it could last be read. */
  private environments: StoredEnvironment[] = [];
  private unreadable: string | undefined;

  constructor(dataDir: string) {
    super();
    this.file = join(dataDir, "environments.json");
    this.refresh();
  }

  /**
   * Why the file cannot be read, if so. Until it can, nobody gets in, nothing
   * overwrites it, and every use of the list tries again.
   */
  get problem(): string | undefined {
    return this.unreadable;
  }

  list(): KnownEnvironment[] {
    this.refresh();
    return this.environments.map(withoutHash);
  }

  get(id: string): KnownEnvironment | undefined {
    if (this.unreadable) this.refresh();
    const environment = this.environments.find((known) => known.id === id);
    return environment && withoutHash(environment);
  }

  add(name: string): AddEnvironmentResponse {
    const id = `env_${randomBytes(8).toString("hex")}`;
    const token = randomBytes(32).toString("base64url");
    const tokenHash = sha256(token).toString("hex");
    this.change((known) => [...known, { id, name, tokenHash, agents: [] }]);
    return {
      environment: { id, name, kind: "remote", connected: false, agents: [] },
      token,
    };
  }

  /** Returns false when there is no such environment. */
  remove(id: string): boolean {
    this.assertReadable();
    if (!this.get(id)) return false;
    this.change((known) =>
      known.filter((environment) => environment.id !== id),
    );
    return true;
  }

  /** The environment that owns the token. Undefined while there is a problem. */
  authenticate(token: string): KnownEnvironment | undefined {
    this.refresh();
    if (this.unreadable) return undefined;
    const hash = sha256(token);
    const owner = this.environments.find((environment) =>
      timingSafeEqual(Buffer.from(environment.tokenHash, "hex"), hash),
    );
    return owner && withoutHash(owner);
  }

  saveAgents(id: string, agents: OfferedAgent[]): void {
    try {
      this.change((known) =>
        known.map((environment) =>
          environment.id === id ? { ...environment, agents } : environment,
        ),
      );
    } catch (err) {
      // Only for display. A full disk must not cut off a working machine.
      console.warn(
        `[environments] Could not save ${this.file}: ${(err as Error).message}`,
      );
    }
  }

  private load(): StoredEnvironment[] {
    let content: string;
    try {
      content = readFileSync(this.file, "utf8");
    } catch (err) {
      const { code, message } = err as NodeJS.ErrnoException;
      if (code === "ENOENT") return [];
      throw new Error(`Porta cannot read ${this.file}: ${message}.`);
    }
    try {
      return parseFile(parseJson(content, "file"), "file").environments;
    } catch (err) {
      throw new Error(
        `Porta cannot read ${this.file}: ${(err as Error).message}. Repair the file, or delete it and add your machines again.`,
      );
    }
  }

  private refresh(): void {
    let environments: StoredEnvironment[];
    try {
      environments = this.load();
    } catch (err) {
      const { message } = err as Error;
      if (message !== this.unreadable)
        console.error(`[environments] ${message}`);
      this.unreadable = message;
      return; // The machines that are connected stay.
    }
    this.unreadable = undefined;
    this.adopt(environments);
  }

  /** Throws the reason when the file cannot be read. */
  private assertReadable(): void {
    this.refresh();
    if (this.unreadable) throw new Error(this.unreadable);
  }

  private change(
    update: (known: StoredEnvironment[]) => StoredEnvironment[],
  ): void {
    this.assertReadable();
    const environments = update(this.environments);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const draft = `${this.file}.tmp`;
    writeFileSync(draft, `${JSON.stringify({ environments }, null, 2)}\n`, {
      mode: 0o600,
      flush: true,
    });
    renameSync(draft, this.file);
    this.adopt(environments);
  }

  private adopt(environments: StoredEnvironment[]): void {
    const before = this.environments;
    this.environments = environments;
    for (const { id } of before) {
      if (!this.get(id)) this.emit("removed", id);
    }
  }
}
