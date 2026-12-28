import { useCallback, useEffect, useRef, useState } from "react";
import { ContractMismatchError } from "../api/client";
import { describeError } from "../utils/describeError";
import { retryPause } from "../utils/retry";
import { useAppResume } from "./useAppResume";

/**
 * Generic polling hook with configurable interval.
 * Pauses when the tab is hidden, and tries again sooner after a failure.
 */
export function usePolling<T>(
  fetcher: () => Promise<T>,
  intervalMs: number,
  enabled = true,
): {
  data: T | null;
  error: string | null;
  loading: boolean;
  refresh: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const prevDataRef = useRef<string>("");
  const retryTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const doFetch = useCallback(
    async function doFetch(failedBefore = 0) {
      clearTimeout(retryTimerRef.current);
      try {
        const result = await fetcherRef.current();
        if (mountedRef.current) {
          // Skip re-render if data is structurally identical
          const serialized = JSON.stringify(result);
          if (serialized !== prevDataRef.current) {
            prevDataRef.current = serialized;
            setData(result);
          }
          setError(null);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        // A server that does not know the path will not learn it so soon.
        const isHopeless = err instanceof ContractMismatchError;
        // An app that wakes up can be faster than the network, so one failure
        // means nothing while there is something to show.
        if (failedBefore > 0 || isHopeless || !prevDataRef.current)
          setError(describeError(err));
        if (!enabled || isHopeless || document.hidden) return;
        // Another request can have failed in the meantime.
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = setTimeout(
          () => void doFetch(failedBefore + 1),
          retryPause(failedBefore),
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [enabled],
  );

  const refresh = useCallback(() => {
    setLoading(true);
    return doFetch();
  }, [doFetch]);

  useAppResume(doFetch);

  useEffect(() => {
    mountedRef.current = true;

    // Always fetch on mount / when deps change
    setLoading(true);
    doFetch();

    const id = setInterval(() => {
      if (enabled && !document.hidden) doFetch();
    }, intervalMs);

    return () => {
      mountedRef.current = false;
      clearTimeout(retryTimerRef.current);
      clearInterval(id);
    };
  }, [doFetch, intervalMs, enabled]);

  return { data, error, loading, refresh };
}
