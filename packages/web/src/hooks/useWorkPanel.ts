/**
 * The panel with the work of the agents. On a wide screen it stands beside the
 * conversation, and stays open or shut until the human changes that. Elsewhere
 * it covers the conversation, so it never opens by itself.
 */

import {
  useCallback,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { ChatAreaHandle } from "../components/ChatArea";

/** The tab with the steps of a turn. */
export const ACTIVITY = "activity";

const STORAGE_KEY = "porta:work";
/** From this width on, a chat has enough room between the list and the panel. */
const WIDE = 1100;

const onResize = (notify: () => void) => {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
};
const hasRoom = () => window.innerWidth >= WIDE;

function wasDocked(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "open";
  } catch {
    return false;
  }
}

function remember(isDocked: boolean): void {
  try {
    if (isDocked) localStorage.setItem(STORAGE_KEY, "open");
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Without storage, the next page begins with the panel shut.
  }
}

export interface WorkPanel {
  isOpen: boolean;
  /** It covers the conversation, because there is no room beside it. */
  isModal: boolean;
  toggle: () => void;
  close: () => void;
  /** The ID of the open tab. */
  tab: string;
  showTab: (tab: string) => void;
  /** The turn whose steps are shown. Missing while the panel is shut. */
  turn?: string;
  /** Opens the steps of a turn. */
  showTurn: (turn: string) => void;
}

/**
 * @param area The conversation, which gets another width.
 * @param findTurn Which turn matters most when the panel opens. From then on,
 *   only the human goes to another one.
 */
export function useWorkPanel(
  area: RefObject<ChatAreaHandle | null>,
  findTurn: () => string | undefined,
): WorkPanel {
  const isWide = useSyncExternalStore(onResize, hasRoom);
  const [isDocked, setDocked] = useState(wasDocked);
  const [isAbove, setAbove] = useState(false);
  const isOpen = isAbove || (isWide && isDocked);
  const [tab, setTab] = useState(ACTIVITY);
  const [turn, setTurn] = useState<string>();
  if (isOpen && turn === undefined) {
    const first = findTurn();
    if (first !== undefined) setTurn(first);
  }

  const open = useCallback(() => {
    if (isOpen) return;
    if (!isWide) return setAbove(true);
    area.current?.hold();
    setDocked(true);
    remember(true);
  }, [area, isOpen, isWide]);
  const close = useCallback(() => {
    // Whoever opens it again wants to see what goes on by then.
    setTurn(undefined);
    setAbove(false);
    if (!isWide) return;
    area.current?.hold();
    setDocked(false);
    remember(false);
  }, [area, isWide]);
  const showTab = useCallback(
    (id: string) => {
      setTab(id);
      open();
    },
    [open],
  );
  const showTurn = useCallback(
    (next: string) => {
      setTurn(next);
      showTab(ACTIVITY);
    },
    [showTab],
  );

  return {
    isOpen,
    isModal: !isWide,
    toggle: isOpen ? close : open,
    close,
    tab,
    showTab,
    turn: isOpen ? turn : undefined,
    showTurn,
  };
}
