import type { AppHarness } from "./appHarness";

type Page = Awaited<ReturnType<AppHarness["newPage"]>>;

const ENTRIES = `[...document.querySelectorAll(".chat-area .message")]`;

/**
 * Scrolls up until older messages load. Returns how many pixels that moved the
 * message at the top of the screen.
 */
export async function shiftWhileOlderLoad(page: Page): Promise<number> {
  const before = await page.count(".chat-area .message");
  // The entry itself is remembered: its place in the list changes.
  await page.evaluate(`(() => {
    document.querySelector(".chat-area").scrollTop = 150;
    window.portaRead = ${ENTRIES}.find(
      (entry) => entry.getBoundingClientRect().bottom > 100,
    );
    window.portaReadTop = window.portaRead.getBoundingClientRect().top;
  })()`);
  await page.waitFor(
    `${ENTRIES}.length > ${before} && !document.querySelector(".loading-older .loading-spinner")`,
    { description: "older messages" },
  );
  return page.evaluate<number>(
    `Math.abs(window.portaRead.getBoundingClientRect().top - window.portaReadTop)`,
  );
}
