/** /api/projects: choose an existing directory on the server, not the phone. */

import { opendir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Hono } from "hono";
import { requireFolder } from "../adapters/folder.js";
import { AdapterError } from "../adapters/types.js";
import type { FolderListing, ProjectFolderRequest } from "../contract/index.js";
import { invalid } from "../hub/errors.js";
import { saved, type ThreadHub } from "../hub/thread-hub.js";
import { limitedText, object } from "../parse.js";
import type { ProjectStore } from "../projects.js";
import { handleHubError, limitBody, readBody } from "./guard.js";

const request = object<ProjectFolderRequest>({ path: limitedText(4096) });

async function folder({ path }: ProjectFolderRequest): Promise<string> {
  if (process.platform === "win32" && /^[\\/]{2}/.test(path))
    throw invalid("Choose a local folder on this machine.");
  try {
    const full = await requireFolder(path);
    if (full.length > 4096) throw invalid("The path is too long.");
    return full;
  } catch (err) {
    if (err instanceof AdapterError) throw invalid(err.message);
    throw err;
  }
}

/** Do not descend into folders or follow links to find out what they are. */
async function browse(path: string): Promise<FolderListing> {
  const parent = dirname(path);
  const folders: FolderListing["folders"] = [];
  let truncated = false;
  try {
    for await (const entry of await opendir(path)) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (folders.length === 500) {
        truncated = true;
        break;
      }
      folders.push({ name: entry.name, path: join(path, entry.name) });
    }
  } catch {
    throw invalid("Porta cannot list this folder. Enter a path instead.");
  }
  folders.sort((a, b) => a.name.localeCompare(b.name));
  return {
    path,
    parent: parent === path ? undefined : parent,
    folders,
    truncated,
  };
}

export function projectRoutes(hub: ThreadHub, store: ProjectStore): Hono {
  const app = new Hono();
  app.use("*", limitBody);
  app.onError(handleHubError);

  app.post("/browse", async (c) => {
    hub.assertAvailable();
    return c.json(await browse(await folder(await readBody(c, request))));
  });

  app.post("/", async (c) => {
    const path = await folder(await readBody(c, request));
    hub.claimFolder();
    return c.json(saved(() => store.add(path)));
  });

  app.delete("/:id", (c) => {
    hub.claimFolder();
    saved(() => store.remove(c.req.param("id")));
    return c.json({ ok: true });
  });
  return app;
}
