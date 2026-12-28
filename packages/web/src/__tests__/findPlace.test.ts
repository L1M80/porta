import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findPlace } from "../utils/findPlace";

/** An element that stands there: left, top, width and height. */
function stand(
  parent: Element,
  [left, top, width, height]: number[],
  overflow = "visible",
) {
  const element = document.createElement("div");
  element.style.overflow = overflow;
  const box = { left, top, right: left + width, bottom: top + height };
  element.getBoundingClientRect = () => box as DOMRect;
  parent.append(element);
  return element;
}
const at = (...box: number[]) => findPlace(stand(document.body, box));

beforeEach(() => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  document.documentElement.style.overflow = "visible";
  document.body.style.overflow = "visible";
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("findPlace", () => {
  it("puts a list below its button, from its left edge on", () => {
    expect(at(20, 100, 100, 24)).toEqual({
      top: "100%",
      left: 0,
      maxHeight: 844 - 124 - 8,
      maxWidth: 390 - 20 - 8,
    });
  });

  it("goes up and to the left where a button is at the edge", () => {
    expect(at(280, 800, 80, 24)).toEqual({
      bottom: "100%",
      right: 0,
      maxHeight: 800 - 8,
      maxWidth: 360 - 8,
    });
  });

  it("has room for long descriptions beside a button near the edge", () => {
    vi.stubGlobal("innerWidth", 1200);
    expect(at(800, 100, 180, 26)).toMatchObject({ left: 0 });
    expect(at(860, 100, 180, 26)).toMatchObject({ right: 0 });
  });

  it("takes the side with more room where neither has enough", () => {
    vi.stubGlobal("innerHeight", 300);
    expect(at(20, 100, 100, 24)).toMatchObject({ top: "100%" });
    expect(at(20, 160, 100, 24)).toMatchObject({ bottom: "100%" });
  });

  it("stays above the keyboard of a phone", () => {
    vi.stubGlobal("visualViewport", { offsetTop: 40, height: 450 });
    expect(at(20, 420, 100, 24)).toMatchObject({
      bottom: "100%",
      maxHeight: 420 - 40 - 8,
    });
  });

  it("stays inside of a window that would cut it off", () => {
    const frame = stand(document.body, [12, 200, 366, 400], "auto");
    expect(findPlace(stand(frame, [32, 260, 150, 24]))).toEqual({
      top: "100%",
      left: 0,
      maxHeight: 600 - 284 - 8,
      maxWidth: 378 - 32 - 8,
    });
  });
});
