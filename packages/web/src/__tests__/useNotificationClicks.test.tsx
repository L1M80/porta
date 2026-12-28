import { act, render, screen } from "@testing-library/react";
import { BrowserRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNotificationClicks } from "../hooks/useNotificationClicks";
import { FakePush } from "../test/push";

vi.mock("../basePath", () => ({ PORTA_BASE_PATH: "/app/" }));

let push: FakePush;

function App() {
  useNotificationClicks();
  return <output>{useLocation().pathname}</output>;
}

/** What the service worker says after a click. */
const receive = (data: unknown) =>
  act(() => void push.dispatchEvent(new MessageEvent("message", { data })));
const open = (path: string) =>
  receive({ type: "open", url: `${window.location.origin}${path}` });
const shown = () => screen.getByRole("status").textContent;

beforeEach(() => {
  push = new FakePush();
  window.history.replaceState(null, "", "/app/porta");
  render(
    <BrowserRouter basename="/app/">
      <App />
    </BrowserRouter>,
  );
});

afterEach(() => push.remove());

it("goes to the page of the notification", () => {
  open("/app/my%20app/th_1");
  expect(shown()).toBe("/my%20app/th_1");
  expect(window.location.pathname).toBe("/app/my%20app/th_1");
  open("/app/");
  expect(window.location.pathname).toBe("/app/");
});

it("leaves the history alone when the page is open already", () => {
  const { length } = window.history;
  open("/app/porta");
  expect(window.history).toHaveLength(length);
  open("/app/porta/th_1");
  expect(window.history).toHaveLength(length + 1);
});

it("ignores what others send", () => {
  receive(null);
  receive({ type: "updated", url: `${window.location.origin}/app/new` });
  expect(shown()).toBe("/porta");
});
