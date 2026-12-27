import { useCallback, useEffect, useRef, useState } from "react";
import {
  AntigravityOffError,
  api,
  ContractMismatchError,
  webSocketUrl,
} from "../api/client";
import { CONTRACT_VERSION } from "../contract";
import type { TranscriptFrame, TranscriptItem } from "../contract";
import { describeRetry, retryPause } from "../utils/retry";
import { useAppResume } from "./useAppResume";

/** How many items to fetch on initial load and each lazy-load page. */
const PAGE_SIZE = 100;

/** Items without a gap, so that each one has its position in the transcript. */
interface ItemWindow {
  offset: number;
  items: TranscriptItem[];
}

const endOf = ({ offset, items }: ItemWindow) => offset + items.length;

const isAlive = (socket: WebSocket | null): socket is WebSocket =>
  socket !== null && socket.readyState < WebSocket.CLOSING;

/** Named after the contract version, so an app never reads items it cannot. */
function cacheKey(cascadeId: string): string {
  return `porta:items:v${CONTRACT_VERSION}:${cascadeId}`;
}

function readCachedWindow(cascadeId: string): ItemWindow {
  try {
    const cached = sessionStorage.getItem(cacheKey(cascadeId));
    if (!cached) return { offset: 0, items: [] };

    const parsed = JSON.parse(cached) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as ItemWindow).offset === "number" &&
      Array.isArray((parsed as ItemWindow).items)
    ) {
      return parsed as ItemWindow;
    }
  } catch {
    // Corrupt or unavailable session storage should fall back to the network.
  }
  return { offset: 0, items: [] };
}

/** After an undo, other items can stand in the same places. */
function isSameRun(loaded: ItemWindow, part: ItemWindow): boolean {
  for (const [index, { createdAt }] of part.items.entries()) {
    const known = loaded.items[part.offset + index - loaded.offset]?.createdAt;
    if (known && createdAt) return known === createdAt;
  }
  return true;
}

/** Everything after a frame is gone. */
function applyFrame(loaded: ItemWindow, frame: ItemWindow): ItemWindow {
  if (!isSameRun(loaded, frame)) return frame;
  const kept = Math.max(0, frame.offset - loaded.offset);
  return {
    offset: Math.min(loaded.offset, frame.offset),
    items: [...loaded.items.slice(0, kept), ...frame.items],
  };
}

/**
 * A page says nothing about later items.
 *
 * @param changedFrom Where frames have changed the items since the page was
 *   asked for. They are newer.
 */
function applyPage(
  loaded: ItemWindow,
  page: ItemWindow,
  changedFrom: number,
): ItemWindow {
  if (!isSameRun(loaded, page))
    return changedFrom < endOf(page) ? loaded : page;
  const older = {
    offset: page.offset,
    items: page.items.slice(0, Math.max(0, changedFrom - page.offset)),
  };
  if (older.items.length === 0) return loaded;
  const isApart = older.offset >= endOf(loaded) || endOf(older) < loaded.offset;
  if (isApart) return older;
  const { offset, items } = applyFrame(loaded, older);
  const later = loaded.items.slice(Math.max(0, endOf(older) - loaded.offset));
  return { offset, items: [...items, ...later] };
}

/** What a chat with Antigravity contains, and how it gets more of it. */
export interface TranscriptStream {
  /** All loaded items (ordered oldest → newest). */
  items: TranscriptItem[];
  /** Position of the first loaded item in the whole transcript. */
  offset: number;
  loading: boolean;
  /** The items could not be loaded. The next try is on its way. */
  loadFailed: boolean;
  /** Why they could not, and that Porta tries again. */
  problem?: string;
  /** What to do when the server has no transcript that this app can read. */
  versionProblem: string | null;
  /** Whether older items exist above the currently loaded window. */
  hasMore: boolean;
  /** WS-driven running state — instant, not dependent on 15s sidebar poll. */
  wsRunning: boolean;
  /** Load the next page of older items. Returns the count prepended. */
  loadOlder: () => Promise<number>;
  /** Soft refresh: merge new items without clearing existing messages. */
  refresh: () => void;
  /** Hard refresh: full nuke-and-reload (for revert/stop). */
  hardRefresh: () => void;
}

