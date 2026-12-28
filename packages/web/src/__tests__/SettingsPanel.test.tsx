import { useEffect, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPanel } from "../components/SettingsPanel";
import { FakePush, KEYS, REFUSED } from "../test/push";
import type { ClientSettings } from "../types";

let push: FakePush;
/** What this browser keeps. */
let settings: ClientSettings;

function Page() {
  const [kept, keep] = useState(settings);
  useEffect(() => void (settings = kept), [kept]);
  return (
    <SettingsPanel
      settings={kept}
      onUpdate={(patch) => keep((known) => ({ ...known, ...patch }))}
      models={{ models: [], failed: false, load: () => {} }}
      onBack={vi.fn()}
    />
  );
}
const open = () => render(<Page />);
const theSwitch = () =>
  screen.getByRole("checkbox", { name: "Browser Notifications" });
const status = () =>
  document.querySelector(".settings-permission-status")!.textContent;
const isSaved = () => screen.getByText("Saved").matches(".visible");
/** All that an iPhone tells when the human returns from another app. */
const comeBack = () => fireEvent(document, new Event("visibilitychange"));

/** Opens the settings, and waits for the server. */
async function openAndWait(expected = "Off") {
  open();
  await waitFor(() => {
    expect(status()).toBe(expected);
    expect(theSwitch()).toBeEnabled();
  });
  push.log.length = 0;
}

beforeEach(() => {
  push = new FakePush();
  settings = {
    defaultModel: null,
    defaultPlannerType: "conversational",
    browserNotificationsEnabled: false,
  };
});

afterEach(() => {
  push.remove();
  Reflect.deleteProperty(navigator, "standalone");
  Reflect.deleteProperty(navigator, "maxTouchPoints");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("goes back to the first settings with one click", async () => {
  settings = { ...settings, defaultPlannerType: "planning" };
  open();
  await userEvent.click(screen.getByRole("button", { name: /^Reset all/ }));
  expect(settings.defaultPlannerType).toBe("conversational");
  expect(isSaved()).toBe(true);
});

describe("the switch for notifications on a computer", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
  });

  it("asks the human, and does without the server", async () => {
    open();
    expect(status()).toBe("Off");
    await userEvent.click(theSwitch());
    expect(status()).toBe("On");
    expect(theSwitch()).toBeChecked();
    expect(settings.browserNotificationsEnabled).toBe(true);
    expect(isSaved()).toBe(true);
    expect(push.log).toEqual(["ask"]);

    await userEvent.click(theSwitch());
    expect(status()).toBe("Off");
    expect(settings.browserNotificationsEnabled).toBe(false);
    expect(push.log).toEqual(["ask"]);
  });

  it.each([
    ["denied", "Blocked"],
    ["default", "Off"],
  ] as const)("stays off when the answer is %s", async (answer, shown) => {
    push.says = answer;
    open();
    await userEvent.click(theSwitch());
    expect(status()).toBe(shown);
    expect(settings.browserNotificationsEnabled).toBe(false);
    expect(isSaved()).toBe(false);
  });

  it("goes off when the browser does not allow them any more", async () => {
    push.permission = "granted";
    settings = { ...settings, browserNotificationsEnabled: true };
    open();
    expect(status()).toBe("On");

    push.permission = "denied";
    fireEvent.focus(window);
    expect(status()).toBe("Blocked");
    expect(settings.browserNotificationsEnabled).toBe(false);
    expect(theSwitch()).toBeDisabled();
  });

  it("goes off with all other settings", async () => {
    push.permission = "granted";
    settings = { ...settings, browserNotificationsEnabled: true };
    open();
    await userEvent.click(screen.getByRole("button", { name: /^Reset all/ }));
    expect(status()).toBe("Off");
    expect(settings.browserNotificationsEnabled).toBe(false);
  });
});

