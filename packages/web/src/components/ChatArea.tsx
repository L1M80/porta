import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { hideKeyboard } from "../utils/hideKeyboard";
import { Lightbox } from "./Lightbox";
import { Spinner } from "./ui/Busy";

/** What the rest of the page can ask for. */
export interface ChatAreaHandle {
  /** The width is about to change. What the reader sees stays in its place. */
  hold: () => void;
  /** Does what a reader at the top gets. Returns how many entries came. */
  loadOlder: () => Promise<number>;
}

interface Props {
  ref?: Ref<ChatAreaHandle>;
  /** How many entries are shown. A reader at the end follows new ones. */
  count: number;
  /** A chat begins at its end. What is over can be read from its start. */
  startsAtTop?: boolean;
  /** Older entries exist above the first one. */
  hasMore: boolean;
  /** Puts older entries above the first one. Returns how many. */
  loadOlder: () => Promise<number>;
  children: ReactNode;
}

/** How long to wait after a failure before the chat loads more by itself. */
const RETRY_MS = 2000;

const topOf = (element: Element) => element.getBoundingClientRect().top;

/** The entries on the screen, and how far from the top each one stands. */
function visibleEntries(area: HTMLElement) {
  const start = topOf(area);
  return [...area.querySelectorAll(".message")]
    .map((entry) => ({ entry, top: topOf(entry) - start }))
    .filter(
      ({ entry, top }) =>
        top < area.clientHeight && top + entry.clientHeight > 0,
    );
}

const isAtEnd = ({ scrollHeight, scrollTop, clientHeight }: HTMLElement) =>
  scrollHeight - scrollTop - clientHeight < 100;

