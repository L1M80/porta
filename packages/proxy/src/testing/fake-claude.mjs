/**
 * Stands in for Claude Code in tests. It takes the arguments, speaks the
 * protocol and writes the files of `claude -p` 2.1.346.
 *
 * Tests reach it through the folder in FAKE_CLAUDE_DIR:
 * - `behaviors/` says what to do with the next prompts, one file for each
 * - `log.jsonl` receives a line for every start, prompt and answer
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";

const VERSION = "2.1.346";
const MODES = [
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const REJECTED = "The user doesn't want to proceed with this tool use.";

const folder = process.env.FAKE_CLAUDE_DIR;
const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
const cwd = process.cwd();

// ── Behaviors, as steps ──

/**
 * - `say`: text of the model. `then` is "hang" or "crash".
 * - `use`: a tool call with `input`, `output`, `error` and `result`, the last
 *   being the part that only Claude Code sees. `ask` holds extra fields of a
 *   permission request, `withdraw` takes the request back. With `hang`, the
 *   tool works until the turn is interrupted. A `subagent` says this text, and
 *   has its ID in `result`. It `takes` some milliseconds, and `calls` tools of
 *   MCP servers. Those servers are real, and decide themselves what comes back.
 *   A call that `overtakes` gets there before Porta hears of it.
 * - `together`: calls like that in one message, which are at work side by side.
 * - `background`: the tool call only starts work, with this ID. `finish` ends
 *   that work with a `status`, and another turn follows, unless it happens
 *   `silently` or `beside` the rest of this one. When
 *   CLAUDE_CODE_DISABLE_BACKGROUND_TASKS is set, only a workflow can do this,
 *   and a subagent that gets a message. The latter was not compared with the
 *   real program yet.
 * - `write`: a tool call that puts `content` into the file with this path, for
 *   real. Then a hook looks at it until the turn is interrupted.
 * - `endTurn`: a result, although more steps follow. `idle` waits for them.
 * - `unchecked`: a result that says that this tool did not run, because the mode
 *   "auto" could not check it.
 * - `unstreamed`: from here on, messages come in one piece, because the
 *   service cannot stream.
 * - `print`, `wait`, `fail`: a raw line, some milliseconds, an API error.
 */
const STEPS = {
  reply: ({ text }) => [{ say: text }],
  command: ({ command, output, text }) => [
    { use: "Bash", input: { command }, output },
    { say: text },
  ],
  ask_command: ({ command, allowed, denied }) => [
    { use: "Bash", input: { command }, ask: {} },
    { say: ({ behavior }) => (behavior === "allow" ? allowed : denied) },
  ],
  ask_question: ({ question, options }) => [
    {
      use: "AskUserQuestion",
      input: {
        questions: [
          {
            question,
            header: "Choice",
            options: options.map((label) => ({
              label,
              description: `About ${label}`,
            })),
            multiSelect: false,
          },
        ],
      },
      ask: {},
    },
    { say: ({ updatedInput }) => updatedInput?.answers[question] ?? "Skipped" },
  ],
  hang: ({ partial }) => [{ say: partial, then: "hang" }],
  fail: ({ message }) => [{ fail: message }],
  crash: ({ partial }) => [{ say: partial, then: "crash" }],
  steps: ({ steps }) => steps,
};

function nextSteps() {
  const queue = join(folder, "behaviors");
  const [name] = fs.readdirSync(queue).sort();
  if (!name) return [{ fail: "No behavior was queued." }];
  const behavior = JSON.parse(fs.readFileSync(join(queue, name), "utf8"));
  fs.rmSync(join(queue, name));
  return STEPS[behavior.kind](behavior);
}

const log = (entry) =>
  fs.appendFileSync(join(folder, "log.jsonl"), `${JSON.stringify(entry)}\n`);

// ── Arguments ──

/** Written directly, because `process.exit` does not wait for streams. */
function exit(message) {
  fs.writeSync(2, `${message}\n`);
  process.exit(1);
}

function readArguments() {
  const text = { type: "string" };
  const flag = { type: "boolean" };
  try {
    return parseArgs({
      options: {
        print: { ...flag, short: "p" },
        version: flag,
        verbose: flag,
        "include-partial-messages": flag,
        "input-format": text,
        "output-format": text,
        "permission-prompt-tool": text,
        "permission-mode": text,
        "session-id": text,
        "no-session-persistence": flag,
        "strict-mcp-config": flag,
        "mcp-config": text,
        resume: text,
        model: text,
        effort: text,
        disallowedTools: text,
        settings: text,
      },
    }).values;
  } catch (err) {
    return exit(`error: ${err.message}`);
  }
}

