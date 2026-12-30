import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatArea, type ChatAreaHandle } from "../components/ChatArea";

/** What a browser would know: how high everything is, and what is in sight. */
const HEIGHT = 300;
let entryHeight = 100;
let scrollTop = 0;
const entries = () => [...document.querySelectorAll(".message")];
const scrollHeight = () => entries().length * entryHeight;
const end = () => Math.max(0, scrollHeight() - HEIGHT);

function simulateLayout() {
  const spy = (property: "clientHeight" | "scrollHeight" | "scrollTop") =>
    vi.spyOn(Element.prototype, property, "get");
  spy("clientHeight").mockImplementation(function (this: Element) {
    return this.classList.contains("chat-area") ? HEIGHT : entryHeight;
  });
  spy("scrollHeight").mockImplementation(scrollHeight);
  spy("scrollTop").mockImplementation(() => scrollTop);
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((top) => {
    scrollTop = Math.min(Math.max(0, top), end());
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const at = entries().indexOf(this.closest(".message")!);
      return { top: at < 0 ? 0 : at * entryHeight - scrollTop } as DOMRect;
    },
  );
}

type Props = Partial<Parameters<typeof ChatArea>[0]>;

/** Shows these entries. `show` shows others later. */
function renderArea(first: string[], more: Props = {}) {
  const ref = createRef<ChatAreaHandle>();
  const area = (names: string[], props: Props) => (
    <ChatArea
      ref={ref}
      count={names.length}
      hasMore={false}
      loadOlder={async () => 0}
      {...more}
      {...props}
    >
      {names.map((name) => (
        <div key={name} className="message">
          <button type="button">{name}</button>
        </div>
      ))}
    </ChatArea>
  );
  const { rerender } = render(area(first, {}));
  return {
    handle: ref.current!,
    show: (names: string[], props: Props = {}) => rerender(area(names, props)),
  };
}

const names = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => `entry ${from + index}`);
const scrollTo = (top: number) => {
  scrollTop = top;
  fireEvent.scroll(document.querySelector(".chat-area")!);
};
/** How far from the top an entry stands. */
const placeOf = (name: string) =>
  entries()
    .find(({ textContent }) => textContent === name)!
    .getBoundingClientRect().top;

beforeEach(() => {
  entryHeight = 100;
  scrollTop = 0;
  simulateLayout();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChatArea", () => {
  it("begins at its end and follows, or begins at the top", () => {
    const { show } = renderArea(names(10));
    expect(scrollTop).toBe(700);
    show(names(12));
    expect(scrollTop).toBe(900);
    scrollTo(500);
    show(names(13));
    expect(scrollTop).toBe(500);
  });

  it("can be read from the start, and then follows nobody", () => {
    const { show } = renderArea(names(10), { startsAtTop: true });
    expect(scrollTop).toBe(0);
    show(names(12));
    expect(scrollTop).toBe(0);
  });

  describe("when a panel beside it changes its width", () => {
    it("keeps what the reader sees in its place", () => {
      const { handle, show } = renderArea(names(10));
      scrollTo(450);
      const before = placeOf("entry 4");
      handle.hold();
      // With less room, everything gets higher.
      entryHeight = 160;
      show(names(10));
      expect(placeOf("entry 4")).toBe(before);

      // That was all. What comes later moves nothing.
      entryHeight = 200;
      const at = scrollTop;
      show(names(10));
      expect(scrollTop).toBe(at);
    });

    it("stays at the end when the reader is there", () => {
      const { handle, show } = renderArea(names(10));
      handle.hold();
      entryHeight = 160;
      show(names(10));
      expect(scrollTop).toBe(end());
    });

    it("keeps a line in its place that has opened the panel", () => {
      const { handle, show } = renderArea(names(10));
      scrollTo(680);
      const line = document.querySelectorAll("button")[8];
      line.addEventListener("click", () => handle.hold());
      const before = placeOf("entry 8");
      fireEvent.click(line);
      entryHeight = 130;
      show(names(10));
      expect(placeOf("entry 8")).toBe(before);
    });
  });

  describe("older entries", () => {
    it("push nothing away, whoever has asked for them", async () => {
      let arrive!: (count: number) => void;
      const loadOlder = vi.fn(
        () => new Promise<number>((resolve) => (arrive = resolve)),
      );
      const { handle, show } = renderArea(names(10, 5), {
        hasMore: true,
        loadOlder,
      });
      scrollTo(420);
      const before = placeOf("entry 9");
      let added: Promise<number>;
      act(() => void (added = handle.loadOlder()));
      // Somebody else wants the same in the meantime.
      expect(await handle.loadOlder()).toBe(0);
      expect(loadOlder).toHaveBeenCalledOnce();
      show(names(15), { hasMore: false });
      await act(async () => arrive(5));
      expect(await added!).toBe(5);
      expect(placeOf("entry 9")).toBe(before);
    });

    it("come by themselves at the top, until there is something to see", async () => {
      // The first pages only have steps, which are not for the conversation.
      const pages = [names(2), names(2), names(9)];
      const loadOlder = vi.fn(async () => {
        const page = pages.shift()!;
        show(page, { hasMore: true });
        return 100;
      });
      const { show } = renderArea(names(2), { hasMore: true, loadOlder });
      await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(entries()).toHaveLength(9));
      expect(document.querySelector(".loading-older")).toBeNull();
    });
  });
});
