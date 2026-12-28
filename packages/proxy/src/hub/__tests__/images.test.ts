/** Pictures in shared threads: who gets to see them, and which ones Porta takes. */

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterError, type RunRequest } from "../../adapters/types.js";
import type { Attachment, Message } from "../../contract/index.js";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { picture, upload } from "../../testing/pictures.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

const CODEX = { environmentId: "local", adapterId: "codex" };
const CLAUDE = { environmentId: "local", adapterId: "claude" };

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  ({ hub } = await lab.start({ local: [codex, claude] }));
});

afterEach(() => {
  vi.restoreAllMocks();
  lab.dispose();
});

async function threadWith(
  ...agents: (typeof CODEX)[]
): Promise<ThreadUnderTest> {
  const { thread } = await hub.create({ agents });
  return new ThreadUnderTest(hub, thread.id);
}

/** What an agent was shown, as the bytes that the human sent. */
const seen = ({ images = [] }: RunRequest): Buffer[] =>
  images.map(({ data }) => Buffer.from(data, "base64"));

const stored = (thread: ThreadUnderTest, message: Message): Buffer[] =>
  message.images!.map(({ id }) => hub.image(thread.id, id).data);

describe("a message with pictures", () => {
  it("reaches the agent with its pictures, in the same order", async () => {
    const thread = await threadWith(CODEX);
    const [first, second] = [
      picture("first"),
      picture("second", { type: "jpg" }),
    ];
    await thread.ask("What changed?", { images: upload(first, second) });
    expect(codex.started[0]).toMatchObject({
      prompt: "What changed?",
      images: [{ mimeType: "image/png" }, { mimeType: "image/jpeg" }],
    });
    expect(seen(codex.started[0])).toEqual([first, second]);
  });

  it("can do without words", async () => {
    const thread = await threadWith(CODEX);
    codex.script = () => "A cat.";
    await thread.ask("", { images: upload(picture("cat")) });
    expect(thread.transcript).toEqual(["You: ", "Codex: A cat."]);
    expect(codex.started[0].prompt).toBe("");
    expect(seen(codex.started[0])).toEqual([picture("cat")]);
    expect(() => thread.post(" ")).toThrow("Write a message first.");
    expect(() => thread.post(" ", { images: [] })).toThrow(
      "Write a message first.",
    );
  });

  it("can start a thread", async () => {
    const message = {
      text: "",
      clientMessageId: randomUUID(),
      images: upload(picture("plan")),
    };
    codex.script = () => gate().opened.then(() => "");
    const { thread } = await hub.create({ agents: [CODEX], message });
    expect(thread).toMatchObject({
      title: "New thread",
      lastMessage: { preview: "Picture" },
    });
  });

  it("is still there after a restart", async () => {
    const thread = await threadWith(CODEX);
    await thread.ask("Look.", { images: upload(picture("plan")) });
    hub.stop();
    ({ hub } = await lab.start({ local: [codex, claude] }));
    const [message] = hub.snapshot(thread.id, 100).messages;
    expect(message.images).toMatchObject([
      { mimeType: "image/png", bytes: 100 },
    ]);
    expect(stored(thread, message)).toEqual([picture("plan")]);
  });

  it("is stored once, however often the client sends it", async () => {
    const thread = await threadWith(CODEX);
    const request = {
      clientMessageId: randomUUID(),
      images: upload(picture("plan")),
    };
    const first = thread.post("Look.", request);
    expect(thread.post("Look.", request)).toEqual(first);
    // The same picture in another message needs no second copy either.
    const again = thread.post("Again.", { images: upload(picture("plan")) });
    expect(again.images).toEqual(first.images);
    const folder = join(lab.folder, "threads", thread.id, "images");
    expect(readdirSync(folder)).toEqual([first.images![0].id]);
    await thread.settled();
  });

  it("disappears with its thread", async () => {
    const thread = await threadWith(CODEX);
    const { images } = thread.post("Look.", {
      images: upload(picture("plan")),
    });
    hub.delete(thread.id);
    expect(readdirSync(join(lab.folder, "threads"))).toEqual([]);
    expect(() => hub.image(thread.id, images![0].id)).toThrow("thread");
  });

  it("is asked again with its pictures", async () => {
    const thread = await threadWith(CODEX);
    codex.script = () => {
      throw new Error("Overloaded.");
    };
    await thread.ask("Look.", { images: upload(picture("plan")) });
    codex.script = () => "A plan.";
    hub.retryRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(codex.started.map(seen)).toEqual([
      [picture("plan")],
      [picture("plan")],
    ]);
  });
});