const args = readArguments();
const disallowedTools = args.disallowedTools?.split(",") ?? [];
if (args.version) {
  fs.writeSync(1, `${VERSION} (Claude Code)\n`);
  process.exit(0);
}
if (!args.print || args["input-format"] !== "stream-json") {
  exit(
    "Error: The fake only supports --print with --input-format=stream-json.",
  );
}
const mode = args["permission-mode"];
if (mode !== undefined && !MODES.includes(mode)) {
  exit(
    `error: option '--permission-mode <mode>' argument '${mode}' is invalid. Allowed choices are ${MODES.join(", ")}.`,
  );
}
if (!args.verbose) {
  exit(
    "Error: When using --print, --output-format=stream-json requires --verbose",
  );
}
const mcpConfig = args["mcp-config"];
if (mcpConfig && process.env.FAKE_CLAUDE_MANAGED_MCP) {
  exit(
    "You cannot dynamically configure MCP servers when an enterprise MCP config is present",
  );
}
/** A rule of the settings can make it ask, although it normally would not. */
const { permissions } = JSON.parse(args.settings ?? "{}");
const mustAsk = (tool) => permissions?.ask?.includes(tool);

// ── Transcript ──

const projects = join(configDir, "projects");
const projectFolder = join(projects, cwd.replace(/[^a-zA-Z0-9]/g, "-"));

function findTranscript(id) {
  if (!fs.existsSync(projects)) return undefined;
  return fs
    .readdirSync(projects)
    .map((name) => join(projects, name, `${id}.jsonl`))
    .find((file) => fs.existsSync(file));
}

const readEntries = (file) =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const { resume } = args;
const chosenId = args["session-id"];
if (chosenId && !UUID.test(chosenId)) {
  exit("Error: Invalid session ID. Must be a valid UUID.");
}
if (chosenId && resume) {
  exit(
    "Error: --session-id with --continue or --resume also needs --fork-session.",
  );
}
if (chosenId && findTranscript(chosenId)) {
  exit(`Error: Session ID ${chosenId} is already in use.`);
}

const resumed = resume && findTranscript(resume);
if (resume && !resumed) {
  const reason = `No conversation found with session ID: ${resume}`;
  const result = {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    errors: [reason],
  };
  fs.writeSync(1, `${JSON.stringify(result)}\n`);
  exit(reason);
}

let sessionId = resume ?? chosenId ?? randomUUID();
let transcript =
  sessionId === resume ? resumed : join(projectFolder, `${sessionId}.jsonl`);
/** ID of the entry that the next one follows. */
let leaf = null;
if (resumed) {
  const messages = readEntries(resumed).filter(
    ({ uuid, isSidechain }) => uuid && !isSidechain,
  );
  leaf = messages.at(-1)?.uuid ?? null;
}

function store(entry) {
  fs.mkdirSync(projectFolder, { recursive: true });
  fs.appendFileSync(transcript, `${JSON.stringify(entry)}\n`);
}

/** Adds an entry to the conversation. */
function record(entry) {
  const uuid = entry.uuid ?? randomUUID();
  store({
    parentUuid: leaf,
    isSidechain: false,
    ...entry,
    uuid,
    timestamp: new Date().toISOString(),
    userType: "external",
    entrypoint: "sdk-cli",
    cwd,
    sessionId,
    version: VERSION,
  });
  leaf = uuid;
}

// ── Registry of open sessions ──

const registry = join(configDir, "sessions", `${process.pid}.json`);
const startedAt = Date.now();

function register(status) {
  const stat =
    process.platform === "linux"
      ? fs.readFileSync("/proc/self/stat", "utf8")
      : undefined;
  fs.mkdirSync(join(configDir, "sessions"), { recursive: true });
  fs.writeFileSync(
    registry,
    JSON.stringify({
      pid: process.pid,
      sessionId,
      cwd,
      startedAt,
      procStart: stat?.slice(stat.lastIndexOf(")") + 2).split(" ")[19],
      version: VERSION,
      kind: "interactive",
      entrypoint: "sdk-cli",
      status,
      updatedAt: Date.now(),
    }),
  );
}

