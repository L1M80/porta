/**
 * Agents on this machine and on others, behind one directory.
 *
 * The server builds a store, a link server and a directory, and passes "upgrade"
 * events to `LinkServer.handleUpgrade`. Another machine builds only an
 * `EnvironmentHost`.
 */

export { EnvironmentDirectory } from "./directory.js";
export { EnvironmentHost } from "./environment-host.js";
export { EnvironmentStore } from "./environment-store.js";
export { LinkServer } from "./link-server.js";
