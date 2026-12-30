/**
 * The Porta contract: what the server and its clients say to each other.
 *
 * Adapters translate provider events into these types, so nothing outside an
 * adapter needs a provider's own event names.
 *
 * This folder holds types only. The web app imports it with `import type`,
 * which keeps one definition for both sides without shipping server code.
 */

/**
 * Raise this when a change would make an older client or environment host
 * misread the data. Adding an optional field does not need a new version.
 */
export type ContractVersion = 1;

export type * from "./items.js";
export type * from "./approvals.js";
export type * from "./agents.js";
export type * from "./runs.js";
export type * from "./threads.js";
export type * from "./work.js";
export type * from "./api.js";
export type * from "./push.js";