const unregister = () => fs.rmSync(registry, { force: true });
process.on("exit", unregister);
/** A tool that is at work fails when its process has to stop. */
let failTool = () => {};
process.on("SIGTERM", () => {
  unregister();
  failTool();
  setTimeout(() => process.exit(143), 100);
});

// ── MCP servers ──

/** Tools of these servers, by the name that the model has for them. */
const mcpTools = new Map();

/** Undefined when the server does not know the method. */
async function askServer({ url, headers }, method, params = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).result;
}

async function connectServers() {
  if (!mcpConfig) return;
  const { mcpServers } = JSON.parse(fs.readFileSync(mcpConfig, "utf8"));
  for (const [name, server] of Object.entries(mcpServers)) {
    // Only servers with the newest protocol know the first one.
    if (!(await askServer(server, "server/discover")))
      await askServer(server, "initialize", { protocolVersion: "2025-11-25" });
    const { tools } = await askServer(server, "tools/list");
    for (const tool of tools)
      mcpTools.set(`mcp__${name}__${tool.name}`, { server, name: tool.name });
  }
}

async function callServer({ id, name: tool, input }) {
  const { server, name } = mcpTools.get(tool);
  const _meta = { "claudecode/toolUseId": id };
  const params = { name, arguments: input, _meta };
  const result = await askServer(server, "tools/call", params).catch(
    ({ message }) => ({
      content: [{ type: "text", text: message }],
      isError: true,
    }),
  );
  log({ kind: "tool", tool, result });
  return result;
}

// ── Output ──

const print = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const printed = () =>
  new Promise((resolve) => process.stdout.write("", resolve));
const tell = (line) =>
  print({ ...line, session_id: sessionId, uuid: randomUUID() });
const system = (subtype, fields) =>
  tell({ type: "system", subtype, ...fields });
let canStream = true;
const stream = (event) =>
  canStream && tell({ type: "stream_event", event, parent_tool_use_id: null });

const STATUS = { idle: "idle", running: "busy", requires_action: "waiting" };

function changeState(state) {
  register(tasks.length > 0 ? "busy" : STATUS[state]);
  if (process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS === "1") {
    system("session_state_changed", { state });
  }
}

const init = () =>
  system("init", {
    cwd,
    model: args.model ?? "claude-fake",
    permissionMode: mode === "manual" ? "default" : mode,
    claude_code_version: VERSION,
  });

let messages = 0;
/** Messages that no result has counted yet. */
let uncounted = 0;

function newMessage() {
  uncounted++;
  return {
    id: `msg_fake${++messages}`,
    type: "message",
    role: "assistant",
    model: args.model ?? "claude-fake",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      cache_creation_input_tokens: 20,
      cache_read_input_tokens: 30,
      output_tokens: 1,
    },
  };
}

function beginMessage() {
  const message = newMessage();
  needsResult = true;
  system("status", { status: "requesting" });
  stream({ type: "message_start", message });
  return { message, blocks: 0 };
}

const show = ({ message }, block) =>
  tell({
    type: "assistant",
    message: { ...message, content: [block] },
    parent_tool_use_id: null,
  });

function beginBlock(current, block, deltas) {
  const index = current.blocks++;
  stream({ type: "content_block_start", index, content_block: block });
  for (const delta of deltas)
    stream({ type: "content_block_delta", index, delta });
}

function endBlock(current, block) {
  show(current, block);
  stream({ type: "content_block_stop", index: current.blocks - 1 });
}

function endMessage({ message }, blocks, stop_reason) {
  const usage = { ...message.usage, output_tokens: 7 };
  stream({
    type: "message_delta",
    delta: { stop_reason },
    usage: { output_tokens: 7 },
  });
  stream({ type: "message_stop" });
  for (const block of blocks) {
    record({
      type: "assistant",
      message: { ...message, content: [block], stop_reason, usage },
    });
  }
}

function beginText(current, text) {
  const size = Math.ceil(text.length / 3) || 1;
  const parts = [0, 1, 2].map((part) =>
    text.slice(part * size, (part + 1) * size),
  );
  beginBlock(
    current,
    { type: "text", text: "" },
    parts.filter(Boolean).map((part) => ({ type: "text_delta", text: part })),
  );
}

// ── Turns ──

let interruption = new AbortController();
/** What resolves the permission requests that are open, by ID. */
const waiting = new Map();
/** The last answer to a permission request. */
let permission = {};
let tasks = [];
let lastText = "";
/** A turn is open, so a result has to follow. */
let needsResult = false;
let exitCode = 0;