describe("pictures among several agents", () => {
  it("shows them to whoever may see the message", async () => {
    const thread = await threadWith(CODEX, CLAUDE);
    await thread.ask("@codex What is this?", {
      images: upload(picture("plan")),
    });
    expect(claude.started).toEqual([]);
    await thread.ask("@claude And what do you think?");
    expect(claude.started.map(seen)).toEqual([[picture("plan")]]);
    expect(claude.prompts[0]).toMatch(
      /Message 1 from the user to Codex \(agent, @codex\), with picture 1:\n@codex What is this\?/,
    );
    // Once is enough.
    await thread.ask("@claude Anything else?");
    expect(claude.started[1].images ?? []).toEqual([]);
  });

  it("keeps them from an agent that the human did not show them to", async () => {
    const thread = await threadWith(CODEX);
    await thread.ask("A secret.", { images: upload(picture("secret")) });
    await thread.ask("A plan.", { images: upload(picture("plan")) });
    await hub.invite(thread.id, {
      ...CLAUDE,
      share: {
        mode: "selected",
        messageIds: [thread.message("A plan.").id],
      },
    });
    await thread.ask("@claude Go on.");
    expect(claude.started.map(seen)).toEqual([[picture("plan")]]);
    hub.share(thread.id, thread.participant("claude"), [
      thread.message("A secret.").id,
    ]);
    await thread.ask("@claude Now this.");
    expect(seen(claude.started[1])).toEqual([picture("secret")]);
  });

  it("passes on as many as an agent can take, the asked ones first", async () => {
    const thread = await threadWith(CODEX, CLAUDE);
    const size = 1024 * 1024;
    const post = (name: string) =>
      thread.ask(`Picture ${name}.`, {
        to: [],
        images: upload(picture(name, { size })),
      });
    await post("one");
    await post("two");
    await post("three");
    await thread.ask("@claude Compare them with this.", {
      images: upload(picture("four", { size })),
    });
    const taken = ["three", "four"].map((name) => picture(name, { size }));
    // Comparing so many bytes with toEqual takes seconds.
    expect(
      Buffer.concat(seen(claude.started[0])).equals(Buffer.concat(taken)),
    ).toBe(true);
    expect(claude.prompts[0]).toMatch(
      /Message 1 from the user, with a picture that did not fit:\nPicture one\./,
    );
    expect(claude.prompts[0]).toMatch(
      /Message 4 from the user to you, with picture 2:/,
    );
    expect(thread.runs[0].notice).toBe(
      "2 older pictures did not fit into the request.",
    );
  });

  it("goes on without a picture whose file is gone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const thread = await threadWith(CODEX, CLAUDE);
    const { images } = thread.post("The old one.", {
      to: [],
      images: upload(picture("old"), picture("older")),
    });
    thread.post("The new one.", { to: [], images: upload(picture("new")) });
    rmSync(join(lab.folder, "threads", thread.id, "images", images![0].id));
    await thread.ask("@claude Which is better?");
    expect(thread.runs).toMatchObject([
      {
        status: "completed",
        notice: "Porta has lost 1 picture, so Claude Code did not get it.",
      },
    ]);
    const [request] = claude.started;
    expect(seen(request)).toEqual([picture("older"), picture("new")]);
    expect(request.context).toMatch(
      /with picture 1, and a picture that Porta does not have:\nThe old one\./,
    );
    expect(request.context).toMatch(/with picture 2:\nThe new one\./);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("1 picture"));
    expect(() => hub.image(thread.id, images![0].id)).toThrow(
      "Porta could not find this picture.",
    );
  });

  it("tells an agent that is alone about it as well", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const thread = await threadWith(CODEX);
    const lose = (text: string, ...names: string[]) => {
      const { images } = thread.post(text, {
        to: [],
        images: upload(...names.map((name) => picture(name))),
      });
      for (const { id } of images!) {
        rmSync(join(lab.folder, "threads", thread.id, "images", id));
      }
    };
    lose("The old one.", "old");
    // There would be nothing left of this message otherwise.
    lose("", "older", "oldest");
    await thread.ask("Which is better?");
    expect(codex.started[0].prompt).toBe(
      [
        "The old one.",
        "[Porta has lost a picture of this message.]",
        "[Porta has lost 2 pictures of this message.]",
        "Which is better?",
      ].join("\n\n"),
    );
    expect(codex.started[0].images).toBeUndefined();
    expect(thread.runs[0].notice).toBe(
      "Porta has lost 3 pictures, so Codex did not get them.",
    );
  });
});

