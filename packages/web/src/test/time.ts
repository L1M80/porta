import { vi } from "vitest";

const now = performance.now.bind(performance);
let passed = 0;

/** Two answers in a row would look like a double tap. */
export function aSecondLater(): void {
  passed += 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now() + passed);
}
