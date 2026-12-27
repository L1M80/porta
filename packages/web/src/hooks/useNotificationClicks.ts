import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { PORTA_BASE_PATH } from "../basePath";

/** Opens the page of a notification here when Porta is open already. */
export function useNotificationClicks(): void {
  const navigate = useNavigate();

  useEffect(() => {
    const open = ({ data }: MessageEvent) => {
      if (data?.type !== "open" || data.url === window.location.href) return;
      const { pathname } = new URL(data.url);
      navigate(pathname.slice(PORTA_BASE_PATH.length - 1));
    };
    // Browsers have it only on a secure connection.
    navigator.serviceWorker?.addEventListener("message", open);
    return () => navigator.serviceWorker?.removeEventListener("message", open);
  }, [navigate]);
}
