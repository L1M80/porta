/** Asks Claude Code for its models. It needs no prompt and no session for that. */

import { homedir } from "node:os";
import type { AgentModels } from "../../contract/index.js";
import { withTimeout } from "../../with-timeout.js";
import { AgentProcess, type AgentCommand } from "../agent-process.js";
import { AdapterError } from "../types.js";
import { asRecord, asRecords, asText, asTexts, type Json } from "./json.js";

const ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  // It only answers, so nothing else has to start.
  "--no-session-persistence",
  "--strict-mcp-config",
  `--settings=${JSON.stringify({ disableAllHooks: true })}`,
];
/** An older version refuses the second one, and that is an answer as well. */
const QUESTIONS = ["initialize", "get_settings"];

export async function readModels(
  { command, args = [], env }: AgentCommand & { env: NodeJS.ProcessEnv },
  timeoutMs: number,
): Promise<AgentModels> {
  let agent: AgentProcess | undefined;
  const answers = new Promise<Map<unknown, Json>>((resolve, reject) => {
    const known = new Map<unknown, Json>();
    agent = new AgentProcess({
      command,
      args: [...args, ...ARGS],
      cwd: homedir(),
      env,
      onMessage: ({ type, response }) => {
        if (type !== "control_response") return;
        const { request_id, response: answer } = asRecord(response);
        known.set(request_id, asRecord(answer));
        if (known.size === QUESTIONS.length) resolve(known);
      },
      onExit: (reason) =>
        reject(
          new AdapterError(
            "agent_unavailable",
            `Claude Code did not say which models it has. ${reason}`,
          ),
        ),
    });
    for (const subtype of QUESTIONS) {
      agent.send({
        type: "control_request",
        request_id: subtype,
        request: { subtype },
      });
    }
  });
  try {
    const known = await withTimeout(answers, timeoutMs, "Claude Code");
    const found = asRecords(known.get("initialize")?.models);
    const { effective, applied } = known.get("get_settings") ?? {};
    const isSet = asRecord(effective).model;
    const isUsed = asRecord(applied).model;
    // The settings can name one in other words than the list.
    const usual =
      found.find(({ value }) => value === isSet) ??
      found.find(({ resolvedModel }) => resolvedModel === isUsed);
    return {
      models: found.map(
        ({ value, displayName, description, supportedEffortLevels }) => {
          const efforts = asTexts(supportedEffortLevels).map((level) => ({
            level,
          }));
          return {
            id: asText(value),
            name: asText(displayName),
            description: asText(description),
            ...(efforts.length ? { efforts } : {}),
          };
        },
      ),
      usual: usual && asText(usual.value),
    };
  } finally {
    void agent?.stop();
  }
}
