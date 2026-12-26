/**
 * Stands in for `codex app-server`, so tests need neither Codex nor a network.
 *
 * It speaks the protocol of codex-cli 0.177 over standard input and output, or
 * serves several clients with `--listen unix://PATH` like the shared server.
 * Its processes work on the same sessions, so everything is a file in
 * FAKE_CODEX_DIR:
 *
 * - `next/`: what to do with the next prompts, one file each, in name order.
 *   Either a behavior from behavior.ts or `{ kind: "script", steps }`.
 * - `sessions/`: one file per session. Its last line is the current state, with
 *   `legacy` for one that an older version made.
 * - `locks/`: which process may write to a session.
 * - `account.json`: what `account/read` returns if nobody has signed in with
 *   OpenAI. Empty for a version that does not know this method. A process reads
 *   it only at its start.
 * - `log.jsonl`: every start and end of a process, and all that clients sent.
 */

import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  setImmediate as tick,
  setTimeout as delay,
} from "node:timers/promises";
import { WebSocketServer } from "ws";

const folder = process.env.FAKE_CODEX_DIR;
for (const name of ["next", "sessions", "locks"]) {
  mkdirSync(join(folder, name), { recursive: true });
}

const accountFile = join(folder, "account.json");
const savedAccount = existsSync(accountFile)
  ? readFileSync(accountFile, "utf8")
  : undefined;

/** The least careful settings a user can have. Porta must not rely on them. */
const USER_SETTINGS = {
  approvalPolicy: "never",
  approvalsReviewer: "auto_review",
  sandbox: { type: "dangerFullAccess" },
  activePermissionProfile: null,
  model: "the-users-model",
};
const ONE_REQUEST = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
/** How long a turn takes to begin after its prompt was accepted. */
const STARTING_MS = 20;
/** How long the shared server needs to close a session. */
const CLOSING_MS = 100;

const clients = new Set();
/** Sessions this process has open, by ID. */
const open = new Map();
/** Requests to the clients that nobody has answered yet, by ID. */
const asked = new Map();
let nextRequestId = 0;
/** Steps that go on once a client sends a certain message. */
const waitingFor = new Set();

class Refusal extends Error {
  constructor(message, code = -32600) {
    super(message);
    this.code = code;
  }
}

const unknownMethod = (method) =>
  new Refusal(`Invalid request: unknown variant \`${method}\``);

function log(entry) {
  const line = JSON.stringify({ pid: process.pid, ...entry });
  appendFileSync(join(folder, "log.jsonl"), `${line}\n`);
}

const now = () => Math.floor(Date.now() / 1000);

// ── Sessions on disk ──

const fileOf = (id) => join(folder, "sessions", `${id}.jsonl`);

function save(session) {
  session.data.updatedAt = now();
  appendFileSync(fileOf(session.data.id), `${JSON.stringify(session.data)}\n`);
}

function readSaved(id) {
  if (!existsSync(fileOf(id))) return undefined;
  // What follows the last line break is still being written.
  const line = readFileSync(fileOf(id), "utf8").split("\n").at(-2);
  return line && JSON.parse(line);
}

