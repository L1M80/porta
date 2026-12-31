/**
 * The panel with the work of the agents. On a wide screen it stands beside the
 * conversation, and stays open or shut until the human changes that. Elsewhere
 * it covers the conversation, so it never opens by itself.
 */

import { useCallback, useState, type RefObject } from "react";
import type { ChatAreaHandle } from "../components/ChatArea";
import { useViewport } from "./useViewport";

/** The tab with the steps of a turn. */
export const ACTIVITY = "activity";

const STORAGE_KEY = "porta:work";
const TAB_KEY = "porta:work-tab";
/** From this width on, a chat has enough room between the list and the panel. */
const WIDE = 1100;

const hasRoom = () => window.innerWidth >= WIDE;

function saved(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value?: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Without storage, the choice lasts for this page only.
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
  /** A choice in the tab bar applies to other threads as well. */
  selectTab: (tab: string) => void;
  /** Following a link to a turn, task or artifact is local to this page. */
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
 * @param hasTab Fall back to Activity without overwriting the preference
 *   while a thread is loading or lacks the selected tab.
 */
export function useWorkPanel(
  area: RefObject<ChatAreaHandle | null>,
  findTurn: () => string | undefined,
  hasTab?: (id: string) => boolean,
): WorkPanel {
  const isWide = useViewport(hasRoom);
  const [isDocked, setDocked] = useState(() => saved(STORAGE_KEY) === "open");
  const [isAbove, setAbove] = useState(false);
  const isOpen = isAbove || (isWide && isDocked);
  const [tab, setTab] = useState(() => saved(TAB_KEY) ?? ACTIVITY);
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
    remember(STORAGE_KEY, "open");
  }, [area, isOpen, isWide]);
  const close = useCallback(() => {
    // Whoever opens it again wants to see what goes on by then.
    setTurn(undefined);
    setAbove(false);
    if (!isWide) return;
    area.current?.hold();
    setDocked(false);
    remember(STORAGE_KEY);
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
    tab: hasTab && !hasTab(tab) ? ACTIVITY : tab,
    selectTab: (id) => {
      remember(TAB_KEY, id);
      showTab(id);
    },
    showTab,
    turn: isOpen ? turn : undefined,
    showTurn,
  };
}
