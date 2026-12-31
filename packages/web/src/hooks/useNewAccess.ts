import { useState } from "react";
import type { AccessLevel, AgentInfo } from "../contract";
import { accessFor } from "../utils/agents";
import { isMobile } from "./useViewport";

/** A new draft or invitation can start with Auto. Never opt an existing
 * draft into Auto when the window changes size or the page reopens. */
export function useNewAccess(
  agent: AgentInfo | undefined,
  chosen?: AccessLevel,
  hasDraft = false,
) {
  const [preferAuto] = useState(() => !hasDraft && isMobile());
  return accessFor(agent, chosen ?? (preferAuto ? "auto" : undefined));
}
