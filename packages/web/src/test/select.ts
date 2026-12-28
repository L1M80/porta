import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** The button of a drop-down list. It shows what is chosen. */
export const list = (name: string, place = document.body) =>
  within(place).getByRole("combobox", { name });

/** What the open list offers, in its order. */
export const offered = () =>
  screen.getAllByRole("option").map(({ textContent }) => textContent);

/** Opens a list and takes an option: by its label, or by all that it says. */
export async function choose(
  name: string,
  text: string,
  place?: HTMLElement,
): Promise<void> {
  await userEvent.click(list(name, place));
  const option = screen
    .getAllByRole("option")
    .find(({ firstChild, textContent }) =>
      [firstChild?.textContent, textContent].includes(text),
    );
  if (!option) throw new Error(`"${text}" is not in the list "${name}".`);
  await userEvent.click(option);
}