/** Only ends when the human interrupts the turn. */
const untilInterrupted = () =>
  new Promise((_, reject) => {
    const stop = () => reject(new Error("interrupted"));
    if (interruption.signal.aborted) stop();
    interruption.signal.addEventListener("abort", stop);
  });

async function say(step) {
  const text = typeof step.say === "string" ? step.say : step.say(permission);
  const block = { type: "text", text };
  const current = beginMessage();
  beginText(current, text);
  if (step.then === "crash") {
    await printed();
    process.kill(process.pid, "SIGKILL");
  }
  if (step.then === "hang") {
    await untilInterrupted().catch((err) => {
      show(current, block);
      record({
        type: "assistant",
        message: { ...current.message, content: [block] },
      });
      throw err;
    });
  }
  endBlock(current, block);
  endMessage(current, [block], "end_turn");
  lastText = text;
}

/** What the model gets to read about a tool that is switched off. */
function refusalOf({ use: tool, background }) {
  if (disallowedTools.includes(tool)) {
    return `Error: No such tool available: ${tool}. ${tool} is disabled for this session, in subagents as well as here.`;
  }
  const canDetach =
    ["Workflow", "SendMessage"].includes(tool) ||
    process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS !== "1";
  return background && !canDetach
    ? "InputValidationError: An unexpected parameter `run_in_background` was provided"
    : undefined;
}

/** The calls of one message. */
async function use(...steps) {
  const current = beginMessage();
  const blocks = steps.map((step, index) => ({
    type: "tool_use",
    id: `toolu_fake${messages}${index > 0 ? `_${index + 1}` : ""}`,
    name: step.use,
    input: step.input,
  }));
  const [first] = steps;
  if (first.overtakes) {
    // Porta can still be reading a long line when it gets the call itself.
    first.answer = callServer(blocks[0]);
    await pause(50);
  }
  for (const block of blocks) {
    const json = JSON.stringify(block.input);
    beginBlock(current, { ...block, input: {} }, [
      { type: "input_json_delta", partial_json: json },
    ]);
    endBlock(current, block);
  }
  endMessage(current, blocks, "tool_use");
  await Promise.all(steps.map((step, index) => run(step, blocks[index])));
}

async function run(step, block) {
  const refusal = refusalOf(step);
  if (refusal) {
    const content = `<tool_use_error>${refusal}</tool_use_error>`;
    giveResult(block.id, content, true, refusal);
    return;
  }
  const reject = (callEnded) => (err) => {
    giveResult(block.id, REJECTED, true, "User rejected tool use", {
      toolDenialKind: "user-rejected",
      toolCallEnded: callEnded,
    });
    throw err;
  };
  const asks = step.ask || mustAsk(step.use);
  if (asks) {
    const rejected = reject("stopped_before_run");
    permission = await ask(block, step).catch(rejected);
  }
  if (asks && permission.behavior !== "allow") {
    giveResult(
      block.id,
      permission.message,
      true,
      `Error: ${permission.message}`,
      { toolDenialKind: "permission-rule" },
    );
    return;
  }
  const endSubagent = step.subagent && workAsSubagent(block, step);
  if ("write" in step) fs.writeFileSync(step.write, step.content);
  if (step.hang) {
    failTool = () => giveResult(block.id, "Exit code 137", true, "Error");
    // The tool keeps the process alive, also when nobody listens any more.
    const end = Promise.race([pause(600_000), untilInterrupted()]);
    await end.catch(reject("stopped_during_run"));
  }
  if (step.takes) await pause(step.takes);
  for (const call of step.calls ?? []) await callAsSubagent(block, call);
  endSubagent?.();
  if (mcpTools.has(step.use)) {
    const called = step.answer ?? callServer(block);
    const answer = Promise.race([called, untilInterrupted()]);
    const { content, isError } = await answer.catch(
      reject("stopped_during_run"),
    );
    giveResult(block.id, content, isError, content);
    return;
  }
  if (step.background) {
    const { description, summary } = step.input;
    const task = {
      task_id: step.background,
      tool_use_id: block.id,
      description: description ?? summary,
    };
    tasks.push(task);
    listTasks();
    system("task_started", task);
    const text = `Workflow launched in background. Task ID: ${step.background}`;
    const known = ["Bash", "PowerShell"].includes(step.use)
      ? { backgroundTaskId: step.background }
      : { status: "async_launched", taskId: step.background };
    giveResult(block.id, text, false, step.result ?? known);
    return;
  }
  const output = step.error ?? step.output ?? "";
  const known = { stdout: output, stderr: "", interrupted: false };
  giveResult(block.id, output, "error" in step, step.result ?? known);
}

