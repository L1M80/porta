/**
 * A phone or a tablet. It stops a page that is not in front, so the page cannot
 * tell what happens in the meantime.
 */
export const isPhone = (): boolean =>
  window.matchMedia("(pointer: coarse)").matches;
