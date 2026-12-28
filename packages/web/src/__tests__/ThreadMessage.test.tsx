import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { ThreadMessage } from "../components/thread/ThreadMessage";
import { agent, human, message } from "../test/threads";

const codex = agent("codex");
const question = message("m1", 5, { text: "Who drops the cache?" });

type Props = Partial<ComponentProps<typeof ThreadMessage>>;

const thread = (id: string, props: Props) => (
  <ThreadMessage
    threadId="th_1"
    message={message(id, 7)}
    author={human}
    isShared
    hiddenFrom={[]}
    automatic={false}
    onReply={() => {}}
    onShare={() => {}}
    {...props}
  />
);

describe("ThreadMessage", () => {
  it("leads to the message that it answers, and marks it there", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    render(
      <>
        {thread("m1", { message: question })}
        {thread("m2", { answers: { message: question, author: codex } })}
      </>,
    );

    await userEvent.click(
      screen.getByRole("button", { name: /^codex.*Who drops the cache\?$/ }),
    );

    const target = document.getElementById("m1")!;
    expect(scroll.mock.contexts).toEqual([target]);
    await vi.waitFor(() => expect(target).toHaveClass("turn", "found"));
    scroll.mockRestore();
  });

  it("leads nowhere when that message is not on the page", () => {
    const replyTo = { messageId: "m0", quote: "a cache" };
    render(thread("m2", { message: message("m2", 7, { replyTo }) }));

    expect(screen.getByText("a cache")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /a cache/ })).toBeNull();
  });
});