const NOBODY_LISTENS = {
  behavior: "deny",
  message: "Tool permission stream closed before response received",
};
let isListening = true;

async function ask(block, step) {
  if (!isListening) return NOBODY_LISTENS;
  const id = randomUUID();
  changeState("requires_action");
  print({
    type: "control_request",
    request_id: id,
    request: {
      subtype: "can_use_tool",
      tool_name: block.name,
      display_name: block.name,
      input: block.input,
      tool_use_id: block.id,
      ...step.ask,
    },
  });
  const answer = new Promise((resolve) => waiting.set(id, resolve));
  try {
    if (step.withdraw) {
      print({ type: "control_cancel_request", request_id: id });
      return { behavior: "allow" };
    }
    return await Promise.race([
      answer,
      untilInterrupted().catch((err) => {
        print({ type: "control_cancel_request", request_id: id });
        throw err;
      }),
    ]);
  } finally {
    waiting.delete(id);
    changeState("running");
  }
}

/** `refusal` tells who did not let the tool finish, and when. */
function giveResult(id, content, is_error, result, refusal = {}) {
  const { toolCallEnded: call_ended } = refusal;
  const message = {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, content, is_error }],
  };
  tell({
    type: "user",
    message,
    parent_tool_use_id: null,
    tool_use_result: result,
    ...(call_ended ? { tool_result_meta: [{ id, call_ended }] } : {}),
  });
  record({
    type: "user",
    message,
    toolUseResult: result,
    ...refusal,
  });
}

/** Returns what it does in the end. */
function workAsSubagent({ id }, { subagent: text, result, error }) {
  const task = { task_id: result?.agentId ?? `task_${id}`, tool_use_id: id };
  system("task_started", { ...task, is_backgrounded: false });
  tell({
    type: "assistant",
    message: { ...newMessage(), content: [{ type: "text", text }] },
    parent_tool_use_id: id,
  });
  const status = error ? "failed" : "completed";
  return () => system("task_notification", { ...task, status, summary: text });
}

/** The result only goes to the subagent. */
async function callAsSubagent({ id }, { use: name, input }) {
  const block = { type: "tool_use", id: `${id}_sub`, name, input };
  tell({
    type: "assistant",
    message: { ...newMessage(), content: [block] },
    parent_tool_use_id: id,
  });
  await callServer(block);
}

function endTask({ task_id, tool_use_id }, status, summary) {
  tasks = tasks.filter((task) => task.task_id !== task_id);
  system("task_notification", { task_id, tool_use_id, status, summary });
  listTasks();
}

const listTasks = () =>
  system("background_tasks_changed", {
    tasks: tasks.map(({ task_id, description }) => ({ task_id, description })),
  });

function finishTask({ finish, status = "completed" }) {
  const task = tasks.find(({ task_id }) => task_id === finish);
  const summary = `Dynamic workflow "${task.description}" ${status}`;
  endTask(task, status, summary);
  return { ...task, status, summary };
}

/** What the model gets to read about work that ended. */
const notification = ({ task_id, tool_use_id, status, summary }) =>
  [
    "<task-notification>",
    `<task-id>${task_id}</task-id>`,
    `<tool-use-id>${tool_use_id}</tool-use-id>`,
    `<status>${status}</status>`,
    `<summary>${summary}</summary>`,
    "</task-notification>",
  ].join("\n");

/** Starts another turn. */
async function notify(task) {
  await pause(50);
  needsResult = true;
  changeState("running");
  init();
  record({
    type: "user",
    message: { role: "user", content: notification(task) },
    origin: { kind: "task-notification" },
  });
}

function notifyBeside(task) {
  const commandMode = "task-notification";
  const prompt = notification(task);
  record({
    type: "attachment",
    attachment: { type: "queued_command", commandMode, prompt },
  });
}

function giveResultOfTurn(fields) {
  const { is_error = false } = fields;
  needsResult = false;
  exitCode = is_error ? 1 : 0;
  const used = {
    inputTokens: 100 * uncounted,
    outputTokens: 7 * uncounted,
    cacheReadInputTokens: 30 * uncounted,
    cacheCreationInputTokens: 20 * uncounted,
  };
  uncounted = 0;
  tell({
    type: "result",
    subtype: "success",
    is_error,
    stop_reason: null,
    model_usage_since_last_result: { [args.model ?? "claude-fake"]: used },
    ...fields,
  });
}

