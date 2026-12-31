import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAreaHandle } from "../components/ChatArea";
import { PageHeader } from "../components/PageHeader";
import { WorkLayout, type WorkTab } from "../components/WorkLayout";
import { useWorkPanel } from "../hooks/useWorkPanel";

const hold = vi.fn();
const tab = (id: string): WorkTab => ({
  id,
  label: id,
  content: <p>All about {id}</p>,
});

interface Options {
  /** The turn that matters most right now. */
  current?: string;
  tabs?: [WorkTab, ...WorkTab[]];
}

/** A page with a conversation. The returned function shows it later on. */
function renderPage(first: Options = {}) {
  function Page({ current, tabs }: Options) {
    const area = useRef<ChatAreaHandle>({ hold, loadOlder: async () => 0 });
    const work = useWorkPanel(area, () => current);
    const activity: WorkTab = {
      id: "activity",
      label: "Activity",
      content: (
        <>
          <p>Turn {work.turn ?? "none"}</p>
          <button type="button" aria-expanded="true">
            An open card
          </button>
        </>
      ),
    };
    return (
      <WorkLayout work={work} tabs={tabs ?? [activity]}>
        <PageHeader title="Chat" work={work} onMenuToggle={() => {}} />
        <textarea aria-label="Message" />
        <button type="button" onClick={() => work.showTurn("r1")}>
          Open r1
        </button>
      </WorkLayout>
    );
  }
  const { rerender, unmount } = render(<Page {...first} />);
  return Object.assign((next: Options) => rerender(<Page {...next} />), {
    close: unmount,
  });
}

/** How wide the window is from now on. */
const setWidth = (width: number) => {
  vi.stubGlobal("innerWidth", width);
  act(() => void window.dispatchEvent(new Event("resize")));
};
const click = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));
const toggle = () => screen.getByRole("button", { name: "Work" });
const docked = () => screen.queryByRole("complementary", { name: "Work" });
const drawer = () => screen.queryByRole("dialog", { name: "Work" });