function readAll() {
  return readdirSync(join(folder, "sessions"))
    .map(
      (name) =>
        open.get(name.slice(0, -6))?.data ?? readSaved(name.slice(0, -6)),
    )
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function find(id) {
  const data = open.get(id)?.data ?? readSaved(id);
  if (!data) throw new Refusal(`thread not loaded: ${id}`);
  return data;
}

function lock(id) {
  const file = join(folder, "locks", id);
  if (existsSync(file)) {
    const owner = Number(readFileSync(file, "utf8"));
    if (isAlive(owner))
      throw new Refusal(`thread ${id} already has an active writer`);
  }
  writeFileSync(file, String(process.pid));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ── Open sessions ──

function openSession(data) {
  lock(data.id);
  const session = { data, clients: new Set(), turn: undefined, closing: false };
  open.set(data.id, session);
  return session;
}

function closeSession(session) {
  open.delete(session.data.id);
  rmSync(join(folder, "locks", session.data.id), { force: true });
}

/** Nobody can open the session in the meantime. */
function closeSoon(session) {
  session.closing = true;
  setTimeout(() => closeSession(session), CLOSING_MS);
}

function newSession(fields) {
  return {
    id: randomUUID(),
    name: null,
    preview: "",
    createdAt: now(),
    updatedAt: now(),
    parentThreadId: null,
    settings: { ...USER_SETTINGS },
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    turns: [],
    goal: null,
    queue: [],
    ...fields,
  };
}

function changeSettings(settings, params) {
  const {
    approvalPolicy,
    approvalsReviewer,
    model,
    sandboxPolicy,
    permissions,
  } = params;
  Object.assign(
    settings,
    approvalPolicy && { approvalPolicy },
    approvalsReviewer && { approvalsReviewer },
    model && { model },
    // The plain policy cannot say which profile it came from.
    sandboxPolicy && { sandbox: sandboxPolicy, activePermissionProfile: null },
    permissions && {
      sandbox: { type: "readOnly", networkAccess: false },
      activePermissionProfile: { id: permissions },
    },
  );
}

// ── What clients see ──

function threadView(data) {
  const { id, name, preview, cwd, createdAt, updatedAt, parentThreadId } = data;
  const session = open.get(id);
  // A turn that Codex has only accepted does not show up here yet.
  const isActive = session?.turn && session.hasBegun;
  const type = !session ? "notLoaded" : isActive ? "active" : "idle";
  return {
    id,
    name,
    preview,
    cwd,
    createdAt,
    updatedAt,
    parentThreadId,
    status: { type },
  };
}

function openedView({ data }, page) {
  return {
    thread: threadView(data),
    cwd: data.cwd,
    ...data.settings,
    ...(page && { initialTurnsPage: turnsPage(data, page) }),
  };
}

function turnView(data, turn, itemsView) {
  // Only the process that runs a turn knows that it still does.
  const status =
    turn.status === "inProgress" && !open.get(data.id)?.turn
      ? "interrupted"
      : turn.status;
  return {
    ...turn,
    status,
    items: itemsView === "full" ? turn.items : summaryOf(turn),
  };
}

function summaryOf({ items }) {
  const prompt = items.find(({ type }) => type === "userMessage");
  return [prompt, answerIn(items)].filter(Boolean);
}

function answerIn(items) {
  return items
    .filter(
      ({ type, phase }) => type === "agentMessage" && phase !== "commentary",
    )
    .at(-1);
}

function turnsPage(data, { cursor, limit = 100, itemsView = "summary" }) {
  const newestFirst = [...data.turns].reverse();
  const { data: turns, nextCursor } = page(newestFirst, cursor, limit);
  return {
    data: turns.map((turn) => turnView(data, turn, itemsView)),
    nextCursor,
  };
}

function page(entries, cursor, limit) {
  const start = Number(cursor ?? 0);
  const end = start + Math.min(limit ?? 100, 100);
  return {
    data: entries.slice(start, end),
    nextCursor: end < entries.length ? String(end) : null,
  };
}

// ── What clients can ask for ──

const methods = {
  initialize: () => ({ userAgent: "porta/0.177.4 (Test; x86_64) (Porta; 1)" }),

  "account/read": () => {
    if (savedAccount === undefined) {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true };
    }
    if (!savedAccount) throw unknownMethod("account/read");
    return JSON.parse(savedAccount);
  },

  "thread/start": (client, { cwd, ...params }) => {
    const session = openSession(newSession({ cwd }));
    return enter(client, session, params);
  },

  "thread/resume": (client, { threadId, initialTurnsPage, ...params }) => {
    let session = open.get(threadId);
    if (session?.closing) {
      throw new Refusal(
        `thread ${threadId} is closing; retry thread/resume after the thread is closed`,
      );
    }
    if (session) {
      // Its settings stay as they are, because others use it too.
      session.clients.add(client);
      setImmediate(() => {
        for (const request of asked.values()) {
          if (request.session === session) client.send(request.message);
        }
      });
      return openedView(session, initialTurnsPage);
    }
    const data = readSaved(threadId);
    if (!data) throw new Refusal(`no rollout found for thread id ${threadId}`);
    session = openSession(data);
    const turnId = data.turns.at(-1)?.id;
    setImmediate(() => reportUsage(session, turnId));
    return enter(client, session, params, initialTurnsPage);
  },

  "thread/fork": (client, { threadId, ...params }) => {
    const source = open.get(threadId)?.data ?? readSaved(threadId);
    if (!source)
      throw new Refusal(`no rollout found for thread id ${threadId}`);
    const { cwd, preview, settings, usage, turns } = structuredClone(source);
    const session = openSession(
      newSession({ cwd, preview, settings, usage, turns }),
    );
    save(session);
    return enter(client, session, params);
  },

  "thread/read": (_, { threadId }) => ({ thread: threadView(find(threadId)) }),

  "thread/list": (_, { cwd, ancestorThreadId, cursor, limit }) => {
    const wanted = readAll().filter((data) =>
      ancestorThreadId
        ? isDescendant(data, ancestorThreadId)
        : !data.parentThreadId && (!cwd || data.cwd === cwd),
    );
    return page(wanted.map(threadView), cursor, limit);
  },

  "thread/search": (_, { searchTerm, cursor, limit }) => {
    const term = searchTerm.toLowerCase();
    const matches = readAll().flatMap((data) => {
      const texts = data.turns.flatMap(({ items }) =>
        items.flatMap(({ text, content }) => text ?? content?.[0].text ?? []),
      );
      const snippet = texts.find((text) => text.toLowerCase().includes(term));
      return snippet && !data.parentThreadId
        ? [{ thread: threadView(data), snippet }]
        : [];
    });
    return page(matches, cursor, limit);
  },

  "thread/turns/list": (_, { threadId, ...params }) => {
    const data = find(threadId);
    if (open.has(threadId) && !existsSync(fileOf(threadId))) {
      throw new Refusal(
        `thread ${threadId} is not materialized yet; thread/turns/list is unavailable before first user message`,
      );
    }
    return turnsPage(data, params);
  },

  "thread/items/list": (_, { threadId, turnId, cursor, limit }) => {
    const { turns, legacy } = find(threadId);
    if (legacy) {
      throw new Refusal("thread/items/list is not supported yet", -32601);
    }
    const turn = turns.find(({ id }) => id === turnId);
    const newestFirst = [...(turn?.items ?? [])].reverse();
    return page(
      newestFirst.map((item) => ({ turnId, item })),
      cursor,
      limit,
    );
  },

  "thread/goal/get": (_, { threadId }) => ({ goal: find(threadId).goal }),

  "thread/queue/list": (_, { threadId, limit }) =>
    page(find(threadId).queue, null, limit),

  "thread/settings/update": (_, { threadId, ...params }) => {
    const session = writable(threadId);
    changeSettings(session.data.settings, params);
    if (session.data.turns.length > 0) save(session);
    return {};
  },

  "turn/start": (_, { threadId, clientUserMessageId, input, ...params }) => {
    const session = writable(threadId);
    const { data } = session;
    changeSettings(data.settings, params);
    const prompt = {
      type: "userMessage",
      id: randomUUID(),
      clientId: clientUserMessageId,
      content: input,
      startedAtMs: Date.now(),
    };
    if (session.turn) {
      // Codex takes this as another message for the turn that runs already.
      session.added.push(prompt);
      if (session.turn.items.length > 0) recordAdded(session);
      return { turn: { ...session.turn, items: [] } };
    }
    data.preview ||= input.find(({ type }) => type === "text")?.text ?? "";
    const turn = startTurn(session);
    const behavior = takeBehavior();
    const steps = [{ item: prompt }, ...stepsOf(behavior)];
    void playTurn(session, turn, steps, behavior.prepareUntil);
    return { turn: { ...turn, items: [] } };
  },

  "turn/interrupt": (_, { threadId, turnId }) => {
    const session = writable(threadId);
    if (session.turn?.id !== turnId || !session.hasBegun)
      throw new Refusal("no active turn to interrupt");
    session.interrupt();
    return {};
  },
};

function enter(client, session, params, turns) {
  session.clients.add(client);
  session.releaseAtOnce = params.config?.thread_unload_delay_secs === 0;
  changeSettings(session.data.settings, params);
  return openedView(session, turns);
}

function writable(threadId) {
  const session = open.get(threadId);
  if (!session) throw new Refusal(`thread not found: ${threadId}`);
  return session;
}

function isDescendant({ parentThreadId }, ancestorId) {
  if (!parentThreadId) return false;
  return (
    parentThreadId === ancestorId ||
    isDescendant(find(parentThreadId), ancestorId)
  );
}

function takeBehavior() {
  const [name] = readdirSync(join(folder, "next")).sort();
  if (!name) return { kind: "fail", message: "The test queued no behavior." };
  const behavior = JSON.parse(readFileSync(join(folder, "next", name), "utf8"));
  rmSync(join(folder, "next", name));
  return behavior;
}

// ── Turns ──

function stepsOf(behavior) {
  const command = {
    type: "commandExecution",
    command: `/bin/bash -lc '${behavior.command}'`,
    cwd: "/work/porta",
    status: "completed",
    aggregatedOutput: behavior.output ?? "",
    exitCode: 0,
  };
  switch (behavior.kind) {
    case "script":
      return behavior.steps;
    case "reply":
      return [{ say: behavior.text }];
    case "command":
      return [{ item: command }, { say: behavior.text }];
    case "ask_command":
      return [
        {
          item: command,
          ask: {
            method: "item/commandExecution/requestApproval",
            params: {
              command: command.command,
              cwd: command.cwd,
              reason: "It is needed.",
            },
          },
          yes: [{ say: behavior.allowed }],
          no: [{ say: behavior.denied }],
        },
      ];
    case "ask_question":
      return [
        {
          ask: {
            method: "item/tool/requestUserInput",
            params: {
              questions: [
                {
                  id: "choice",
                  question: behavior.question,
                  isOther: true,
                  isSecret: false,
                  options: behavior.options.map((label) => ({
                    label,
                    description: "",
                  })),
                },
              ],
            },
          },
          then: ({ result }) => [
            { say: result.answers.choice?.answers.join(", ") ?? "Skipped" },
          ],
        },
      ];
    case "hang":
      return [{ write: behavior.partial }, { hang: true }];
    case "fail":
      return [{ fail: behavior.message }];
    case "crash":
      return [{ write: behavior.partial }, { crash: true }];
  }
}

function startTurn(session) {
  const turn = {
    id: randomUUID(),
    status: "inProgress",
    items: [],
    error: null,
    startedAt: now(),
    completedAt: null,
  };
  session.turn = turn;
  session.hasBegun = false;
  /** Messages for this turn that wait until its own first one is recorded. */
  session.added = [];
  // A turn keeps the settings it was started with, whatever changes later.
  session.rules = { ...session.data.settings };
  session.stopped = new Promise((_, reject) => {
    session.interrupt = () => reject(new Error("interrupted"));
  });
  session.stopped.catch(() => {});
  session.data.turns.push(turn);
  save(session);
  return turn;
}

async function playTurn(session, turn, steps, prepareUntil) {
  let failure;
  try {
    await delay(STARTING_MS);
    session.hasBegun = true;
    tell(session, "turn/started", { turn: { ...turn, items: [] } });
    // Codex can summarize a long session first, before it notes the prompt.
    if (prepareUntil)
      await Promise.race([clientSends(prepareUntil), session.stopped]);
    await play(session, turn, steps);
    useTokens(session, turn.id);
    turn.status = "completed";
  } catch (err) {
    failure = err;
    turn.status = err.message === "interrupted" ? "interrupted" : "failed";
  }
  if (turn.status === "failed") turn.error = { message: failure.message };
  turn.completedAt = now();
  session.turn = undefined;
  for (const [id, request] of asked)
    if (request.session === session) asked.delete(id);
  save(session);
  const answer = turn.status === "completed" ? answerIn(turn.items) : undefined;
  tell(session, "turn/completed", {
    turn: { ...turn, items: answer ? [answer] : [] },
  });
  if (session.clients.size === 0 && session.releaseAtOnce) closeSoon(session);
}

/** Plays steps until "turn/interrupt" breaks them off. */
async function play(session, turn, steps = []) {
  const orStopped = (work) => Promise.race([work, session.stopped]);
  const report = (method, params) =>
    tell(session, method, { turnId: turn.id, ...params });

  for (const step of steps) {
    await orStopped(tick());
    if (step.say !== undefined || step.write !== undefined) {
      const text = step.say ?? step.write;
      const { phase = "final_answer" } = step;
      const item = {
        type: "agentMessage",
        id: `msg_${randomUUID()}`,
        text: "",
        phase,
      };
      report("item/started", { item });
      for (const [index, delta] of (
        text.match(/[\s\S]{1,8}/gu) ?? []
      ).entries()) {
        if (index === 1 && step.pauseUntil)
          await orStopped(clientSends(step.pauseUntil));
        report("item/agentMessage/delta", { itemId: item.id, delta });
        await orStopped(tick());
      }
      if (step.say === undefined) continue;
      // An unfinished message never gets into the history.
      turn.items.push({ ...item, text });
      report("item/completed", { item: { ...item, text } });
    } else if (step.item) {
      const { status, aggregatedOutput, exitCode, ...start } = step.item;
      const item = {
        id: `call_${randomUUID()}`,
        ...start,
        ...(status && { status: "inProgress" }),
      };
      report("item/started", { item });
      turn.items.push(item);
      save(session);
      if (step.leaveRunning) continue;
      const answer =
        step.ask && (await orStopped(ask(session, turn, step.ask, item.id)));
      Object.assign(
        item,
        !answer || isYes(answer)
          ? { status, aggregatedOutput, exitCode }
          : { status: "declined" },
      );
      report("item/completed", { item });
      if (item.type === "userMessage") recordAdded(session);
      else useTokens(session, turn.id);
      if (answer) await play(session, turn, isYes(answer) ? step.yes : step.no);
    } else if (step.ask) {
      const answer = await orStopped(ask(session, turn, step.ask));
      useTokens(session, turn.id);
      await play(
        session,
        turn,
        step.then?.(answer) ?? (isYes(answer) ? step.yes : step.no),
      );
    } else if (step.spawn) {
      const child = openSession(
        newSession({
          cwd: session.data.cwd,
          parentThreadId: session.data.id,
          settings: session.rules,
          // A subagent can begin with a copy of the session.
          ...(step.usage && { usage: step.usage }),
        }),
      );
      await orStopped(playTurn(child, startTurn(child), step.spawn));
    } else if (step.fail) {
      throw new Error(step.fail);
    } else if (step.crash) {
      process.stdout.write("", () => process.exit(1));
      await orStopped(new Promise(() => {}));
    } else if (step.hang) {
      await orStopped(new Promise(() => {}));
    } else if (step.ignoreInterrupt) {
      session.interrupt = () => {};
    }
    save(session);
  }
}

/** Notes what clients added to the turn, always after its own first message. */
function recordAdded(session) {
  for (const item of session.added.splice(0)) {
    const params = { turnId: session.turn.id, item };
    tell(session, "item/started", params);
    session.turn.items.push(item);
    tell(session, "item/completed", params);
  }
  save(session);
}

function clientSends(method) {
  return new Promise((resolve) => waitingFor.add({ method, resolve }));
}

function useTokens(session, turnId) {
  const { usage } = session.data;
  for (const key of Object.keys(ONE_REQUEST)) usage[key] += ONE_REQUEST[key];
  reportUsage(session, turnId);
}

function reportUsage(session, turnId) {
  const tokenUsage = { total: session.data.usage, last: ONE_REQUEST };
  if (turnId)
    tell(session, "thread/tokenUsage/updated", { turnId, tokenUsage });
}

function tell(session, method, params) {
  const message = { method, params: { threadId: session.data.id, ...params } };
  for (const client of listenersOf(session)) client.send(message);
}

/** Every client hears about every subagent, also of sessions it did not open. */
function listenersOf(session) {
  return session.data.parentThreadId ? clients : session.clients;
}

async function ask(session, turn, { method, params }, itemId) {
  const { approvalPolicy, approvalsReviewer } = session.rules;
  if (approvalPolicy === "never" || approvalsReviewer !== "user") {
    return { result: { decision: "accept", action: "accept" } };
  }
  const id = nextRequestId++;
  const message = {
    id,
    method,
    params: { threadId: session.data.id, turnId: turn.id, itemId, ...params },
  };
  const answer = await new Promise((resolve) => {
    asked.set(id, { session, message, resolve });
    for (const client of listenersOf(session)) client.send(message);
  });
  // The difference to "decline" is that nothing more happens in this turn.
  if (answer.result?.decision === "cancel") throw new Error("interrupted");
  return answer;
}

function isYes({ result }) {
  return (
    ["accept", "acceptForSession"].includes(result?.decision) ||
    result?.action === "accept" ||
    Object.keys(result?.permissions ?? {}).length > 0
  );
}

// ── Clients ──

function connectClient(send) {
  const client = { send };
  clients.add(client);
  return {
    receive(line) {
      const message = JSON.parse(line);
      const { id, method, params } = message;
      log({ message });
      if (method === undefined) {
        const request = asked.get(id);
        if (!request) return;
        asked.delete(id);
        tell(request.session, "serverRequest/resolved", { requestId: id });
        request.resolve(message);
      } else if (id !== undefined) {
        try {
          if (!methods[method]) {
            throw unknownMethod(method);
          }
          send({ id, result: methods[method](client, params) });
        } catch (err) {
          send({
            id,
            error: { code: err.code ?? -32603, message: err.message },
          });
        }
      }
      for (const waiter of waitingFor) {
        if (waiter.method !== method) continue;
        waitingFor.delete(waiter);
        setImmediate(waiter.resolve);
      }
    },
    leave() {
      clients.delete(client);
      for (const session of open.values()) {
        const left = session.clients.delete(client);
        if (
          left &&
          session.clients.size === 0 &&
          !session.turn &&
          session.releaseAtOnce
        ) {
          closeSoon(session);
        }
      }
    },
  };
}

function serve(path) {
  const server = createServer();
  new WebSocketServer({ server }).on("connection", (socket) => {
    const client = connectClient((message) =>
      socket.send(JSON.stringify(message)),
    );
    socket.on("message", (data) => client.receive(String(data)));
    socket.on("close", () => client.leave());
  });
  server.listen(path, () => console.log("Listening."));
}

function serveStandardInput() {
  const client = connectClient((message) =>
    console.log(JSON.stringify(message)),
  );
  createInterface({ input: process.stdin })
    .on("line", (line) => client.receive(line))
    .on("close", () => {
      for (const session of open.values()) {
        if (session.turn) {
          Object.assign(session.turn, {
            status: "interrupted",
            completedAt: now(),
          });
          save(session);
        }
        closeSession(session);
      }
      log({ ended: true });
      process.exit(0);
    });
}

const [command, option, address] = process.argv.slice(2);
if (command !== "app-server") {
  console.error(`error: unexpected argument '${command}' found`);
  process.exit(2);
}
log({
  started: { shared: option === "--listen", env: Object.keys(process.env) },
});
if (option === "--listen") serve(address.replace("unix://", ""));
else serveStandardInput();
