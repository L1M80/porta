import { useSyncExternalStore } from "react";

/** The phone layout in responsive.css, independent of the input device. */
export const isMobile = () => window.innerWidth <= 480;

const onResize = (notify: () => void) => {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
};

/** Re-render only when crossing a layout breakpoint. */
export function useViewport(matches: () => boolean) {
  return useSyncExternalStore(onResize, matches);
}