describe("the switch for notifications on a phone", () => {
  it("asks the human right in the click, and loads nothing after that", async () => {
    await openAndWait();
    fireEvent.click(theSwitch());
    expect(push.log).toEqual(["ask"]);
    expect(theSwitch()).toBeDisabled();

    await waitFor(() => expect(theSwitch()).toBeChecked());
    expect(status()).toBe("On");
    expect(push.log).toEqual(["ask", "subscribe", "/api/push/subscribe"]);
    expect(push.told?.endpoint).toBe(push.subscription!.endpoint);
    expect(isSaved()).toBe(true);
  });

  it("stays off when the human does not answer", async () => {
    push.says = "default";
    await openAndWait();
    await userEvent.click(theSwitch());
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    expect(theSwitch()).not.toBeChecked();
    expect(push.log).toEqual(["ask"]);
    expect(isSaved()).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says how to go on after the human has said no", async () => {
    push.says = "denied";
    await openAndWait();
    await userEvent.click(theSwitch());
    expect(
      await screen.findByText(
        "Notifications from Porta are blocked. Allow them in the settings of your browser for this website.",
      ),
    ).toBeVisible();
    expect(status()).toBe("Blocked");
    expect(theSwitch()).toBeDisabled();

    push.permission = "default";
    comeBack();
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    expect(status()).toBe("Off");
    expect(screen.queryByText(/are blocked/)).toBeNull();
  });

  it.each([
    [
      "the push service refuses the first notification",
      { answers: { "/api/push/subscribe": REFUSED } },
      "The push service did not accept the notification.",
    ],
    [
      "the browser does not get through",
      { failure: new Error("Registration failed") },
      "This browser could not reach its push service (Registration failed). Check the internet connection, or try another browser.",
    ],
  ])("stays off and says why when %s", async (_, trouble, reason) => {
    await openAndWait();
    Object.assign(push, trouble);
    await userEvent.click(theSwitch());
    expect(await screen.findByRole("alert")).toHaveTextContent(reason);
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    expect(status()).toBe("Off");
    expect(push.subscription).toBeNull();
    expect(isSaved()).toBe(false);

    Object.assign(push, { answers: {}, failure: undefined });
    await userEvent.click(theSwitch());
    await waitFor(() => expect(theSwitch()).toBeChecked());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("switches them off again, even if Porta cannot be reached", async () => {
    await openAndWait();
    await userEvent.click(theSwitch());
    await waitFor(() => expect(theSwitch()).toBeChecked());
    push.answers["/api/push/unsubscribe"] = new TypeError("Failed to fetch");
    await userEvent.click(theSwitch());
    await waitFor(() => expect(theSwitch()).toBeEnabled());
    expect(theSwitch()).not.toBeChecked();
    expect(push.subscription).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  describe("when they are on", () => {
    beforeEach(() => {
      push.permission = "granted";
      push.subscribeFor(KEYS[0]);
    });

    it("tells the server about this browser again", async () => {
      await openAndWait("On");
      expect(push.told?.endpoint).toBe(push.subscription!.endpoint);
    });

    it.each([
      [
        "is too old",
        { "/api/push": [404, "404 Not Found"] },
        "Your Porta server is older than this app. Update the server, then reload this page.",
      ],
      [
        "cannot read its file",
        { "/api/push": [500, { error: "Porta cannot read push.json." }] },
        "Porta cannot read push.json.",
      ],
      [
        "cannot be reached",
        { "/api/push": new TypeError("Failed to fetch") },
        "Porta cannot be reached.",
      ],
    ])("does not say so while the server %s", async (_, answers, reason) => {
      Object.assign(push, { answers });
      open();
      expect(await screen.findByRole("alert")).toHaveTextContent(reason);
      expect(status()).toBe("");
      expect(theSwitch()).toBeChecked();

      push.answers = {};
      comeBack();
      await waitFor(() => expect(status()).toBe("On"));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("switches them off while the server cannot be reached", async () => {
      push.answers["/api/push"] = new TypeError("Failed to fetch");
      open();
      await screen.findByRole("alert");
      await userEvent.click(theSwitch());
      await waitFor(() => expect(status()).toBe("Off"));
      expect(push.subscription).toBeNull();
      // They cannot be switched on again before the server is back.
      expect(await screen.findByRole("alert")).toBeVisible();
      expect(theSwitch()).toBeDisabled();
    });

    it("lets the human switch them on again when the browser could not", async () => {
      push.serverKey = KEYS[1];
      push.failure = new Error("Registration failed");
      await openAndWait();
      push.failure = undefined;
      await userEvent.click(theSwitch());
      await waitFor(() => expect(status()).toBe("On"));
    });

    it("switches them off", async () => {
      await openAndWait("On");
      await userEvent.click(theSwitch());
      await waitFor(() => expect(theSwitch()).not.toBeChecked());
      expect(push.subscription).toBeNull();
      expect(push.log).toContain("/api/push/unsubscribe");
      expect(isSaved()).toBe(true);
    });

    it("switches them off with all other settings", async () => {
      await openAndWait("On");
      await userEvent.click(screen.getByRole("button", { name: /^Reset all/ }));
      await waitFor(() => expect(theSwitch()).not.toBeChecked());
      expect(push.subscription).toBeNull();
    });

    it.each([
      ["denied", "Blocked"],
      ["default", "Off"],
    ] as const)("shows that the permission is %s now", async (now, shown) => {
      await openAndWait("On");
      push.permission = now;
      comeBack();
      await waitFor(() => expect(status()).toBe(shown));
      expect(theSwitch()).not.toBeChecked();
    });
  });

  it.each([
    ["the human comes back to the app", comeBack],
    ["it has waited for a while", () => vi.advanceTimersByTimeAsync(10_000)],
  ])(
    "asks a server that could not be reached again when %s",
    async (_, act) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      push.answers["/api/push"] = new TypeError("Failed to fetch");
      open();
      const problem = await screen.findByRole("alert");
      expect(problem).toHaveTextContent("Porta cannot be reached.");
      expect(theSwitch()).toBeDisabled();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(screen.getByRole("alert")).toBe(problem);

      push.answers = {};
      await act();
      await waitFor(() => expect(theSwitch()).toBeEnabled());
      expect(screen.queryByRole("alert")).toBeNull();
      push.log.length = 0;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(push.log).toEqual([]);
    },
  );

  it("asks to update an older server", async () => {
    push.answers["/api/push"] = [404, "404 Not Found"];
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your Porta server is older than this app. Update the server, then reload this page.",
    );
  });

  describe("in a browser that cannot show them", () => {
    const become = (device: object) => {
      for (const [name, value] of Object.entries(device))
        Object.defineProperty(navigator, name, { configurable: true, value });
    };
    const IPHONE = { standalone: false, maxTouchPoints: 5 };
    const MAC = { standalone: false, maxTouchPoints: 0 };

    it.each([
      [
        "a page without https",
        () => push.remove(),
        "Notifications need a secure connection. Open Porta through an address that begins with https://.",
      ],
      [
        "Safari on an iPhone",
        () => {
          push.remove();
          vi.stubGlobal("isSecureContext", true);
          become(IPHONE);
        },
        "To get notifications on an iPhone or iPad, add Porta to the home screen first. Then open it from there. This needs iOS 16.4 or later.",
      ],
      [
        "an old browser that can only show them while Porta is open",
        () => {
          Reflect.deleteProperty(window, "PushManager");
          become(MAC);
        },
        "This browser has no notifications. Update it, or try another one.",
      ],
    ])("says what to do: %s", async (_, change, hint) => {
      change();
      open();
      expect(await screen.findByText(hint)).toBeVisible();
      expect(status()).toBe("Unsupported");
      expect(theSwitch()).toBeDisabled();
    });

    it.each([
      ["an iPhone", IPHONE, /in the Settings app, under Notifications\.$/],
      ["a Mac", MAC, /in the settings of your browser for this website\.$/],
    ])("says where to allow them again on %s", async (_, device, hint) => {
      push.permission = "denied";
      become(device);
      open();
      expect(await screen.findByText(hint)).toBeVisible();
      expect(push.log).toEqual([]);
    });
  });
});
