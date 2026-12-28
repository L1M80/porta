import { useEffect, useMemo, useSyncExternalStore } from "react";
import { ThreadFeed, type FeedView } from "../api/threadFeed";
import { useAppResume } from "./useAppResume";

interface UseThreadResult extends FeedView {
  /** Loads the page before the oldest message. Returns how many it added. */
  loadOlder: () => Promise<number>;
}

/** @param keepAliveWhenHidden For notifications that this page shows. */
export function useThread(
  threadId: string,
  keepAliveWhenHidden = false,
): UseThreadResult {
  const feed = useMemo(() => new ThreadFeed(threadId), [threadId]);
  const view = useSyncExternalStore(feed.subscribe, feed.getView);

  useEffect(() => {
    feed.start();
    return feed.stop;
  }, [feed]);

  useAppResume(feed.start);

  useEffect(() => {
    if (keepAliveWhenHidden) return;
    const pause = () => {
      if (document.hidden) feed.stop();
    };
    document.addEventListener("visibilitychange", pause);
    return () => document.removeEventListener("visibilitychange", pause);
  }, [feed, keepAliveWhenHidden]);

  return { ...view, loadOlder: feed.loadOlder };
}
