import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { ThreadFeed, type FeedView } from "../api/threadFeed";
import { useAppResume } from "./useAppResume";

interface UseThreadResult extends FeedView {
  /** Loads the page before the oldest message. Returns how many it added. */
  loadOlder: () => Promise<number>;
}

export function useThread(
  threadId: string,
  keepAliveWhenHidden: boolean,
): UseThreadResult {
  const feed = useMemo(() => new ThreadFeed(threadId), [threadId]);
  const view = useSyncExternalStore(feed.subscribe, feed.getView);

  useEffect(() => {
    feed.start();
    return feed.stop;
  }, [feed]);

  useAppResume(feed.start);

  const pause = useCallback(() => {
    if (document.hidden && !keepAliveWhenHidden) feed.stop();
  }, [feed, keepAliveWhenHidden]);
  useEffect(() => {
    document.addEventListener("visibilitychange", pause);
    return () => document.removeEventListener("visibilitychange", pause);
  }, [pause]);

  return { ...view, loadOlder: feed.loadOlder };
}
