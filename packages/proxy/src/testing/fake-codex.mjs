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
 * - `queues/`: one folder per session with the messages that wait there, one
 *   file each, in name order. The process that has the session open takes them.
 * - `unknown.json`: beginnings of the methods that this version does not know.
 * - `config.json`: the user's settings, as far as `config/read` tells them.
 * - `account.json`: what `account/read` returns if nobody has signed in with
 *   OpenAI. Empty for a version that does not know this method. A process reads
 *   it only at its start.
 * - `log.jsonl`: every start and end of a process, all that clients sent, and
 *   what MCP servers answered. Those are real, and come from clients too.
 */

import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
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
for (const name of ["next", "sessions", "locks", "queues"]) {
  mkdirSync(join(folder, name), { recursive: true });
}

const accountFile = join(folder, "account.json");
const savedAccount = existsSync(accountFile)
  ? readFileSync(accountFile, "utf8")
  : undefined;
const unknownFile = join(folder, "unknown.json");
const unknownMethods = existsSync(unknownFile)
  ? JSON.parse(readFileSync(unknownFile, "utf8"))
  : [];
const isUnknown = (method) =>
  unknownMethods.some((beginning) => method.startsWith(beginning));

/** The least careful settings a user can have. Porta must not rely on them. */
const USER_SETTINGS = {
  approvalPolicy: "never",
  approvalsReviewer: "auto_review",
  sandbox: { type: "dangerFullAccess" },
  activePermissionProfile: null,
  model: "the-users-model",
  reasoningEffort: "medium",
};
/** Most of what a session holds comes from the cache. */
const ONE_REQUEST = {
  inputTokens: 1_100,
  cachedInputTokens: 1_000,
  outputTokens: 10,
  totalTokens: 1_110,
};
/** Codex leaves out the hidden ones unless somebody asks for them. */
const MODELS = [
  ["gpt-6.3-astra", "GPT-6.3-Astra", "Our most capable and intuitive model."],
  ["gpt-6.2-sol", "GPT-6.2-Sol", "Fast, go-to model for everyday work."],
].map(([id, displayName, description], index) => ({
  id,
  model: id,
  displayName,
  description,
  hidden: false,
  isDefault: index === 0,
  ...(index === 0
    ? {
        supportedReasoningEfforts: [
          { reasoningEffort: "low" },
          { reasoningEffort: "ultra" },
        ],
      }
    : {}),
}));
/** How long a turn takes to begin after its prompt was accepted. */
const STARTING_MS = 20;
/** How long the shared server needs to close a session. */
const CLOSING_MS = 100;
/** How often a process looks for messages in the queues. Codex takes 10 s. */
const QUEUE_MS = 20;

const clients = new Set();
/** Sessions this process has open, by ID. */
const open = new Map();
/** Requests to the clients that nobody has answered yet, by ID. */
const asked = new Map();
let nextRequestId = 0;
/** Steps that go on once a client sends a certain message. */
const waitingFor = new Set();
/** Methods that a test has sent before a step waited for them. */
const early = [];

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

const lockOf = (id) => join(folder, "locks", id);

function requireFree(id) {
  if (!existsSync(lockOf(id))) return;
  const owner = Number(readFileSync(lockOf(id), "utf8"));
  if (isAlive(owner))
    throw new Refusal(`thread ${id} already has an active writer`);
}

function lock(id) {
  requireFree(id);
  writeFileSync(lockOf(id), String(process.pid));
}

