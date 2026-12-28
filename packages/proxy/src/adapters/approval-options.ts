/** The buttons under a request. They are the same for every agent. */

import type { ApprovalKind, ApprovalOption } from "../contract/index.js";

/** The IDs of the buttons. */
export const DENY = "deny";
export const ALLOW = "allow";
export const ALLOW_LONGER = "allow-longer";

/**
 * @param longer What the request can also be allowed for, such as "Session".
 */
export function allowOptions(
  kind: ApprovalKind,
  longer?: string,
): ApprovalOption[] {
  const [no, yes] =
    kind === "command" ? ["Reject", "Approve"] : ["Deny", "Allow"];
  const deny: ApprovalOption = { id: DENY, intent: "deny", label: no };
  const allow = { id: ALLOW, intent: "allow" } as const;
  if (!longer) return [deny, { ...allow, label: yes }];
  return [
    deny,
    { ...allow, label: `${yes} Once` },
    { id: ALLOW_LONGER, intent: "allow", label: `${yes} This ${longer}` },
  ];
}

/** Under questions. The answers to them have buttons of their own. */
export const SKIP: ApprovalOption = {
  id: "skip",
  intent: "deny",
  label: "Skip",
};
