/** Call it when the human scrolls: a phone needs the room of its keyboard. */
export function hideKeyboard(): void {
  const field = document.activeElement;
  if (
    field instanceof HTMLTextAreaElement ||
    field instanceof HTMLInputElement
  ) {
    field.blur();
  }
}
