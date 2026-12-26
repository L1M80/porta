import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  buildRecoverableStepDelta,
  createConversationSocket,
  getActivePollFetchOffset,
  readConversationRequest,
  shouldActivateIdlePolling,
} from "../ws.js";
import { handleUpgrades, refuseOtherPages } from "../upgrade.js";

describe("WS step recovery", () => {
  it("skips overlap before a known poison offset", () => {
    const delta = buildRecoverableStepDelta(
      105,
      0,
      101,
      "Language Server: step exceeds 4MB protobuf limit",
    );

    expect(delta.steps).toHaveLength(0);
    expect(delta.nextEndOffset).toBe(105);
    expect(delta.nextMinFetchOffset).toBe(101);
    expect(getActivePollFetchOffset(105, delta.nextMinFetchOffset, true)).toBe(
      101,
    );
  });

  it("emits placeholders only for unseen bad steps", () => {
    const delta = buildRecoverableStepDelta(
      100,
      0,
      101,
      "Language Server: step exceeds 4MB protobuf limit",
    );

    expect(delta.offset).toBe(100);
    expect(delta.steps).toHaveLength(1);
    expect(delta.steps[0].userInput?.items?.[0]?.text).toContain("4MB");
    expect(delta.nextEndOffset).toBe(101);
    expect(delta.nextMinFetchOffset).toBe(101);
    expect(delta.grew).toBe(true);
  });

  it("honors the poison floor even when no overlap is requested", () => {
    expect(getActivePollFetchOffset(10, 14, false)).toBe(14);
  });

  it("activates idle polling when an external run is active", () => {
    expect(shouldActivateIdlePolling(12, "CASCADE_RUN_STATUS_RUNNING", 12)).toBe(
      true,
    );
  });

  it("activates idle polling when externally-added steps appear", () => {
    expect(shouldActivateIdlePolling(12, "CASCADE_RUN_STATUS_IDLE", 13)).toBe(
      true,
    );
  });

  it("stays idle when no external progress is visible", () => {
    expect(shouldActivateIdlePolling(12, "CASCADE_RUN_STATUS_IDLE", 12)).toBe(
      false,
    );
  });
});

describe("a request for the WebSocket of a conversation", () => {
  it("names the conversation", () => {
    const url = "/api/conversations/abc123/ws";
    expect(readConversationRequest({ url, headers: {} })).toEqual({
      cascadeId: "abc123",
    });
  });

  it("keeps the selected target", () => {
    const url = "/api/conversations/abc123/ws?targetApp=antigravity-ide";
    expect(readConversationRequest({ url, headers: {} })).toEqual({
      cascadeId: "abc123",
      targetApp: "antigravity-ide",
    });
  });

  it("has a path of its own", () => {
    const url = "/api/conversations/abc123/stream";
    expect(readConversationRequest({ url, headers: {} })).toBeUndefined();
  });
});

describe("a refused WS upgrade", () => {
  const PATH = "/api/conversations/c-1/ws";
  const EVIL = "https://evil.example";
  const handlers = () => [
    refuseOtherPages(({ origin }) => origin !== EVIL),
    createConversationSocket(),
  ];

  it("lets go of a client that does not hang up", async () => {
    const server = createServer();
    handleUpgrades(server, handlers());
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    try {
      socket.write(
        `GET ${PATH} HTTP/1.1\r\nHost: porta\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nOrigin: ${EVIL}\r\n\r\n`,
      );
      const [answer] = await once(socket, "data");
      expect(String(answer)).toContain("403 Forbidden");

      await vi.waitFor(async () => {
        const connections = await new Promise((resolve) =>
          server.getConnections((_error, count) => resolve(count)),
        );
        expect(connections).toBe(0);
      });
    } finally {
      socket.destroy();
      server.close();
    }
  });

  it("survives a client that resets the connection", () => {
    const httpServer = new EventEmitter();
    handleUpgrades(httpServer, handlers());
    const socket = new PassThrough();
    httpServer.emit(
      "upgrade",
      { url: PATH, headers: { origin: EVIL } },
      socket,
      Buffer.alloc(0),
    );

    // Without a listener, this event would throw.
    socket.emit("error", new Error("write ECONNRESET"));
    expect(String(socket.read())).toContain("403 Forbidden");
  });

  it("does not take the server along when it cannot be read", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const httpServer = new EventEmitter();
    handleUpgrades(httpServer, [
      () => {
        throw new TypeError("Invalid URL");
      },
    ]);
    const socket = new PassThrough();
    const request = { url: PATH, headers: {} };
    httpServer.emit("upgrade", request, socket, Buffer.alloc(0));

    expect(socket.destroyed).toBe(true);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});
