import type { CSSProperties } from "react";

/** A list with this much room does not need more. */
const ENOUGH = { height: 240, width: 360 };
/** Between a list and what cuts it off. */
const MARGIN = 8;

/**
 * Where the list of a button stands: below it, from its left edge on. Without
 * enough room there, it stands on the side with more.
 */
export function findPlace(button: Element): CSSProperties {
  const { top, right, bottom, left } = button.getBoundingClientRect();
  const frame = visibleFrame(button);
  const [above, below] = [top - frame.top, frame.bottom - bottom];
  const [before, after] = [right - frame.left, frame.right - left];
  const isBelow = below >= Math.min(above, ENOUGH.height);
  const isAfter = after >= Math.min(before, ENOUGH.width);
  return {
    [isBelow ? "top" : "bottom"]: "100%",
    [isAfter ? "left" : "right"]: 0,
    maxHeight: (isBelow ? below : above) - MARGIN,
    maxWidth: (isAfter ? after : before) - MARGIN,
  };
}

/** What one can see around an element. Some of its parents cut the rest off. */
function visibleFrame(element: Element) {
  const { visualViewport: screen, innerWidth, innerHeight } = window;
  let top = screen?.offsetTop ?? 0;
  let left = 0;
  let bottom = top + (screen?.height ?? innerHeight);
  let right = innerWidth;
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (getComputedStyle(at).overflow === "visible") continue;
    const box = at.getBoundingClientRect();
    top = Math.max(top, box.top);
    left = Math.max(left, box.left);
    bottom = Math.min(bottom, box.bottom);
    right = Math.min(right, box.right);
  }
  return { top, right, bottom, left };
}
