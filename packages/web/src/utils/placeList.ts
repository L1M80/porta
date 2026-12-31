/** What a list keeps free: a gap to its button, and as much to the edge. */
const MARGIN = 8;

/** Keep an open list within reach while the phone keyboard moves. */
export function watchList(list: HTMLElement, anchor: Element) {
  const place = () => placeList(list, anchor);
  const viewport = window.visualViewport;
  place();
  viewport?.addEventListener("resize", place);
  viewport?.addEventListener("scroll", place);
  return () => {
    viewport?.removeEventListener("resize", place);
    viewport?.removeEventListener("scroll", place);
  };
}

/**
 * Puts the list of a button below it, or above it if it does not fit there. It
 * begins at the left edge of the button, or ends at the right one. Without
 * enough room anywhere, it stands on the side with more.
 */
export function placeList(list: HTMLElement, button: Element): void {
  list.removeAttribute("style");
  const { width, height } = list.getBoundingClientRect();
  const { top, right, bottom, left } = button.getBoundingClientRect();
  const frame = visibleFrame(button);
  const above = top - frame.top - MARGIN;
  const below = frame.bottom - bottom - MARGIN;
  const before = right - frame.left - MARGIN;
  const after = frame.right - left - MARGIN;
  const isBelow = below >= Math.min(height, above);
  const isAfter = after >= Math.min(width, before);
  // Above and from the left edge on is what the style sheet says.
  if (isBelow) {
    Object.assign(list.style, {
      top: "100%",
      bottom: "auto",
      marginTop: "4px",
      marginBottom: "0",
    });
  }
  if (!isAfter) Object.assign(list.style, { left: "auto", right: "0" });
  list.style.maxHeight = `${isBelow ? below : above}px`;
  list.style.maxWidth = `${isAfter ? after : before}px`;
}

/** What one can see around an element. Some of its parents cut the rest off. */
function visibleFrame(element: Element) {
  const { visualViewport: screen, innerWidth, innerHeight } = window;
  // The keyboard of a phone moves the page up. Safari then measures from the top
  // of the screen, and other browsers from where the page began. `offsetTop` is
  // the same in both, so the page itself has to tell where the screen begins.
  const page = document.documentElement.getBoundingClientRect();
  let top = screen ? page.top + screen.pageTop : 0;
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
