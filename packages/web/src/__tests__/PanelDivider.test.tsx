import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PanelDivider } from "../components/PanelDivider";

/** A 350px panel in a 1200px host. No layout pass between keystrokes. */
function mount(panel: "sidebar" | "work-panel") {
  const host = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(host, "clientWidth", { value: 1200 });
  render(
    <>
      <aside
        id={panel}
        ref={(node) => {
          if (node)
            node.getBoundingClientRect = () => ({ width: 350 }) as DOMRect;
        }}
      />
      <PanelDivider panel={panel} />
    </>,
    { container: host },
  );
  const divider = screen.getByRole("separator");
  const pane = screen.getByRole("complementary");

  return {
    divider,
    saved: () => localStorage.getItem("porta:width:" + panel),
    applied: () => pane.style.getPropertyValue("--panel-width"),
  };
}

afterEach(() => {
  localStorage.clear();
});

it.each([
  ["sidebar", "ArrowLeft", 334],
  ["sidebar", "ArrowRight", 366],
  ["sidebar", "Home", 200],
  ["sidebar", "End", 400],
  ["work-panel", "ArrowLeft", 366],
  ["work-panel", "ArrowRight", 334],
  ["work-panel", "Home", 304],
  ["work-panel", "End", 780],
] as const)("%s: %s saves and applies %ipx", (panel, key, px) => {
  const { divider, saved, applied } = mount(panel);

  fireEvent.keyDown(divider, { key });

  expect(saved()).toBe(String(px));
  expect(applied()).toBe(px + "px");
});

it("applies each arrow step even before the browser reports the new size", () => {
  const { divider, saved, applied } = mount("work-panel");
  fireEvent.keyDown(divider, { key: "ArrowLeft" });
  fireEvent.keyDown(divider, { key: "ArrowLeft" });
  expect(applied()).toBe("382px");
  expect(saved()).toBe("382");
});

it.each(["sidebar", "work-panel"] as const)(
  "%s: double click and Enter clear the saved width",
  (panel) => {
    localStorage.setItem("porta:width:" + panel, "360");
    const { divider, saved, applied } = mount(panel);
    expect(applied()).toBe("360px");

    fireEvent.doubleClick(divider);
    expect(saved()).toBeNull();
    expect(applied()).toBe("");

    fireEvent.keyDown(divider, { key: "Home" });
    fireEvent.keyDown(divider, { key: "Enter" });
    expect(saved()).toBeNull();
    expect(applied()).toBe("");
  },
);
