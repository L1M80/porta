import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MarkdownContent } from "../components/MarkdownContent";

const code = (text: string) => `\`\`\`html\n${text}\n\`\`\``;

describe("MarkdownContent", () => {
  const formulas = () =>
    [...document.querySelectorAll("math annotation")].map((m) =>
      m.textContent.trim(),
    );

  it("typesets inline expressions in prose before Markdown can change the TeX", async () => {
    render(
      <MarkdownContent
        text={"確率は&#x20;$p(R,P)$です。\\(x_1 * x_2 < a * b\\) と **$y^2$**"}
      />,
    );
    await waitFor(() =>
      expect(formulas()).toEqual(["p(R,P)", "x_1 * x_2 < a * b", "y^2"]),
    );
    expect(document.querySelector("strong math")).not.toBeNull();
    expect(document.querySelector(".katex-display, em")).toBeNull();
  });

  it("keeps display math together across lines, lists and Markdown breaks", async () => {
    const sum = "\\sum_{i=0}^n x_i";
    const expression = "a\n- b\n= c";
    render(
      <MarkdownContent
        text={
          "Result:\n$$\n" +
          expression +
          "\n$$\nNext:\n\\[" +
          sum +
          "\\]\n\n- $$x^2$$"
        }
      />,
    );
    await waitFor(() => expect(formulas()).toEqual([expression, sum, "x^2"]));
    expect(document.querySelectorAll(".katex-display")).toHaveLength(3);
    expect(document.querySelectorAll("li")).toHaveLength(1);
  });

  it("leaves prices, escaped dollars, links and code intact", async () => {
    render(
      <MarkdownContent
        text={
          "$5 and $10; $5–$10; \\$x\\$; " +
          "[ref](https://example.com/$x$) ![chart $x$](file:///chart.png) " +
          "`$a$`\n\n" +
          code("$$b$$") +
          "\n\n$\\text{Cost: }\\$5$"
        }
      />,
    );
    await waitFor(() => expect(formulas()).toEqual(["\\text{Cost: }\\$5"]));
    expect(document.body).toHaveTextContent("$5 and $10; $5–$10; $x$;");
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "https://example.com/$x$",
    );
    expect(screen.getByRole("img")).toHaveAttribute("alt", "chart $x$");
    expect(document.querySelector("code")).toHaveTextContent("$a$");
    expect(document.querySelector("pre")).toHaveTextContent("$$b$$");
  });

  it("keeps invalid math readable and only replaces a streamed expression once it closes", async () => {
    const broken = "$\\frac{<img src=x>}$";
    const start = broken + " then $\\sqrt{2}";
    const { rerender } = render(<MarkdownContent text={start} />);
    expect(document.body).toHaveTextContent(start);
    rerender(<MarkdownContent text={start + "$"} />);
    await waitFor(() => expect(formulas()).toEqual(["\\sqrt{2}"]));
    expect(document.body).toHaveTextContent(broken);
    expect(document.querySelector("img")).toBeNull();
  });

  it.each(["$$x$", "\\(x", "\\[x", "$HOME/$USER"])(
    "leaves %s as text",
    (text) => {
      const { container } = render(<MarkdownContent text={text} />);
      expect(container.textContent).toBe(text);
      expect(container.querySelector("[data-math]")).toBeNull();
    },
  );

  it("never follows TeX instructions to load remote content or insert HTML", async () => {
    const url = "https://example.com/x";
    render(
      <MarkdownContent
        text={
          "$\\includegraphics{" +
          url +
          "}$ $\\href{" +
          url +
          "}{x}$ $\\htmlId{external}{x}$ $x$"
        }
      />,
    );
    await waitFor(() => expect(formulas()).toContain("x"));
    expect(document.querySelector("img, a, #external")).toBeNull();
  });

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