/** The scrolling part of a chat, with its images. */
export function ChatArea({
  ref,
  count,
  startsAtTop = false,
  hasMore,
  loadOlder,
  children,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const didInitialScroll = useRef(false);
  const isNearBottom = useRef(true);
  const showScrollBtnRef = useRef(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  /** A new object each time, so that every start and end runs the effects. */
  const [olderLoad, setOlderLoad] = useState({
    isRunning: false,
    hasFailed: false,
  });
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const prevCount = useRef(count);
  const isLoadingOlder = useRef(false);
  /** What the reader sees while something is about to move it. */
  const inSight = useRef<ReturnType<typeof visibleEntries>>([]);
  /** In place of that: the reader is at the end, and stays there. */
  const holdsEnd = useRef(false);

  // The spinner and the older entries push down what the reader sees, unless
  // the browser prevents that. Comparing positions works in both cases.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const held = inSight.current.find(({ entry }) => entry.isConnected);
    if (holdsEnd.current) el.scrollTop = el.scrollHeight;
    else if (held) el.scrollTop += topOf(held.entry) - topOf(el) - held.top;
    holdsEnd.current = false;
    if (!isLoadingOlder.current) inSight.current = [];
  });

  // Auto-scroll: on first render (instant) and when new entries arrive while near bottom
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (!didInitialScroll.current && count > 0) {
      didInitialScroll.current = true;
      if (startsAtTop) isNearBottom.current = isAtEnd(el);
      else el.scrollTop = el.scrollHeight;
      return;
    }

    // New entries arrived and the reader was near the bottom → follow
    if (
      count > prevCount.current &&
      isNearBottom.current &&
      !isLoadingOlder.current
    ) {
      el.scrollTop = el.scrollHeight;
    }
    prevCount.current = count;
  }, [count, startsAtTop]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    isLoadingOlder.current = olderLoad.isRunning;
    inSight.current = olderLoad.isRunning ? visibleEntries(el) : [];
    isNearBottom.current = isAtEnd(el);
  }, [olderLoad]);

  // Keep scroll at bottom if content resizes (e.g., images loading, markdown
  // expanding), or if the composer takes more room
  useLayoutEffect(() => {
    const innerEl = innerRef.current;
    const scrollEl = scrollRef.current;
    if (!innerEl || !scrollEl || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => {
      if (
        didInitialScroll.current &&
        isNearBottom.current &&
        !isLoadingOlder.current
      ) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
    });

    observer.observe(innerEl);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, []);

  /** Notes whether the reader is at the end, and offers the way there. */
  const updatePosition = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;

    // Only trigger re-render when the button visibility actually changes
    const shouldShow = distFromBottom > 200;
    if (shouldShow !== showScrollBtnRef.current) {
      showScrollBtnRef.current = shouldShow;
      setShowScrollBtn(shouldShow);
    }
    isNearBottom.current = isAtEnd(el);
  }, []);

  const loadMore = useCallback(async () => {
    if (isLoadingOlder.current) return 0;
    isLoadingOlder.current = true;
    inSight.current = scrollRef.current
      ? visibleEntries(scrollRef.current)
      : [];
    setOlderLoad({ isRunning: true, hasFailed: false });
    const added = await loadOlder().catch(() => 0); // The next scroll tries again.
    setOlderLoad({ isRunning: false, hasFailed: added === 0 });
    return added;
  }, [loadOlder]);

  useImperativeHandle(
    ref,
    () => ({
      hold: () => {
        const el = scrollRef.current;
        if (!el || isLoadingOlder.current) return;
        holdsEnd.current = isNearBottom.current;
        inSight.current = visibleEntries(el);
      },
      loadOlder: loadMore,
    }),
    [loadMore],
  );

  // At the very top, the reader cannot scroll to ask for older entries. The
  // last ones can all be without anything to show.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !hasMore || olderLoad.isRunning) return;
    if (el.clientHeight === 0 || el.scrollTop > 0) return;
    const timer = setTimeout(
      () => void loadMore(),
      olderLoad.hasFailed ? RETRY_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [count, hasMore, loadMore, olderLoad]);

  // Lazy load older entries when the reader scrolls to the top
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (isLoadingOlder.current) {
      // The reader goes on scrolling in the meantime.
      if (inSight.current.length > 0) inSight.current = visibleEntries(el);
      return;
    }
    updatePosition();

    // Trigger lazy load when near the top (only after initial scroll-to-bottom)
    if (didInitialScroll.current && el.scrollTop < 200 && hasMore)
      void loadMore();
  }, [hasMore, loadMore, updatePosition]);

  const scrollToBottom = useCallback(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, []);

  // Prevent infinite retry of broken images rendered from markdown.
  // When an <img> 404s, mark it so subsequent re-renders don't re-request it.
  const failedImages = useRef<Set<string>>(new Set());
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const imgs = el.querySelectorAll<HTMLImageElement>(
      ".message-body img:not([data-failed])",
    );
    imgs.forEach((img) => {
      // If this src already failed, kill it immediately
      if (failedImages.current.has(img.src)) {
        img.dataset.failed = "1";
        img.removeAttribute("src");
        img.alt = "⚠ Image not found";
        return;
      }
      img.addEventListener(
        "error",
        () => {
          failedImages.current.add(img.src);
          img.dataset.failed = "1";
          img.removeAttribute("src");
          img.alt = "⚠ Image not found";
        },
        { once: true },
      );
    });
  });

  // Open lightbox when clicking an <img> in message bodies.
  // Uses React onClick (synthetic event delegation) so it survives dangerouslySetInnerHTML DOM replacement.
  const handleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      // What was clicked stays in its place, whether it opens a card or the panel
      // beside the chat. Everything has its new height two frames on.
      const target = e.target as HTMLElement;
      const el = scrollRef.current;
      isNearBottom.current = false;
      holdsEnd.current = false;
      if (el && !isLoadingOlder.current)
        inSight.current = [{ entry: target, top: topOf(target) - topOf(el) }];
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!isLoadingOlder.current) inSight.current = [];
          updatePosition();
        }),
      );

      if (
        target.tagName === "IMG" &&
        target.closest(".message-body") &&
        !target.hasAttribute("data-failed")
      ) {
        e.preventDefault();
        setLightboxSrc((target as HTMLImageElement).src);
      }
    },
    [updatePosition],
  );

  return (
    <div
      className="chat-area"
      ref={scrollRef}
      onScroll={handleScroll}
      onTouchMove={hideKeyboard}
    >
      <div className="chat-area-inner" ref={innerRef} onClick={handleClick}>
        {olderLoad.isRunning && (
          <div className="loading-older">
            <Spinner />
          </div>
        )}
        {children}
      </div>
      {showScrollBtn && (
        <button
          className="scroll-to-bottom-btn"
          onClick={scrollToBottom}
          aria-label="Scroll to bottom"
        >
          ↓
        </button>
      )}
      {lightboxSrc && (
        <Lightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
      )}
    </div>
  );
}