describe("a lost picture", () => {
  const lose = (thread: ThreadUnderTest) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const folder = join(lab.folder, "threads", thread.id, "images");
    for (const id of readdirSync(folder)) rmSync(join(folder, id));
  };

  it("is no news with a later question, when the first one failed", async () => {
    const thread = await threadWith(CODEX);
    codex.onStart = () => {
      throw new AdapterError("agent_error", "Codex is not logged in.");
    };
    await thread.ask("What is this?", { images: upload(picture("cat")) });
    codex.onStart = () => {};
    lose(thread);
    await thread.ask("What is 2 + 2?");
    expect(thread.runs.at(-1)!.notice).toBeUndefined();
  });

  it("is no news either when the agent did not get the question at all", async () => {
    const thread = await threadWith(CODEX);
    codex.onStart = () => {
      throw new AdapterError("session_busy", "Codex is busy.");
    };
    thread.post("What is this?", { to: [], images: upload(picture("cat")) });
    lose(thread);
    thread.post("What is 2 + 2?");
    await thread.waitFor(() => expect(thread.runs[0].hint).toBeDefined());
    await hub.cancelRun(thread.id, thread.runs[0].id);
    expect(thread.runs).toMatchObject([{ status: "canceled" }]);
    expect(thread.runs[0].notice).toBeUndefined();
  });

  it("counts once, however many messages show it", async () => {
    const thread = await threadWith(CODEX, CLAUDE);
    for (const text of ["What is this?", "And this?"])
      thread.post(text, { to: [], images: upload(picture("cat")) });
    lose(thread);
    await thread.ask("@codex What do you see?");
    expect(thread.runs.at(-1)!.notice).toBe(
      "Porta has lost 1 picture, so Codex did not get it.",
    );
  });
});

describe("a session that has pictures", () => {
  const SESSION = { ...CODEX, nativeSessionId: "s-1" };
  const drawing: Attachment = {
    mimeType: "image/svg+xml",
    data: Buffer.from("<svg></svg>").toString("base64"),
  };

  const readsOfPictures = () =>
    vi
      .mocked(codex.readSession)
      .mock.calls.filter(([, { withImages }]) => withImages);

  beforeEach(() => {
    vi.spyOn(codex, "readSession");
  });

  it("brings them into the thread", async () => {
    codex.addSession({
      id: "s-1",
      turns: [
        {
          prompt: "What is this?",
          images: upload(picture("cat", { type: "webp" })),
          answer: "A cat.",
        },
        {
          prompt: "",
          images: upload(picture("dog"), picture("bird")),
          answer: "A dog and a bird.",
        },
      ],
    });
    const thread = await threadWith(SESSION);
    expect(thread.transcript).toEqual([
      "You: What is this?",
      "Codex: A cat.",
      "You: ",
      "Codex: A dog and a bird.",
    ]);
    const [first, , second] = thread.snapshot.messages;
    expect(first.images).toMatchObject([{ mimeType: "image/webp" }]);
    expect(stored(thread, first)).toEqual([picture("cat", { type: "webp" })]);
    expect(stored(thread, second)).toEqual([picture("dog"), picture("bird")]);
    // The agent has them already.
    await thread.ask("And together?");
    expect(codex.started[0].images).toBeUndefined();
  });

  it("does not look for pictures where there are none", async () => {
    codex.addSession({ id: "s-1", turns: [{ prompt: "Hi.", answer: "Hey." }] });
    const thread = await threadWith(SESSION);
    codex.addTurn("s-1", "And now?", "Fine.");
    await hub.refresh(thread.id);
    expect(thread.transcript).toHaveLength(4);
    expect(readsOfPictures()).toEqual([]);
  });

  it("brings in the pictures of later turns, once", async () => {
    codex.addSession({ id: "s-1", turns: [{ prompt: "Hi.", answer: "Hey." }] });
    const thread = await threadWith(SESSION);
    codex.addTurn("s-1", "Look.", "A plan.", upload(picture("plan")));
    await hub.refresh(thread.id);
    const [, , message] = thread.snapshot.messages;
    expect(message.text).toBe("Look.");
    expect(stored(thread, message)).toEqual([picture("plan")]);

    codex.addTurn("s-1", "Thanks.", "You are welcome.");
    await hub.refresh(thread.id);
    expect(thread.transcript).toHaveLength(6);
    expect(thread.snapshot.messages[2]).toEqual(message);
    expect(readsOfPictures()).toHaveLength(1);
  });

  it("says how many it could not copy", async () => {
    codex.addSession({
      id: "s-1",
      turns: [
        {
          prompt: "Compare them.",
          images: [drawing, ...upload(picture("plan"))],
          missingImages: 1,
          answer: "They differ.",
        },
      ],
    });
    const thread = await threadWith(SESSION);
    const [message] = thread.snapshot.messages;
    expect(message.missingImages).toBe(2);
    expect(stored(thread, message)).toEqual([picture("plan")]);

    await hub.invite(thread.id, { ...CLAUDE, share: { mode: "all" } });
    await thread.ask("@claude Do you agree?");
    expect(claude.started.map(seen)).toEqual([[picture("plan")]]);
    expect(claude.prompts[0]).toMatch(
      /Message 1 from the user to Codex \(agent, @codex\), with picture 1, and 2 pictures that Porta does not have:\nCompare them\./,
    );
  });

  it("cannot fill the disk with them", async () => {
    const images = upload(picture("plan"));
    codex.addSession({
      id: "s-1",
      turns: [{ prompt: "Look.", images, answer: "A plan." }],
    });
    const { id } = await threadWith(SESSION);
    hub.stop();
    // As if there had been far more of them than a test should make.
    const file = join(lab.folder, "threads", id, "events.jsonl");
    const before = readFileSync(file, "utf8");
    const after = before.replace(/"bytes":\d+/, `"bytes":${2 * 1024 ** 3}`);
    expect(after).not.toBe(before);
    writeFileSync(file, after);

    ({ hub } = await lab.start({ local: [codex, claude] }));
    codex.addTurn("s-1", "And this?", "A map.", upload(picture("map")));
    await hub.refresh(id);
    const thread = new ThreadUnderTest(hub, id);
    const [, , message] = thread.snapshot.messages;
    expect(message).toMatchObject({ text: "And this?", missingImages: 1 });
    expect(message.images).toBeUndefined();
    expect(thread.transcript.at(-1)).toBe("Codex: A map.");
  });

  it("opens without them when they cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    codex.addSession({
      id: "s-1",
      turns: [
        { prompt: "", images: upload(picture("cat")), answer: "A cat." },
        { prompt: "What is this?", missingImages: 1, answer: "I cannot say." },
      ],
    });
    vi.mocked(codex.readSession).mockImplementation(async (id, options) => {
      if (options.withImages) throw new Error("That is too much.");
      return ScriptedAdapter.prototype.readSession.call(codex, id, options);
    });
    const thread = await threadWith(SESSION);
    expect(thread.transcript).toEqual([
      "You: ",
      "Codex: A cat.",
      "You: What is this?",
      "Codex: I cannot say.",
    ]);
    const [first, , second] = thread.snapshot.messages;
    expect([first.missingImages, second.missingImages]).toEqual([1, 1]);
    expect(first.images).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("That is too much."),
    );
  });

  it("shows only those of the human's own question when it was a shared thread", async () => {
    const shared = await threadWith(CODEX, CLAUDE);
    await shared.ask("@codex Look.", { images: upload(picture("sketch")) });
    await shared.ask("@claude And this?", {
      images: upload(picture("plan"), picture("map")),
    });
    expect(seen(claude.started[0])).toHaveLength(3);
    const [, , { agent }] = shared.snapshot.thread.participants;
    hub.delete(shared.id);

    const thread = await threadWith({
      ...CLAUDE,
      nativeSessionId: agent!.nativeSessionId!,
    } as typeof CLAUDE);
    const [message] = thread.snapshot.messages;
    expect(message.text).toBe("@claude And this?");
    expect(stored(thread, message)).toEqual([picture("plan"), picture("map")]);
    expect(message.missingImages).toBeUndefined();
  });
});

