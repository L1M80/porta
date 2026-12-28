import { useEffect, useRef } from "react";
import type { Words } from "../../../proxy/src/push/words.js";
import type { ChatNews } from "../transforms/chatNews";
import { showBrowserNotification } from "../utils/browserNotifications";

interface UseChatNotificationsOptions {
  /** Of the chat or the thread. */
  id: string;
  /** Missing until the chat has been loaded. */
  news?: ChatNews;
  /** Whether an agent is at work, as far as the open page knows. */
  isRunning: boolean;
  /** The same, as far as the list of chats knows. It hears of it later. */
  isListedAsRunning?: boolean;
  enabled: boolean;
}

/**
 * Tells what happens in the open chat while nobody looks at the page. It is for
 * computers: a phone stops the page, so there the server sends notifications.
 */
export function useChatNotifications({
  id,
  news,
  isRunning,
  isListedAsRunning = false,
  enabled,
}: UseChatNotificationsOptions): void {
  const initializedRef = useRef(false);
  const seenRequestsRef = useRef<Set<string>>(new Set());
  const prevRunningRef = useRef(isRunning);
  const prevOverallRunningRef = useRef(isRunning || isListedAsRunning);
  const runFinishedNotifiedRef = useRef(false);
  const seenFinishedRef = useRef<string>(undefined);

  useEffect(() => {
    if (!news) return;

    const { requests, finished, finishedId } = news;
    const overallRunning = isRunning || isListedAsRunning;
    const show = (words: Words, about: string) => {
      const tag = `porta:${id}:${about}`;
      if (enabled) showBrowserNotification({ ...words, tag });
    };

    if (!initializedRef.current) {
      // What is there already is not new.
      initializedRef.current = true;
      for (const request of requests) seenRequestsRef.current.add(request.id);
      seenFinishedRef.current = finishedId;
      prevRunningRef.current = isRunning;
      prevOverallRunningRef.current = overallRunning;
      return;
    }

    const startedRunning =
      (!prevRunningRef.current && isRunning) ||
      (!prevOverallRunningRef.current && overallRunning);
    if (startedRunning) runFinishedNotifiedRef.current = false;

    const finishedRunning =
      (prevRunningRef.current && !isRunning) ||
      (prevOverallRunningRef.current && !overallRunning);
    if (finishedRunning && !runFinishedNotifiedRef.current) {
      const isNew = !finishedId || finishedId !== seenFinishedRef.current;
      if (finished && isNew) show(finished, "run-finished");
      seenFinishedRef.current = finishedId;
      runFinishedNotifiedRef.current = true;
    }

    for (const { id: requestId, words } of requests) {
      if (seenRequestsRef.current.has(requestId)) continue;
      show(words, requestId);
      seenRequestsRef.current.add(requestId);
    }

    prevRunningRef.current = isRunning;
    prevOverallRunningRef.current = overallRunning;
  }, [enabled, id, isListedAsRunning, isRunning, news]);
}