/**
 * Transcript hook: HTTP for initial + lazy load, WS for real-time deltas.
 *
 * Initial flow:
 *   1. HTTP GET /items → latest page of items
 *   2. Open WS → receive { type: "ready", contractVersion, stepCount }
 *   3. Send WS { type: "sync", fromOffset: loadedOffset + loadedCount }
 *      so WS delta polling picks up from where HTTP left off
 *   4. WS pushes { type: "items", offset, items } for new/updated items.
 *      They replace everything from their offset on.
 *
 * Lazy load (scroll up):
 *   5. HTTP GET /items?offset=X → older page
 *   6. Prepend to items array
 */
export function useTranscriptStream(
  cascadeId: string,
  totalStepCount?: number,
  onIdleTransition?: () => void,
  keepAliveWhenHidden = false,
): TranscriptStream {
  const [loaded, setLoaded] = useState(() => readCachedWindow(cascadeId));
  const [loading, setLoading] = useState(loaded.items.length === 0);
  const [problem, setProblem] = useState<string>();
  const [versionProblem, setVersionProblem] = useState<string | null>(null);
  const [wsRunning, setWsRunning] = useState(false);
  const wsRunningRef = useRef(false);

  const mountedRef = useRef(true);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** How many tries have failed since the last connection. */
  const failedRef = useRef(0);
  const loadedRef = useRef(loaded);
  /** Where each frame began that has changed the items. */
  const frameOffsetsRef = useRef<number[]>([]);
  // Monotonic generation counter — prevents stale responses from overwriting.
  const genRef = useRef(0);

  /** Replaces the loaded window, on screen and in the cache. */
  const saveWindow = useCallback(
    ({ offset, items }: ItemWindow) => {
      const newWindow = { offset, items };
      loadedRef.current = newWindow;
      setLoaded(newWindow);
      try {
        sessionStorage.setItem(cacheKey(cascadeId), JSON.stringify(newWindow));
      } catch {
        // Ignore quota errors.
      }
    },
    [cascadeId],
  );
  const reportRunning = useCallback((running: boolean) => {
    wsRunningRef.current = running;
    setWsRunning(running);
  }, []);
  const bumpGeneration = useCallback(() => {
    genRef.current += 1;
  }, []);

  const totalRef = useRef(totalStepCount ?? 0);
  totalRef.current = totalStepCount ?? 0;

  const onIdleRef = useRef(onIdleTransition);
  onIdleRef.current = onIdleTransition;

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeSocket = useCallback(() => {
    clearReconnectTimer();
    const socket = wsRef.current;
    wsRef.current = null;
    socket?.close();
  }, [clearReconnectTimer]);

  /** Tries again after a pause, unless the app is asleep or connected by then. */
  const retryLater = useCallback(
    (retry: () => void) => {
      const gen = genRef.current;
      const isAsleep = () => document.hidden && !keepAliveWhenHidden;
      if (isAsleep()) return;

      clearReconnectTimer();
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!mountedRef.current || gen !== genRef.current) return;
        if (!isAsleep() && !isAlive(wsRef.current)) retry();
      }, retryPause(failedRef.current));
      failedRef.current += 1;
    },
    [clearReconnectTimer, keepAliveWhenHidden],
  );

  /** Returns whether another try can help. */
  const reportFailure = useCallback((message: string, err: unknown) => {
    if (
      err instanceof ContractMismatchError ||
      err instanceof AntigravityOffError
    ) {
      setVersionProblem(err.message);
      setProblem(undefined);
      return false;
    }
    console.error(message, err);
    return true;
  }, []);

  /** Without a step count, the server works out where the last page starts. */
  const fetchLatest = useCallback(
    (total: number) =>
      total === 0
        ? api.getItems(cascadeId, 0, undefined, PAGE_SIZE)
        : api.getItems(cascadeId, Math.max(0, total - PAGE_SIZE)),
    [cascadeId],
  );

  // ── WS: connect for deltas ──
  const connectWs = useCallback(
    function connect(loadAgain: () => void) {
      if (!mountedRef.current) return;
      clearReconnectTimer();

      /** Tells the proxy where the items end that are loaded. */
      const sync = (ws: WebSocket) =>
        ws.send(
          JSON.stringify({
            type: "sync",
            fromOffset: endOf(loadedRef.current),
          }),
        );

      const existing = wsRef.current;
      if (isAlive(existing)) {
        // The page can have replaced everything that was loaded.
        if (existing.readyState === WebSocket.OPEN) sync(existing);
        return;
      }

      const url = webSocketUrl(
        `/api/conversations/${cascadeId}/ws?contract=${CONTRACT_VERSION}`,
      );
      const gen = genRef.current;
      let accepted = false;

      try {
        const ws = new WebSocket(url);
        wsRef.current = ws;

        ws.onopen = () => {
          if (
            !mountedRef.current ||
            gen !== genRef.current ||
            wsRef.current !== ws
          ) {
            ws.close();
            return;
          }

          // Tell proxy to start deltas from where our HTTP load ended
          sync(ws);
        };

        ws.onmessage = (event) => {
          if (
            !mountedRef.current ||
            gen !== genRef.current ||
            wsRef.current !== ws
          ) {
            return;
          }
          accepted = true;
          try {
            const frame = JSON.parse(event.data) as TranscriptFrame;

            if (frame.type === "ready") {
              failedRef.current = 0;
              // We already have initial data from HTTP. Only the version
              // matters: a reconnect can reach a server that was replaced.
              if (frame.contractVersion !== CONTRACT_VERSION) {
                const mismatch = new ContractMismatchError(
                  frame.contractVersion,
                );
                setVersionProblem(mismatch.message);
                bumpGeneration();
                closeSocket();
              }
              return;
            }

            if (frame.type === "status") {
              // Instant running state from the proxy's adaptive polling.
              const wasRunning = wsRunningRef.current;
              reportRunning(frame.running);
              if (wasRunning && !frame.running) {
                // Agent just went idle — trigger sidebar refresh for metadata update
                onIdleRef.current?.();
              }
              return;
            }

            if (frame.type === "items") {
              if (frame.items.length === 0) return;

              // Until the proxy knows what is loaded here, it follows on from the
              // end of the transcript. Items before the frame can be missing.
              if (frame.offset > endOf(loadedRef.current)) {
                sync(ws);
                return;
              }
              frameOffsetsRef.current.push(frame.offset);
              saveWindow(applyFrame(loadedRef.current, frame));
            }
          } catch {
            // Ignore malformed messages
          }
        };

        ws.onclose = () => {
          if (!mountedRef.current || gen !== genRef.current) return;

          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (isAlive(wsRef.current)) return;
          // A browser hides why a connection was refused. The server tells.
          retryLater(accepted ? () => connect(loadAgain) : loadAgain);
        };

        ws.onerror = () => {
          // onclose handles cleanup
        };
      } catch {
        // WS not available — no real-time updates
      }
    },
    [
      bumpGeneration,
      cascadeId,
      clearReconnectTimer,
      closeSocket,
      reportRunning,
      retryLater,
      saveWindow,
    ],
  );

  // ── HTTP: latest N items, then WS from where they end ──
  const load = useCallback(
    async function load(
      total: number,
      /** Whether items before and after the page stay. */
      keepsLoaded = false,
    ): Promise<void> {
      const gen = genRef.current;
      console.debug(
        `[useTranscriptStream] load cascadeId=${cascadeId.slice(0, 8)} gen=${gen} total=${total}`,
      );
      const earlierFrames = frameOffsetsRef.current.length;
      try {
        const page = await fetchLatest(total);
        console.debug(
          `[useTranscriptStream] load result: mounted=${mountedRef.current} gen=${gen}==${genRef.current} items=${page.items.length} offset=${page.offset}`,
        );
        if (!mountedRef.current || gen !== genRef.current) return;

        const changedFrom = Math.min(
          ...frameOffsetsRef.current.slice(earlierFrames),
        );
        saveWindow(
          keepsLoaded ? applyPage(loadedRef.current, page, changedFrom) : page,
        );
        setLoading(false);
        setProblem(undefined);
        setVersionProblem(null);

        connectWs(() => void load(totalRef.current, true));
      } catch (err) {
        if (!mountedRef.current || gen !== genRef.current) return;
        const canRetry = reportFailure("Failed to load the conversation:", err);
        setLoading(false);
        // A living socket brings everything that is new.
        if (!canRetry || isAlive(wsRef.current)) return;

        // An app that wakes up can be faster than the network, so one failure
        // means nothing while there is something to read. What fails while
        // nobody looks can be over at the next look.
        const isEmpty = loadedRef.current.items.length === 0;
        if (isEmpty || (failedRef.current > 0 && !document.hidden))
          setProblem(describeRetry(err));
        retryLater(() => void load(total, keepsLoaded));
      }
    },
    [cascadeId, connectWs, fetchLatest, reportFailure, retryLater, saveWindow],
  );

  // ── Lifecycle: fetch + connect ──
  useEffect(() => {
    mountedRef.current = true;
    bumpGeneration();
    setLoading(loadedRef.current.items.length === 0);
    setProblem(undefined);
    setVersionProblem(null);

    void load(totalRef.current);

    return () => {
      mountedRef.current = false;
      bumpGeneration();
      closeSocket();
    };
  }, [load, closeSocket, bumpGeneration]);

  useEffect(() => {
    if (typeof document === "undefined") return;

    const onVisibilityChange = () => {
      if (!document.hidden) return;
      // After the break, nobody knows yet whether the line is still down.
      if (loadedRef.current.items.length > 0) setProblem(undefined);
      if (keepAliveWhenHidden) return;

      reportRunning(false);
      closeSocket();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [closeSocket, keepAliveWhenHidden, reportRunning]);

  // ── Lazy load older items ──
  const loadOlder = useCallback(async (): Promise<number> => {
    const end = loadedRef.current.offset;
    if (end <= 0) return 0;
    const gen = genRef.current;

    try {
      const fetchOffset = Math.max(0, end - PAGE_SIZE);
      const page = await api.getItems(
        cascadeId,
        fetchOffset,
        end - fetchOffset,
      );
      if (!mountedRef.current || gen !== genRef.current) return 0;

      // After an undo, there can be a gap between the two.
      if (endOf(page) !== loadedRef.current.offset) return 0;

      saveWindow({
        offset: page.offset,
        items: [...page.items, ...loadedRef.current.items],
      });
      return page.items.length;
    } catch (err) {
      if (!mountedRef.current || gen !== genRef.current) return 0;
      reportFailure("Failed to load older items:", err);
      return 0;
    }
  }, [cascadeId, reportFailure, saveWindow]);

  // ── Soft refresh: merge new items without clearing existing messages ──
  const refresh = useCallback(() => {
    void load(totalRef.current, true);
  }, [load]);

  // Even while idle we keep a WS open so the proxy can detect
  // externally-started runs. If the tab was backgrounded, always restore
  // that channel on resume instead of waiting for the next mutation.
  const resume = useCallback(() => {
    failedRef.current = 0;
    refresh();
  }, [refresh]);
  useAppResume(resume);

  // ── Hard refresh: full nuke-and-reload (for revert/stop) ──
  const hardRefresh = useCallback(() => {
    bumpGeneration();
    saveWindow({ offset: 0, items: [] });
    setLoading(true);
    setProblem(undefined);
    setVersionProblem(null);
    closeSocket();

    // After a revert, the sidebar's count is too high until its next poll.
    void load(0);
  }, [load, closeSocket, bumpGeneration, saveWindow]);

  return {
    ...loaded,
    hasMore: loaded.offset > 0,
    loading,
    loadFailed: problem !== undefined,
    problem,
    versionProblem,
    wsRunning,
    loadOlder,
    refresh,
    hardRefresh,
  };
}
