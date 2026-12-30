/**
 * How much there is to see of a turn. It can also only have asked something.
 *
 * @param isCut The turn has more steps than the page knows of.
 */
export function stepsLabel(steps: number, isCut = false): string {
  if (isCut) return `${steps}+ steps`;
  if (steps === 0) return "Requests";
  return steps === 1 ? "1 step" : `${steps} steps`;
}
