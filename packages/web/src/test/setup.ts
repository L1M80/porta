import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// What jsdom lacks. The tests of the servers run without it.
if (typeof window !== "undefined") {
  const focusedBefore = new WeakMap<HTMLDialogElement, Element | null>();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
    focusedBefore.set(this, document.activeElement);
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    if (!this.open) return;
    this.open = false;
    (focusedBefore.get(this) as HTMLElement | null)?.focus();
    setTimeout(() => this.dispatchEvent(new Event("close")));
  };
  // Nothing behind an open window can have the focus.
  document.addEventListener("focusin", ({ target }) => {
    const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
    const element = target as HTMLElement;
    if (dialog && !dialog.contains(element)) element.blur();
  });
  // Newer browsers return a promise from it.
  Element.prototype.scrollIntoView ??= () => Promise.resolve() as never;
}

afterEach(() => {
  cleanup();
});
