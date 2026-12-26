/** The only file in the web app that knows where the Porta contract lives. */

import type { ContractVersion } from "../../proxy/src/contract/index.js";

export type * from "../../proxy/src/contract/index.js";

/** The contract version this app understands. */
export const CONTRACT_VERSION: ContractVersion = 1;
