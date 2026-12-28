import { describe, expect, it } from "vitest";
import { connectUrl } from "../connect-url.js";

describe("connectUrl", () => {
  it.each([
    [
      "https://porta.example.com",
      "wss://porta.example.com/api/environments/connect",
    ],
    [
      "wss://porta.example.com/",
      "wss://porta.example.com/api/environments/connect",
    ],
    [
      "https://porta.example.com:8443/app",
      "wss://porta.example.com:8443/api/environments/connect",
    ],
    ["http://127.0.0.1:3170", "ws://127.0.0.1:3170/api/environments/connect"],
    ["ws://localhost:3170", "ws://localhost:3170/api/environments/connect"],
    ["http://[::1]:3170", "ws://[::1]:3170/api/environments/connect"],
    // Tailscale encrypts by itself.
    ["http://100.64.0.1", "ws://100.64.0.1/api/environments/connect"],
    ["http://100.127.255.254", "ws://100.127.255.254/api/environments/connect"],
    [
      "http://[fd7a:115c:a1e0::1]",
      "ws://[fd7a:115c:a1e0::1]/api/environments/connect",
    ],
  ])("turns %s into %s", (address, expected) => {
    expect(connectUrl(address).href).toBe(expected);
  });

  it("keeps a query that a gateway asks for", () => {
    expect(
      connectUrl("https://porta.example.com/?access_token=abc#top").href,
    ).toBe("wss://porta.example.com/api/environments/connect?access_token=abc");
  });

  it("needs a permission to send a token through a home network", () => {
    for (const address of [
      "http://192.168.1.20:3170",
      "http://10.0.0.2",
      "http://[fd00::2]:3170",
      "http://desktop.local:3170",
    ]) {
      expect(() => connectUrl(address)).toThrow(/PORTA_CONNECT_INSECURE=1/);
      expect(connectUrl(address, true).href).toBe(
        `${address.replace("http", "ws")}/api/environments/connect`,
      );
    }
  });

  it.each([
    "http://porta.example.com",
    "ws://203.0.113.7:3170",
    "ws://100.128.0.1",
    "ws://[2001:db8::1]",
    "ws://[fd7a:115c:a1e1::1]",
    "ws://0.0.0.0",
    // Names can lead anywhere, whatever they look like.
    "ws://fd-porta.example.com",
    "ws://10.0.0.2.example.com",
    "ws://127.0.0.1.example.com",
    "ws://localhost.example.com",
  ])("does not send a token to %s", (address) => {
    expect(() => connectUrl(address)).toThrow(/without encryption/);
  });

  it.each([
    "",
    "porta.example.com",
    "localhost:3170",
    "ftp://10.0.0.2",
    "https://",
  ])("explains the form of an address when it gets %j", (address) => {
    expect(() => connectUrl(address)).toThrow(/Use the form https:/);
  });
});