describe("pictures that Porta does not take", () => {
  it.each([
    ["words", [Buffer.from("no picture at all")], "PNG, JPEG, GIF and WebP"],
    ["a drawing", [Buffer.from("<svg></svg>")], "PNG, JPEG, GIF and WebP"],
    ["nothing", [Buffer.alloc(0)], "PNG, JPEG, GIF and WebP"],
    ["six", "abcdef".split("").map((name) => picture(name)), "at most 5"],
    [
      "too much",
      ["a", "b", "c"].map((name) => picture(name, { size: 1024 * 1024 })),
      "at most 2.5 MB",
    ],
  ])("refuses %s", async (_case, pictures, reason) => {
    const thread = await threadWith(CODEX);
    const images = upload(...pictures);
    expect(() => thread.post("Look.", { images })).toThrow(reason);
    expect(thread.transcript).toEqual([]);
    const message = { text: "Look.", clientMessageId: randomUUID(), images };
    await expect(hub.create({ agents: [CODEX], message })).rejects.toThrow(
      reason,
    );
    expect(hub.list()).toHaveLength(1);
  });

  it("does not look outside the pictures of a thread", async () => {
    const thread = await threadWith(CODEX);
    thread.post("Look.", { images: upload(picture("plan")) });
    for (const id of ["../events.jsonl", "events.jsonl", "", "a.png"]) {
      expect(() => hub.image(thread.id, id)).toThrow(
        "Porta could not find this picture.",
      );
    }
    await thread.settled();
  });
});
