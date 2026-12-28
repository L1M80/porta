import { useCallback, useEffect, useState } from "react";
import {
  findSubscription,
  getPushAccess,
  keepSubscribed,
  subscribe,
  unsubscribe,
  type PushAccess,
} from "../api/push";
import type { ClientSettings } from "../types";
import {
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
} from "../utils/browserNotifications";
import { isPhone } from "../utils/isPhone";
import { useAction } from "./useAction";
import { useAppResume } from "./useAppResume";

/** How often to ask a server that could not be reached. */
const RETRY_MS = 10_000;

interface View {
  status: "On" | "Off" | "Blocked" | "Unsupported";
  /** What the human has to do before notifications can be switched on. */
  hint?: string;
}

/** The switch for the notifications of this browser. */
interface NotificationSwitch extends Partial<View> {
  /** What the browser says. The status is "On" only if the server agrees. */
  isOn: boolean;
  /** Why the last attempt failed. */
  problem?: string;
  canChange: boolean;
  /** Has to be called right in a click. Resolves to whether it has worked. */
  change: (isOn: boolean) => Promise<boolean>;
}

type Settings = Pick<ClientSettings, "browserNotificationsEnabled">;

/**
 * On a computer, the page of a chat shows the notifications by itself. A phone
 * stops a page that is not in front, so there the server sends them.
 */
export function useNotifications(
  settings: Settings,
  onUpdate: (patch: Settings) => void,
): NotificationSwitch {
  const needsPush = isPhone();
  const ofPage = usePageNotifications(settings, onUpdate, !needsPush);
  const ofServer = usePushNotifications(needsPush);
  return needsPush ? ofServer : ofPage;
}

// ── Computers ──

function usePageNotifications(
  { browserNotificationsEnabled: isWanted }: Settings,
  onUpdate: (patch: Settings) => void,
  isUsed: boolean,
): NotificationSwitch {
  const [permission, setPermission] = useState(
    getBrowserNotificationPermission,
  );
  const isAllowed = permission === "granted";

  // The human can come back from the settings of the browser.
  useEffect(() => {
    const look = () => setPermission(getBrowserNotificationPermission());
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);
  useEffect(() => {
    if (isUsed && isWanted && !isAllowed)
      onUpdate({ browserNotificationsEnabled: false });
  }, [isUsed, isWanted, isAllowed, onUpdate]);

  const change = async (isOn: boolean) => {
    const answer = isOn && (await requestBrowserNotificationPermission());
    if (answer) setPermission(answer);
    onUpdate({ browserNotificationsEnabled: answer === "granted" });
    return isOn === (answer === "granted");
  };

  const isOn = isWanted && isAllowed;
  const obstacle = findObstacle(permission !== "unsupported");
  return {
    ...(obstacle ?? { status: isOn ? "On" : "Off" }),
    isOn,
    canChange: !obstacle,
    change,
  };
}

// ── Phones and tablets ──

/** Nothing is stored here: whether they are on is what the browser says. */
function usePushNotifications(isUsed: boolean): NotificationSwitch {
  const [view, setView] = useState<View>();
  /** Missing until the server has answered. */
  const [access, setAccess] = useState<PushAccess>();
  const { problem, busy, run } = useAction();

  const look = useCallback(
    () => (isUsed ? readView().then(setView) : Promise.resolve()),
    [isUsed],
  );
  useEffect(() => void look(), [look]);
  // The human can come back from the settings of the phone.
  useAppResume(look);

  // The server may have lost this browser. And iOS asks the human only right in
  // a click, where nothing can be loaded any more.
  useEffect(() => {
    if (!view || view.hint || access) return;
    void run(async () => {
      setAccess((await keepSubscribed()) ?? (await getPushAccess()));
      await look();
    });
  }, [view, access, run, look]);
  // The reason stays on the page until the server answers again.
  useEffect(() => {
    if (!problem || access) return;
    const ask = () => void getPushAccess().then(look, () => {});
    const timer = setInterval(ask, RETRY_MS);
    return () => clearInterval(timer);
  }, [problem, access, look]);

  const change = async (isOn: boolean) => {
    await run(async () => {
      if (isOn) {
        const permission = await Notification.requestPermission();
        if (permission === "granted") await subscribe(access!);
      } else {
        const subscription = await findSubscription();
        if (subscription) await unsubscribe(subscription);
      }
    });
    const newView = await readView();
    setView(newView);
    return (newView.status === "On") === isOn;
  };

  const isOn = view?.status === "On";
  return {
    ...view,
    status: isOn && !access ? undefined : view?.status,
    isOn,
    problem,
    canChange: (isOn || (!!access && !view?.hint)) && !busy,
    change,
  };
}

async function readView(): Promise<View> {
  const hasPush =
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;
  const obstacle = findObstacle(hasPush);
  if (obstacle) return obstacle;
  const isAllowed = Notification.permission === "granted";
  return { status: isAllowed && (await findSubscription()) ? "On" : "Off" };
}

// ── What can be in the way ──

function findObstacle(isSupported: boolean): View | undefined {
  if (!window.isSecureContext) {
    return {
      status: "Unsupported",
      hint: "Notifications need a secure connection. Open Porta through an address that begins with https://.",
    };
  }
  // An iPad says that it is a Mac, but no Mac has a touch screen.
  const isIos = "standalone" in navigator && navigator.maxTouchPoints > 0;
  if (!isSupported) {
    return {
      status: "Unsupported",
      hint: isIos
        ? "To get notifications on an iPhone or iPad, add Porta to the home screen first. Then open it from there. This needs iOS 16.4 or later."
        : "This browser has no notifications. Update it, or try another one.",
    };
  }
  if (Notification.permission !== "denied") return undefined;
  return {
    status: "Blocked",
    hint: isIos
      ? "Notifications from Porta are blocked. Allow them in the Settings app, under Notifications."
      : "Notifications from Porta are blocked. Allow them in the settings of your browser for this website.",
  };
}
