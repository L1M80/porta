import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { SubscribeRequest } from "../contract/index.js";
import { readDataFile, writeDataFile } from "../data-file.js";
import { list, matching, object } from "../parse.js";
import { subscription } from "./subscription.js";
import { newPrivateKey } from "./vapid.js";

export type Subscription = Omit<SubscribeRequest, "isNew">;

interface PushFile {
  /** Browsers subscribe for the key that belongs to it, and for no other. */
  privateKey: string;
  subscriptions: Subscription[];
}

const parseFile = object<PushFile>({
  privateKey: matching(/^[\w-]{43}$/, "a private key"),
  subscriptions: list(subscription),
});

/**
 * What Porta needs to reach a browser while no page is open. It reads the file
 * each time, because a second Porta server can use the same folder while it
 * waits to take over from this one.
 */
export class PushStore {
  private readonly file: string;

  constructor(dataFolder: string) {
    this.file = join(dataFolder, "push.json");
  }

  /** Made when somebody asks for it for the first time. */
  privateKey(): string {
    return this.loadOrMake().privateKey;
  }

  list(): Subscription[] {
    return this.load()?.subscriptions ?? [];
  }

  add(added: Subscription): void {
    const { privateKey, subscriptions } = this.loadOrMake();
    if (subscriptions.some((known) => isDeepStrictEqual(known, added))) return;
    const others = subscriptions.filter(
      ({ endpoint }) => endpoint !== added.endpoint,
    );
    this.save({ privateKey, subscriptions: [...others, added] });
  }

  remove(endpoint: string): void {
    const stored = this.load();
    const kept = stored?.subscriptions.filter(
      (known) => known.endpoint !== endpoint,
    );
    if (stored && kept!.length < stored.subscriptions.length)
      this.save({ ...stored, subscriptions: kept! });
  }

  private load(): PushFile | undefined {
    return readDataFile(
      this.file,
      parseFile,
      "close Porta on every device and open it again",
    );
  }

  private loadOrMake(): PushFile {
    return (
      this.load() ??
      this.save({ privateKey: newPrivateKey(), subscriptions: [] })
    );
  }

  private save(content: PushFile): PushFile {
    writeDataFile(this.file, content);
    return content;
  }
}
