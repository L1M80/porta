import { beforeEach, describe, expect, it, vi } from "vitest";
import source from "../../public/push-worker.js?raw";

const SCOPE = "https://porta.example/app/";
const THREAD = `${SCOPE}porta/th_1`;

const page = (url: string) => ({ url, postMessage: vi.fn(), focus: vi.fn() });

/** The pages of this website that are open. */
let pages: ReturnType<typeof page>[];
const handlers = new Map<string, (event: object) => void>();
const worker = {
  skipWaiting: vi.fn(),
  addEventListener: (type: string, handler: (event: object) => void) =>
    handlers.set(type, handler),
  registration: { scope: SCOPE, showNotification: vi.fn(async () => {}) },
  clients: {
    matchAll: vi.fn(async () => pages),
    openWindow: vi.fn(async () => {}),
  },
};

/** Resolves when the worker has done all that it asked time for. */
async function dispatch(type: string, event: object) {
  const work: unknown[] = [];
  const waitUntil = (promise: unknown) => work.push(promise);
  handlers.get(type)!({ ...event, waitUntil });
  expect(work).toHaveLength(1);
  await Promise.all(work);
}

const receive = (message: string | null) =>
  dispatch("push", {
    data: message === null ? null : { json: () => JSON.parse(message) },
  });

beforeEach(() => {
  vi.clearAllMocks();
  pages = [];
  new Function("self", source)(worker);
});

describe("a message from the Porta server", () => {
  it("is shown as it is, with a sound even if it takes the place of another", async () => {
    const notification = {
      title: "Codex needs your answer",
      body: "pnpm test",
      tag: "porta:th_1:a1",
      navigate: THREAD,
    };
    await receive(JSON.stringify({ web_push: 8030, notification }));
    expect(
      worker.registration.showNotification,
    ).toHaveBeenCalledExactlyOnceWith("Codex needs your answer", {
      body: "pnpm test",
      tag: "porta:th_1:a1",
      renotify: true,
      icon: "icons/icon-192.png",
      data: { url: THREAD },
    });
  });

  it.each([
    ["without content", null],
    ["that is no JSON", "hello"],
    ["from a server that sends something else", '{"news":[]}'],
    ["that is empty", "null"],
  ])("leads to a notification also when it comes %s", async (_, message) => {
    await receive(message);
    expect(
      worker.registration.showNotification,
    ).toHaveBeenCalledExactlyOnceWith(
      "Porta",
      expect.objectContaining({
        body: "Open Porta to see what is new.",
        // Without one, a browser would refuse `renotify`.
        tag: "porta",
        data: { url: SCOPE },
      }),
    );
  });
});

describe("a click on a notification", () => {
  const close = vi.fn();
  const click = () =>
    dispatch("notificationclick", {
      notification: { data: { url: THREAD }, close },
    });

  it("goes to the page in a window that is open", async () => {
    const [other, porta] = [
      page("https://porta.example/wiki"),
      page(`${SCOPE}porta/th_2`),
    ];
    pages = [other, porta, page(SCOPE)];
    await click();
    expect(porta.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "open",
      url: THREAD,
    });
    expect(porta.focus).toHaveBeenCalledOnce();
    expect(other.focus).not.toHaveBeenCalled();
    expect(worker.clients.openWindow).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    // `pnpm dev` has pages that this worker does not control.
    expect(worker.clients.matchAll).toHaveBeenCalledWith({
      type: "window",
      includeUncontrolled: true,
    });
  });

  it("opens a window when there is none", async () => {
    pages = [page("https://porta.example/wiki")];
    await click();
    expect(worker.clients.openWindow).toHaveBeenCalledExactlyOnceWith(THREAD);
  });
});
