import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Sidebar } from "../components/Sidebar";

const REASON = "API 401: Porta asks for its access token here.";

function show(conversations: Parameters<typeof Sidebar>[0]["conversations"]) {
  render(
    <Sidebar
      conversations={conversations}
      activeId={null}
      onSelect={vi.fn()}
      onNew={vi.fn()}
      onDelete={vi.fn()}
      onSettings={vi.fn()}
      loading={false}
      error={REASON}
      connected={false}
      isOpen
      onToggle={vi.fn()}
    />,
  );
}

it("says why there are no conversations", () => {
  show([]);
  expect(screen.getByRole("alert")).toHaveTextContent(REASON);
});

it("keeps the conversations it has when one request fails", () => {
  const summary = {
    summary: "Fix the reconnect test",
    stepCount: 1,
    lastModifiedTime: new Date().toISOString(),
    trajectoryId: "t-1",
    status: "CASCADE_RUN_STATUS_IDLE",
  } as Parameters<typeof show>[0][number]["summary"];
  show([{ id: "c-1", summary }]);
  expect(screen.getByText("Fix the reconnect test")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});
