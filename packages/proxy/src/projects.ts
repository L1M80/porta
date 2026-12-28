/** The folders the human added, not a catalog of all the projects in use. */

import { randomUUID } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import type { FolderProject, ThreadsResponse } from "./contract/index.js";
import { readDataFile, writeDataFile } from "./data-file.js";
import { isSamePath, uriFromPath } from "./file-paths.js";
import { list, matching, object, reject, text } from "./parse.js";

type Saved = Pick<FolderProject, "id" | "path">;
const savedProjects = list(
  object<Saved>({
    id: matching(/^[a-f0-9-]{36}$/, "a project ID"),
    path: (value, key) => {
      const path = text(value, key);
      return isAbsolute(path) ? path : reject(key, "an absolute path");
    },
  }),
);

const project = ({ id, path }: Saved): FolderProject => ({
  id,
  path,
  name: basename(path) || path,
  uri: uriFromPath(path),
});

export class ProjectStore {
  private readonly file: string;

  constructor(dataFolder: string) {
    this.file = join(dataFolder, "projects.json");
  }

  private read(): Saved[] {
    return (
      readDataFile(this.file, savedProjects, "add your folders again") ?? []
    );
  }

  /** A damaged list must not keep the human from their threads. */
  sidebar(): Pick<ThreadsResponse, "projects" | "projectProblem"> {
    try {
      return { projects: this.read().map(project) };
    } catch (err) {
      return { projectProblem: (err as Error).message };
    }
  }

  /** Called with a validated path, while the server holds the data folder. */
  add(path: string): FolderProject {
    const all = this.read();
    const known = all.find((one) => isSamePath(one.path, path));
    if (known) return project(known);
    const next = { id: randomUUID(), path };
    writeDataFile(this.file, [next, ...all]);
    return project(next);
  }

  remove(id: string): void {
    const all = this.read();
    const rest = all.filter((one) => one.id !== id);
    if (rest.length !== all.length) writeDataFile(this.file, rest);
  }
}
