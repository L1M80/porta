/**
 * Conversations that are only on disk. After a restart, a Language Server lists
 * what somebody has opened since then, and leaves out all others.
 */

import type { LSInstance } from "../../discovery.js";
import {
  conversationDirsForAppDataDirs,
  scanDiskConversations,
} from "../../metadata.js";
import { rpc } from "../../routing.js";

/** Loading takes a while, and hardly anybody goes back further than this. */
export const MAX_CONVERSATIONS = 100;

/** Looks into the folders of these apps, or of all when none is known. */
export function findOnDisk(
  appDataDirs: (string | undefined)[],
): Promise<{ id: string; mtime: string }[]> {
  const folders = conversationDirsForAppDataDirs(appDataDirs);
  return scanDiskConversations(folders.length > 0 ? folders : undefined);
}

/** Conversations that Porta is loading now, by ID. */
const loading = new Set<string>();
export const isLoading = (id: string): boolean => loading.has(id);

/** When Porta last tried to load a conversation, by its ID. */
const triedAt = new Map<string, number>();
/**
 * How long that counts. A conversation can fall out of memory again, or the
 * Language Server was not ready for it.
 */
const TRIED_MS = 60_000;
const AT_ONCE = 10;

/**
 * Makes the Language Servers load conversations, so that they list them with a
 * title and a project. Returns how many are new in their memory. Never rejects.
 *
 * HACK: There is no request for this. Asking for steps makes a Language Server
 * load the conversation, and a huge offset keeps the answer empty. If that ever
 * changes, this may stop to work without a sign, except for the log line below.
 */
export async function loadFromDisk(
  ids: string[],
  instances: LSInstance[],
): Promise<number> {
  const now = Date.now();
  const pending = ids.filter((id) => now - (triedAt.get(id) ?? 0) > TRIED_MS);
  if (pending.length === 0 || instances.length === 0) return 0;
  for (const id of pending) {
    triedAt.set(id, now);
    loading.add(id);
  }
  console.log(
    `[warm-up] loading ${pending.length} disk-only conversation(s) across ${instances.length} LS(es)`,
  );

  let loaded = 0;
  for (let i = 0; i < pending.length; i += AT_ONCE) {
    const batch = pending.slice(i, i + AT_ONCE);
    const results = await Promise.all(batch.map((id) => load(id, instances)));
    for (const id of batch) loading.delete(id);
    loaded += results.filter(Boolean).length;
  }
  const failed = pending.length - loaded;
  console.log(
    failed > 0
      ? `[warm-up] done: ${loaded} loaded, ${failed} failed (no LS could load them)`
      : `[warm-up] done: ${loaded} loaded`,
  );
  return loaded;
}

async function load(id: string, instances: LSInstance[]): Promise<boolean> {
  for (const instance of instances) {
    try {
      const body = { cascadeId: id, stepOffset: 999_999 };
      await rpc.call("GetCascadeTrajectorySteps", body, instance);
      return true;
    } catch {
      // It belongs to another app or project. The next one may have it.
    }
  }
  return false;
}
