/** Project folders, as Antigravity names them. */

import type { ProjectRef } from "../../contract/index.js";
import { decodeUri, pathFromUri } from "../../file-paths.js";

export function projectFromUri(uri: string): ProjectRef {
  const path = pathFromUri(uri);
  const parts = (path ?? decodeUri(uri)).split(/[\\/]/).filter(Boolean);
  return { name: parts.at(-1) ?? uri, path };
}
