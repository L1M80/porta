import type { RunError } from "../contract/index.js";

// Some clients provide only a provider diagnostic. Match a usage cap, not
// a brief 429, overload, account error, or the contents of an agent's answer.
const USAGE_CAP = [
  /^you(?:['’]ve| have) (?:hit|reached) (?:your |the )?(?:claude |codex )?(?:usage|session|weekly|monthly) limit\b/i,
  /^you['’]ve hit your (?:claude )?limit\s*[·—-]\s*resets\b/i,
  /^you(?:['’]ve| have) exhausted your (?:quota|capacity) (?:on|for) (?:this |the )?model\b/i,
  /^(?:model |daily |weekly |usage )?(?:quota(?: limit)?|usage limit) (?:exhausted|exceeded|reached)\b/i,
];

/** Only for the provider's definitive, failed end-of-turn result. A structured
 * error takes precedence over prose. Reset times are Unix seconds or ISO. */
export function providerFailure(
  message: string,
  exhausted?: boolean,
  resetsAt?: number,
): RunError {
  const diagnostic = message.trim().replace(/^API Error:\s*(?:429\s*)?/i, "");
  const shortThrottle =
    /\b(?:per (?:second|minute)|requests?\/(?:sec|min)|rpm|tpm)\b/i;
  if (!(
    exhausted ??
    (!shortThrottle.test(diagnostic) &&
      USAGE_CAP.some((pattern) => pattern.test(diagnostic)))
  ))
    return { code: "agent_error", message };
  const iso =
    /\bresets?(?: at| on|:)?\s+(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))/i.exec(
      message,
    )?.[1];
  const reset = resetsAt ? resetsAt * 1000 : Date.parse(iso ?? "");
  return {
    code: "quota_exhausted",
    message,
    ...(reset > 0 && reset <= 8.64e15
      ? { resetAt: new Date(reset).toISOString() }
      : {}),
  };
}
