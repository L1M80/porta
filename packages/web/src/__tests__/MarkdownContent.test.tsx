import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MarkdownContent } from "../components/MarkdownContent";

const code = (text: string) => `\`\`\`html\n${text}\n\`\`\``;

describe("MarkdownContent", () => {
  it("copies code as it was written, without a line break at its end", async () => {
    const user = userEvent.setup();
    render(
      <MarkdownContent text={`Try this:\n\n${code("<b>a &amp; b</b>")}`} />,
    );

    await user.click(screen.getByRole("button", { name: "Copy code" }));

    expect(await navigator.clipboard.readText()).toBe("<b>a &amp; b</b>");
  });

  it("goes on counting after code that belongs to a step", () => {
    render(
      <MarkdownContent
        text={"3. Install:\n   ```sh\n   pnpm install\n   ```\n4. Start **it**"}
      />,
    );

    const [list, ...others] = screen.getAllByRole("list");
    expect(others).toEqual([]);
    expect(list).toHaveAttribute("start", "3");
    expect(list.children).toHaveLength(2);
    expect(list.children[0].querySelector("pre")).toHaveTextContent(
      "pnpm install",
    );
    expect(list.children[1].innerHTML).toContain("<strong>it</strong>");
    expect(screen.getByRole("button")).toHaveAccessibleName("Copy code");
  });

  it("shows code within a quote and within a list of points", () => {
    render(
      <MarkdownContent
        text={`> Look:\n>\n> ${"```"}\n> a\n> ${"```"}\n\n- b`}
      />,
    );

    expect(document.querySelector("blockquote pre")).toHaveTextContent("a");
    expect(document.querySelector("ul li")).toHaveTextContent("b");
  });

  // The browser forgets a selection when the text in it is written anew.
  it("leaves in place what stands above a block that grows", () => {
    const beginning = `First\n\n${code("one")}\n\n`;
    const { rerender } = render(<MarkdownContent text={`${beginning}Seco`} />);
    const first = screen.getByText("First");
    const block = screen.getByText("one");

    rerender(<MarkdownContent text={`${beginning}Second\n\n${code("two")}`} />);

    expect(screen.getByText("two")).toBeInTheDocument();
    expect(screen.getByText("First")).toBe(first);
    expect(screen.getByText("one")).toBe(block);
  });
});