function fail(message, status = 400) {
  const text = `API Error: ${status} ${message}`;
  const error = {
    id: randomUUID(),
    type: "message",
    role: "assistant",
    model: "<synthetic>",
    content: [{ type: "text", text }],
    stop_reason: "stop_sequence",
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  tell({
    type: "assistant",
    message: error,
    parent_tool_use_id: null,
    error: "invalid_request",
    is_api_error_message: true,
  });
  record({ type: "assistant", message: error, isApiErrorMessage: true });
  giveResultOfTurn({ is_error: true, result: text, api_error_status: status });
}

async function play(steps) {
  for (const step of steps) {
    interruption.signal.throwIfAborted();
    if ("say" in step) await say(step);
    else if ("use" in step) await use(step);
    else if ("together" in step) await use(...step.together);
    else if ("write" in step) {
      const input = { file_path: step.write, content: step.content };
      await use({ ...step, use: "Write", input, hang: true });
    } else if ("print" in step) print(step.print);
    else if ("fail" in step) fail(step.fail, step.status);
    else if ("unstreamed" in step) canStream = false;
    else if ("wait" in step) {
      await Promise.race([pause(step.wait), untilInterrupted()]);
    } else if ("waitFor" in step) {
      while (!fs.existsSync(step.waitFor))
        await pause(10, undefined, { signal: interruption.signal });
    } else if ("finish" in step) {
      const task = finishTask(step);
      if (step.beside) notifyBeside(task);
      else if (!step.silently) await notify(task);
    } else if ("endTurn" in step) {
      giveResultOfTurn({ result: lastText });
      if (step.idle) changeState("idle");
    } else if ("unchecked" in step) {
      const reason = `Auto mode could not check some actions Claude tried, so they did not run: ${step.unchecked}. To run them, use another permission mode. [auto_mode_unchecked]`;
      giveResultOfTurn({
        is_error: true,
        result: lastText,
        errors: [reason],
      });
    }
  }
  if (needsResult) giveResultOfTurn({ result: lastText });
}

/** Claude Code does "/clear" itself, and goes on in another session. */
function clear(uuid) {
  sessionId = randomUUID();
  transcript = join(projectFolder, `${sessionId}.jsonl`);
  leaf = null;
  init();
  const say = (content, more) =>
    record({ type: "user", message: { role: "user", content }, ...more });
  const caveat = "The command below was run directly in Claude Code.";
  say(`<local-command-caveat>${caveat}</local-command-caveat>`, {
    isMeta: true,
  });
  const args = "<command-args></command-args>";
  say(`<command-name>/clear</command-name>\n${args}`, { uuid });
  const content = "<local-command-stdout></local-command-stdout>";
  record({ type: "system", subtype: "local_command", content });
  giveResultOfTurn({ result: "" });
}

async function answer({ uuid, message }) {
  const texts = message.content.flatMap((block) => block.text ?? []);
  // The model refuses these.
  if (texts.includes("")) throw new Error("A block of text is empty.");
  const text = texts.join("\n\n");
  log({ kind: "prompt", text });
  for (const { type, source } of message.content) {
    if (type !== "image") continue;
    const { media_type: mimeType, data } = source;
    log({ kind: "image", image: { mimeType, data } });
  }
  interruption = new AbortController();
  permission = {};
  needsResult = true;
  const lifecycle = (state) =>
    tell({ type: "command_lifecycle", command_uuid: uuid, state });
  changeState("running");
  lifecycle("queued");
  lifecycle("started");
  if (text === "/clear") {
    clear(uuid);
    lifecycle("completed");
    changeState("idle");
    return;
  }
  store({ type: "queue-operation", operation: "dequeue", sessionId });
  init();
  record({ type: "user", message, uuid, promptSource: "sdk" });
  // It reads these files without asking, but only looks at the last block.
  const { text: lastText = "" } = message.content.at(-1);
  for (const [, path] of lastText.matchAll(/(?:^|\s)@(\S+)/g)) {
    log({ kind: "attached", path });
  }
  const reminder =
    "<system-reminder>\nThe current date is known.\n</system-reminder>";
  record({
    type: "attachment",
    attachment: { type: "date" },
    rendered: [{ content: reminder }],
  });

  let state = "completed";
  try {
    await play(nextSteps());
  } catch (err) {
    if (!interruption.signal.aborted) throw err;
    // The turn was over, and only work in the background was left.
    if (!needsResult) return;
    const marker = {
      role: "user",
      content: [{ type: "text", text: "[Request interrupted by user]" }],
    };
    tell({ type: "user", message: marker, parent_tool_use_id: null });
    record({ type: "user", message: marker });
    const errors = ["[ede_diagnostic] result_type=user"];
    giveResultOfTurn({
      subtype: "error_during_execution",
      is_error: true,
      errors,
    });
    state = "cancelled";
  }
  lifecycle(state);
  store({ type: "last-prompt", lastPrompt: text, leafUuid: leaf, sessionId });
  changeState("idle");
}

// ── Input ──

let turn;

const MODELS = [
  {
    value: "default",
    resolvedModel: "claude-opus-5-5",
    displayName: "Default (recommended)",
    description: "Use the default model (currently Opus 5.5)",
  },
  {
    value: "opus",
    supportedEffortLevels: ["low", "high", "max"],
    resolvedModel: "claude-opus-5-5",
    displayName: "Opus",
    description: "Opus 5.5 · For complex work and everyday tasks",
  },
  {
    value: "sonnet",
    resolvedModel: "claude-sonnet-5-5",
    displayName: "Sonnet 5.5",
    description: "Most efficient for simpler tasks",
  },
];

/** What the settings of the human say. */
const chosenModel = process.env.FAKE_CLAUDE_MODEL;

function settings() {
  const { resolvedModel = chosenModel } =
    MODELS.find(({ value }) => value === (chosenModel ?? "default")) ?? {};
  return {
    effective: chosenModel ? { model: chosenModel } : {},
    sources: [],
    applied: { model: resolvedModel },
  };
}

function receive(line) {
  if (line.type === "user" && line.priority && turn) {
    log({ kind: "steer", priority: line.priority, origin: line.origin });
    tell({
      type: "command_lifecycle",
      command_uuid: line.uuid,
      state: "queued",
    });
    if (process.env.FAKE_CLAUDE_UPDATE === "later") {
      turn = turn.then(() => answer(line));
      return;
    }
    if (process.env.FAKE_CLAUDE_UPDATE === "never") return;
    const text = line.message.content.map((block) => block.text).join("\n\n");
    log({ kind: "prompt", text });
    tell({
      type: "command_lifecycle",
      command_uuid: line.uuid,
      state: "started",
    });
    record({
      type: "attachment",
      attachment: {
        type: "queued_command",
        commandMode: "prompt",
        prompt: line.message.content,
      },
    });
  } else if (line.type === "user") {
    turn = answer(line);
  } else if (
    line.type === "control_request" &&
    line.request.subtype === "initialize"
  ) {
    // A test wants to see what happens when it stays silent.
    if (process.env.FAKE_CLAUDE_MODELS === "none") return;
    print({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: line.request_id,
        response: { commands: [], models: MODELS, account: {} },
      },
    });
  } else if (
    line.type === "control_request" &&
    line.request.subtype === "get_settings"
  ) {
    print({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: line.request_id,
        response: settings(),
      },
    });
  } else if (line.type === "control_response") {
    log({ kind: "answer", response: line.response });
    waiting.get(line.response.request_id)?.(line.response.response);
  } else if (
    line.type === "control_request" &&
    line.request.subtype === "interrupt"
  ) {
    print({
      type: "control_response",
      response: { subtype: "success", request_id: line.request_id },
    });
    interruption.abort();
  }
}

// The first turn waits until the model has every tool.
await connectServers();
// Not readline, which also splits lines at U+2028.
let rest = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => {
  const lines = (rest + chunk).split("\n");
  rest = lines.pop();
  for (const line of lines) receive(JSON.parse(line));
});
// Like the real program, this finishes its turn when nobody listens any more.
process.stdin.on("end", async () => {
  isListening = false;
  for (const resolve of waiting.values()) resolve(NOBODY_LISTENS);
  await turn;
  for (const task of tasks) endTask(task, "stopped", task.description);
  await printed();
  process.exit(exitCode);
});

log({
  kind: "start",
  args: process.argv.slice(2),
  cwd,
  env: Object.keys(process.env),
});
register("busy");