function unlock(id) {
  rmSync(lockOf(id), { force: true });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ── Queues ──

const queueOf = (id) => join(folder, "queues", id);

function requireSaved(id) {
  if (readSaved(id)?.isArchived) {
    throw new Refusal(
      `session ${id} is archived. Run \`codex unarchive ${id}\` to unarchive it first.`,
    );
  }
  if (existsSync(fileOf(id))) return;
  throw new Refusal(
    `failed to read thread: invalid thread-store request: no rollout found for thread id ${id}`,
  );
}

function readQueue(id) {
  if (!existsSync(queueOf(id))) return [];
  return readdirSync(queueOf(id))
    .sort()
    .flatMap((name) => {
      try {
        return JSON.parse(readFileSync(join(queueOf(id), name), "utf8"));
      } catch {
        return []; // It was taken in the meantime.
      }
    });
}

function addToQueue(threadId, { input, clientUserMessageId }) {
  // By number, because the clock of a machine can be set back.
  const last = Number.parseInt(readQueue(threadId).at(-1)?.id ?? "0", 10);
  const id = `${String(last + 1).padStart(4, "0")}-${randomUUID()}`;
  const entry = { id, input, clientUserMessageId };
  const draft = join(folder, "queues", `${id}.json`);
  mkdirSync(queueOf(threadId), { recursive: true });
  // At once, because others read it at any time.
  writeFileSync(draft, JSON.stringify(entry));
  renameSync(draft, join(queueOf(threadId), `${id}.json`));
  return entry;
}

function removeFromQueue(threadId, id) {
  try {
    unlinkSync(join(queueOf(threadId), `${id}.json`));
    return true;
  } catch {
    return false;
  }
}

function takeFromQueues() {
  for (const session of open.values()) {
    const { id } = session.data;
    if (session.turn || session.closing || session.isResting) continue;
    const [next] = readQueue(id);
    if (!next) continue;
    const { staysQueuedMs = 5 } = nextBehavior();
    startPrompt(session, next);
    // For a moment it is in both places.
    setTimeout(() => {
      removeFromQueue(id, next.id);
      log({ taken: next.id });
    }, staysQueuedMs);
  }
}
if (!isUnknown("thread/queue/")) setInterval(takeFromQueues, QUEUE_MS).unref();

// ── Open sessions ──

function openSession(data) {
  lock(data.id);
  const session = { data, clients: new Set(), turn: undefined, closing: false };
  open.set(data.id, session);
  return session;
}

function closeSession(session) {
  open.delete(session.data.id);
  unlock(session.data.id);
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
    usage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    },
    turns: [],
    goal: null,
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
    params.effort !== undefined && { reasoningEffort: params.effort },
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

function turnsPage(
  data,
  { cursor, limit = 100, itemsView = "summary", sortDirection },
) {
  const ordered =
    sortDirection === "asc" ? data.turns : [...data.turns].reverse();
  const { data: turns, nextCursor } = page(ordered, cursor, limit);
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

  "model/list": (client, { cursor, limit }) => page(MODELS, cursor, limit),

  "config/read": () => {
    const file = join(folder, "config.json");
    const settings = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : {};
    return { config: { model: null, ...settings }, origins: {}, layers: null };
  },

  "thread/start": (client, { cwd, ...params }) => {
    if (
      process.env.FAKE_CODEX_REJECT_BOARD &&
      params.config?.["mcp_servers.porta_board"]
    )
      throw new Refusal("MCP server porta_board is not allowed.");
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

  "thread/unarchive": (_, { threadId }) => {
    requireFree(threadId);
    const data = readSaved(threadId);
    if (!data?.isArchived)
      throw new Refusal(`no archived rollout found for thread id ${threadId}`);
    save({ data: { ...data, isArchived: false } });
    return { thread: threadView(data) };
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
    const newestFirst = (turn?.items ?? [])
      // Another process only notes what is over.
      .filter(({ status }) => open.has(threadId) || status !== "inProgress")
      .reverse();
    return page(
      newestFirst.map((item) => ({ turnId, item })),
      cursor,
      limit,
    );
  },

  "thread/goal/get": (_, { threadId }) => ({ goal: find(threadId).goal }),

  "thread/queue/list": (_, { threadId, limit }) => {
    requireSaved(threadId);
    return page(readQueue(threadId), null, limit);
  },

  "thread/queue/add": (_, { threadId, ...prompt }) => {
    requireSaved(threadId);
    return { queuedSubmission: addToQueue(threadId, prompt) };
  },

  "thread/queue/delete": (_, { threadId, queuedSubmissionId }) => {
    requireSaved(threadId);
    return { deleted: removeFromQueue(threadId, queuedSubmissionId) };
  },

  "thread/settings/update": (_, { threadId, ...params }) => {
    const session = writable(threadId);
    changeSettings(session.data.settings, params);
    if (session.data.turns.length > 0) save(session);
    return {};
  },

  "turn/start": (_, { threadId, ...prompt }) =>
    startPrompt(writable(threadId), prompt),

  "turn/steer": (_, { threadId, expectedTurnId, ...prompt }) => {
    const session = writable(threadId);
    if (session.turn?.id !== expectedTurnId) throw new Refusal("turn ended");
    startPrompt(session, prompt);
    return { turnId: expectedTurnId };
  },

  "turn/interrupt": (_, { threadId, turnId }) => {
    const session = writable(threadId);
    if (session.turn?.id !== turnId || !session.hasBegun)
      throw new Refusal("no active turn to interrupt");
    session.interrupt();
    return {};
  },
};

function startPrompt(session, { clientUserMessageId, input, ...params }) {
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
}

/** Clients can add MCP servers with a dotted path, but only when it opens. */
const SERVER_PATH = "mcp_servers.";

function enter(client, session, params, turns) {
  session.clients.add(client);
  session.releaseAtOnce = params.config?.thread_unload_delay_secs === 0;
  session.servers = Object.entries(params.config ?? {})
    .filter(([path]) => path.startsWith(SERVER_PATH))
    .map(([path, server]) => ({
      name: path.slice(SERVER_PATH.length),
      server,
    }));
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

function nextBehavior() {
  const [name] = readdirSync(join(folder, "next")).sort();
  if (!name) return { kind: "fail", message: "The test queued no behavior." };
  const file = join(folder, "next", name);
  return { ...JSON.parse(readFileSync(file, "utf8")), file };
}

function takeBehavior() {
  const { file, ...behavior } = nextBehavior();
  if (file) rmSync(file);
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
  // A turn keeps its initial rules, except for the reviewer of an MCP call.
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
  if (turn.status === "failed")
    turn.error = {
      message: failure.message,
      codexErrorInfo: failure.codexErrorInfo,
    };
  turn.completedAt = now();
  session.turn = undefined;
  // After a stop, Codex waits until its user goes on.
  session.isResting = turn.status === "interrupted";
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
      const parts = text.match(/[\s\S]{1,8}/gu) ?? [];
      const pauseAt = Math.min(1, parts.length - 1);
      for (const [index, delta] of parts.entries()) {
        if (index === pauseAt && step.pauseUntil)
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
      child.servers = session.servers;
      await orStopped(playTurn(child, startTurn(child), step.spawn));
    } else if (step.use) {
      await orStopped(useTool(session, turn, step));
    } else if (step.tool) {
      await orStopped(callSubagents(session, turn, step));
    } else if (step.fail) {
      if (step.rateLimits)
        tell(session, "account/rateLimits/updated", {
          rateLimits: step.rateLimits,
        });
      throw Object.assign(new Error(step.fail), {
        codexErrorInfo: step.codexErrorInfo,
      });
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

async function askServer({ url, http_headers }, method, params = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      ...http_headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).result;
}

async function toolsOf(server) {
  await askServer(server, "initialize", { protocolVersion: "2025-06-18" });
  return (await askServer(server, "tools/list")).tools;
}

/**
 * Calls the tool of an MCP server, and asks first unless it only reads. The
 * turn goes on when the server is gone.
 */
async function useTool(session, turn, { use: name, input = {} }) {
  const report = (method, item) =>
    tell(session, method, { turnId: turn.id, item: { ...item } });
  for (const { name: serverName, server } of session.servers ?? []) {
    const tools = await toolsOf(server).catch(() => []);
    const tool = tools.find((known) => known.name === name);
    if (!tool) continue;
    const item = {
      type: "mcpToolCall",
      id: `call_${randomUUID()}`,
      server: serverName,
      tool: name,
      status: "inProgress",
    };
    report("item/started", item);
    turn.items.push(item);
    const question = {
      serverName,
      mode: "form",
      message: `Allow the ${serverName} MCP server to run tool "${name}"?`,
      requestedSchema: { type: "object", properties: {} },
      _meta: {
        codex_approval_kind: "mcp_tool_call",
        persist: ["session", "always"],
        tool_name: name,
        tool_params: input,
      },
    };
    const method = "mcpServer/elicitation/request";
    const isAllowed =
      tool.annotations?.readOnlyHint ||
      isYes(await ask(session, turn, { method, params: question }));
    const _meta = { threadId: session.data.id, callId: item.id };
    const params = { name, arguments: input, _meta };
    const failed = { isError: true };
    const result = isAllowed
      ? await askServer(server, "tools/call", params).catch(() => failed)
      : failed;
    item.status = result.isError ? "failed" : "completed";
    log({ tool: { name, result } });
    report("item/completed", item);
    return;
  }
  log({ tool: { name } });
}

/** Subagents by the name that the steps have for them. */
const subagents = new Map();

/**
 * A call of the model that is about the subagents in `names`. If it gives them
 * `work`, they do that beside the turn, until a "wait" or for as long as it takes.
 */
async function callSubagents(session, turn, step) {
  const { tool, names, prompt = null, model = null, work } = step;
  const report = (method, item) =>
    tell(session, method, { turnId: turn.id, item: { ...item } });
  const item = {
    type: "collabAgentToolCall",
    id: `call_${randomUUID()}`,
    tool,
    status: "inProgress",
    prompt,
    model,
    agentsStates: {},
  };
  report("item/started", item);
  turn.items.push(item);

  if (tool === "spawnAgent") {
    const { cwd, id: parentThreadId } = session.data;
    const settings = session.rules;
    for (const name of names) {
      const child = newSession({ cwd, parentThreadId, settings });
      subagents.set(name, { session: openSession(child) });
    }
  }
  const called = names.map((name) => subagents.get(name));
  const before = called.map(stateOf);
  for (const subagent of work ? called : []) {
    const { session: child } = subagent;
    subagent.ended = playTurn(child, startTurn(child), work);
  }
  if (tool === "wait") await Promise.all(called.map(({ ended }) => ended));
  // Right after a message, this can still be how they were before it.
  const states = tool === "sendInput" ? before : called.map(stateOf);
  item.agentsStates = Object.fromEntries(
    called.map(({ session: { data } }, index) => [data.id, states[index]]),
  );
  item.status = "completed";
  report("item/completed", item);
}

/** What the model gets to know about a subagent. */
function stateOf({ session }) {
  const { status, items, error } = session.data.turns.at(-1) ?? {};
  switch (status) {
    case "completed":
      return { status: "completed", message: answerIn(items)?.text ?? null };
    case "failed":
      return { status: "errored", message: error.message };
    case "interrupted":
      return { status: "interrupted", message: null };
    default:
      return { status: status ? "running" : "pendingInit", message: null };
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

async function clientSends(method) {
  const index = early.indexOf(method);
  if (index >= 0) early.splice(index, 1);
  else await new Promise((resolve) => waitingFor.add({ method, resolve }));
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
  const { approvalPolicy } = session.rules;
  // Like Codex 0.177, look up the session reviewer when the tool is called.
  const { approvalsReviewer } =
    method === "mcpServer/elicitation/request"
      ? session.data.settings
      : session.rules;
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
          if (!methods[method] || isUnknown(method)) {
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
      const waiters = [...waitingFor].filter((it) => it.method === method);
      for (const waiter of waiters) {
        waitingFor.delete(waiter);
        setImmediate(waiter.resolve);
      }
      if (method?.startsWith("test/") && !waiters.length) early.push(method);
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
