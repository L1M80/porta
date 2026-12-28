import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { PORTA_BASE_PATH } from "../basePath";

/**
 * Opens the page of a notification here when Porta is open already. `onOpen` is
 * also called when that page is.
 */
export function useNotificationClicks(onOpen?: () => void): void {
  const navigate = useNavigate();
  const latest = useRef(onOpen);
  useEffect(() => {
    latest.current = onOpen;
  });

  useEffect(() => {
    const open = ({ data }: MessageEvent) => {
      if (data?.type !== "open") return;
      latest.current?.();
      if (data.url === window.location.href) return;
      const { pathname } = new URL(data.url);
      navigate(pathname.slice(PORTA_BASE_PATH.length - 1));
    };
    // Browsers have it only on a secure connection.
    navigator.serviceWorker?.addEventListener("message", open);
    return () => navigator.serviceWorker?.removeEventListener("message", open);
  }, [navigate]);
}