beforeEach(() => {
  localStorage.clear();
  hold.mockClear();
  vi.stubGlobal("innerWidth", 1440);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the work panel", () => {
  describe("on a wide screen", () => {
    it("stands beside the conversation, also on the next page", async () => {
      const { close } = renderPage();
      expect(docked()).toBeNull();
      expect(toggle()).toHaveAttribute("aria-expanded", "false");
      await userEvent.click(toggle());
      expect(docked()).toBeVisible();
      expect(toggle()).toHaveAttribute("aria-expanded", "true");
      close();

      const next = renderPage();
      expect(docked()).toBeVisible();
      await click("Close work");
      expect(docked()).toBeNull();
      next.close();

      renderPage();
      expect(docked()).toBeNull();
    });

    it("takes no focus, and holds the conversation in its place", async () => {
      renderPage();
      const field = screen.getByRole("textbox", { name: "Message" });
      await userEvent.click(toggle());
      expect(hold).toHaveBeenCalledOnce();
      expect(docked()).not.toContainElement(document.activeElement as never);
      await userEvent.click(field);
      await userEvent.type(field, "Hello");
      expect(field).toHaveFocus();
      expect(field).toHaveValue("Hello");
      await click("Close work");
      expect(hold).toHaveBeenCalledTimes(2);
    });

    it("works without a place to remember anything", async () => {
      vi.stubGlobal("localStorage", undefined);
      renderPage();
      await userEvent.click(toggle());
      expect(docked()).toBeVisible();
      await userEvent.click(toggle());
      expect(docked()).toBeNull();
    });
  });

  it("begins with the current turn, and then only the human changes it", async () => {
    const show = renderPage({ current: "r2" });
    await userEvent.click(toggle());
    expect(screen.getByText("Turn r2")).toBeVisible();
    show({ current: "r3" });
    expect(screen.getByText("Turn r2")).toBeVisible();
    await click("Open r1");
    expect(screen.getByText("Turn r1")).toBeVisible();

    // Whoever comes back wants to see what goes on by now.
    await userEvent.click(toggle());
    await userEvent.click(toggle());
    expect(screen.getByText("Turn r3")).toBeVisible();
  });

  it("waits for the first turn when there is none", async () => {
    const show = renderPage();
    await userEvent.click(toggle());
    expect(screen.getByText("Turn none")).toBeVisible();
    show({ current: "r1" });
    expect(screen.getByText("Turn r1")).toBeVisible();
  });

  describe("on a small screen", () => {
    beforeEach(() => {
      vi.stubGlobal("innerWidth", 390);
    });
    const gone = () => waitFor(() => expect(drawer()).toBeNull());

    it("covers the conversation, and never by itself", async () => {
      localStorage.setItem("porta:work", "open");
      const { close } = renderPage();
      expect(docked()).toBeNull();
      expect(drawer()).toBeNull();
      await click("Open r1");
      expect(drawer()).toBeVisible();
      expect(within(drawer()!).getByText("Turn r1")).toBeVisible();
      // The conversation behind it stays as it is.
      expect(hold).not.toHaveBeenCalled();
      await click("Close work");
      await gone();
      close();
      // This was not about the panel of a wide screen.
      expect(localStorage.getItem("porta:work")).toBe("open");
    });

    it("closes with Escape", async () => {
      renderPage();
      await userEvent.click(toggle());
      expect(drawer()).toBeVisible();
      // What the browser does with the key. jsdom does not know it.
      act(() => (drawer() as HTMLDialogElement).close());
      await gone();
      expect(toggle()).toHaveAttribute("aria-expanded", "false");
    });

    it("closes with a click beside it, also when a card in it is open", async () => {
      renderPage();
      await userEvent.click(toggle());
      expect(
        screen.getByRole("button", { name: "An open card" }),
      ).toHaveAttribute("aria-expanded", "true");
      await userEvent.click(screen.getByText("Turn none"));
      expect(drawer()).toBeVisible();
      await userEvent.click(drawer()!);
      await gone();
    });
  });

  it("goes with the width of the window", async () => {
    renderPage({ current: "r2" });
    await userEvent.click(toggle());
    expect(docked()).toBeVisible();
    // It would cover the conversation, and nobody has asked for that.
    setWidth(800);
    expect(docked()).toBeNull();
    expect(drawer()).toBeNull();
    setWidth(1100);
    expect(docked()).toBeVisible();
    expect(screen.getByText("Turn r2")).toBeVisible();
  });

  describe("its tabs", () => {
    it("keeps an edit across folding, docking and opening the drawer", async () => {
      const tasks = {
        ...tab("Tasks"),
        keepMounted: true,
        content: <input aria-label="Draft" />,
      };
      renderPage({ tabs: [tab("activity"), tasks] });
      await userEvent.click(toggle());
      await userEvent.click(screen.getByRole("tab", { name: "Tasks" }));
      const draft = screen.getByLabelText("Draft");
      await userEvent.type(draft, "Keep this");
      setWidth(800);
      expect(drawer()).toBeNull();
      await userEvent.click(toggle());
      expect(within(drawer()!).getByLabelText("Draft")).toHaveValue(
        "Keep this",
      );
      setWidth(1200);
      expect(within(docked()!).getByLabelText("Draft")).toHaveValue(
        "Keep this",
      );
    });

    const tabs: Options["tabs"] = [tab("Tasks"), tab("activity"), tab("Files")];
    const names = () =>
      screen.queryAllByRole("tab").map(({ textContent }) => textContent);

    it("are just a title as long as there is only one", async () => {
      renderPage();
      await userEvent.click(toggle());
      expect(screen.getByRole("heading", { name: "Activity" })).toBeVisible();
      expect(names()).toEqual([]);
      expect(screen.queryByRole("tabpanel")).toBeNull();
    });

    it("can be more, and show one at a time", async () => {
      renderPage({ tabs });
      await userEvent.click(toggle());
      expect(names()).toEqual(["Tasks", "activity", "Files"]);
      const content = () => screen.getByRole("tabpanel");
      expect(content()).toHaveTextContent("All about activity");
      await userEvent.click(screen.getByRole("tab", { name: "Tasks" }));
      expect(content()).toHaveTextContent("All about Tasks");
      expect(content()).toHaveAccessibleName("Tasks");
      expect(
        screen.getByRole("tab", { name: "Tasks", selected: true }),
      ).toHaveAttribute("aria-controls", content().id);

      // A turn of the conversation leads to its steps from everywhere.
      await click("Open r1");
      expect(content()).toHaveTextContent("All about activity");
    });

    it("keeps the selected tab across pages, not a turn or a temporary inspection", async () => {
      const first = renderPage({ tabs });
      await userEvent.click(toggle());
      await userEvent.click(screen.getByRole("tab", { name: "Tasks" }));
      await click("Open r1");
      expect(screen.getByRole("tabpanel")).toHaveAccessibleName("activity");
      first.close();

      const chat = renderPage({ current: "r2" });
      expect(screen.getByText("Turn r2")).toBeVisible();
      chat.close();
      const next = renderPage({ tabs });
      expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Tasks");
      await userEvent.click(screen.getByRole("tab", { name: "activity" }));
      next.close();

      renderPage({ tabs });
      expect(screen.getByRole("tabpanel")).toHaveAccessibleName("activity");
    });

    it("can be reached with the arrow keys", async () => {
      renderPage({ tabs });
      await userEvent.click(toggle());
      const isOpen = (name: string) => {
        const open = screen.getByRole("tab", { selected: true });
        expect(open).toHaveTextContent(name);
        expect(open).toHaveFocus();
      };
      await userEvent.click(screen.getByRole("tab", { name: "activity" }));
      await userEvent.keyboard("{ArrowRight}");
      isOpen("Files");
      await userEvent.keyboard("{ArrowRight}");
      isOpen("Tasks");
      await userEvent.keyboard("{ArrowLeft}");
      isOpen("Files");
    });
  });
});
