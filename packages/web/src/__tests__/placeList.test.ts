import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placeList } from "../utils/placeList";

/** An element that stands there: left, top, width and height. */
function stand(
  parent: Element,
  [left, top, width, height]: number[],
  overflow = "visible",
) {
  const element = document.createElement("div");
  element.style.overflow = overflow;
  const right = left + width;
  const bottom = top + height;
  const box = { left, top, right, bottom, width, height };
  element.getBoundingClientRect = () => box as DOMRect;
  parent.append(element);
  return element;
}

/** Opens a list of this size at a button. What it says goes for the list. */
function place(button: Element, [width, height] = [200, 150]) {
  const list = stand(button, [0, 0, width, height]);
  placeList(list, button);
  const { top, bottom, left, right, maxHeight, maxWidth } = list.style;
  return {
    side: top === "100%" && bottom === "auto" ? "below" : "above",
    from: right === "0px" && left === "auto" ? "right" : "left",
    maxHeight,
    maxWidth,
  };
}
const at = (...box: number[]) => stand(document.body, box);

beforeEach(() => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  document.documentElement.style.overflow = "visible";
  document.body.style.overflow = "visible";
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("placeList", () => {
  it("puts a list below its button, from its left edge on", () => {
    expect(place(at(20, 100, 100, 24))).toEqual({
      side: "below",
      from: "left",
      maxHeight: `${844 - 124 - 8}px`,
      maxWidth: `${390 - 20 - 8}px`,
    });
  });

  it("goes up and to the left only where the list does not fit", () => {
    const button = at(280, 780, 80, 24);
    expect(place(button)).toEqual({
      side: "above",
      from: "right",
      maxHeight: `${780 - 8}px`,
      maxWidth: `${360 - 8}px`,
    });
    expect(place(button, [102, 32])).toMatchObject({
      side: "below",
      from: "left",
    });
  });

  it("takes the side with more room where neither has enough", () => {
    vi.stubGlobal("innerHeight", 300);
    const size: [number, number] = [500, 1_000];
    expect(place(at(20, 100, 100, 24), size)).toMatchObject({
      side: "below",
      from: "left",
    });
    expect(place(at(270, 160, 100, 24), size)).toMatchObject({
      side: "above",
      from: "right",
    });
  });

  // The keyboard covers the last 400px of the screen, and moves the page up.
  // Safari then measures from the top of the screen, and Chrome from where the
  // page began.
  describe.each(["Safari", "Chrome"])(
    "with the keyboard of a phone in %s",
    (browser) => {
      /** A button so far down the page, which has moved up. */
      function buttonAt(top: number, moved: number) {
        const start = browser === "Safari" ? -moved : 0;
        vi.stubGlobal("visualViewport", {
          offsetTop: moved,
          pageTop: moved,
          height: 844 - 400,
        });
        const { documentElement } = document;
        vi.spyOn(documentElement, "getBoundingClientRect").mockReturnValue({
          top: start,
        } as DOMRect);
        const page = stand(document.body, [0, start, 390, 844], "hidden");
        return stand(page, [20, start + top, 100, 32]);
      }

      it("has room for the list of a button at the end of the page", () => {
        expect(place(buttonAt(791, 400))).toMatchObject({
          side: "above",
          maxHeight: `${791 - 400 - 8}px`,
        });
      });

      it("ends a list that goes down where the keyboard begins", () => {
        expect(place(buttonAt(300, 200))).toMatchObject({
          side: "below",
          maxHeight: `${200 + 444 - 332 - 8}px`,
        });
      });
    },
  );

  it("stays inside of a window that would cut it off", () => {
    const frame = stand(document.body, [12, 200, 366, 400], "auto");
    expect(place(stand(frame, [32, 260, 150, 24]))).toMatchObject({
      maxHeight: `${600 - 284 - 8}px`,
      maxWidth: `${378 - 32 - 8}px`,
    });
  });
});
