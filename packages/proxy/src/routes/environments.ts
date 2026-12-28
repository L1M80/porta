/** /api/environments: the machines whose agents Porta can use. */

import { Hono } from "hono";
import type {
  AddEnvironmentRequest,
  AddEnvironmentResponse,
  AgentModelsResponse,
  EnvironmentsResponse,
} from "../contract/index.js";
import type { AgentDirectory } from "../environments/types.js";
import type { EnvironmentStore } from "../environments/index.js";
import { fromAdapter, invalid, notFound } from "../hub/errors.js";
import { saved, type ThreadHub } from "../hub/thread-hub.js";
import { limitedText, object } from "../parse.js";
import { withTimeout } from "../with-timeout.js";
import { handleHubError, limitBody, readBody } from "./guard.js";

/** Some agents have to start a program for the answer. */
const MODELS_TIMEOUT_MS = 20_000;

const addRequest = object<AddEnvironmentRequest>({ name: limitedText(60) });

export function environmentRoutes(
  agents: AgentDirectory,
  store: EnvironmentStore,
  hub: ThreadHub,
): Hono {
  const app = new Hono();
  app.onError(handleHubError);
  app.use("*", limitBody);

  app.get("/", async (c) => {
    const response: EnvironmentsResponse = {
      environments: await agents.list(),
      problem: agents.problem,
    };
    return c.json(response);
  });

  app.get("/:environmentId/agents/:adapterId/models", async (c) => {
    const agent = agents.find(c.req.param());
    if (!agent) throw notFound("agent");
    try {
      const response: AgentModelsResponse = await withTimeout(
        agent.models(),
        MODELS_TIMEOUT_MS,
        agent.name,
      );
      return c.json(response);
    } catch (err) {
      throw fromAdapter(err);
    }
  });

  app.post("/", async (c) => {
    const { name } = await readBody(c, addRequest);
    if (!name.trim()) throw invalid("Give the machine a name.");
    // Two servers that write the same file would undo each other's changes.
    hub.assertAvailable();
    const response: AddEnvironmentResponse = saved(() =>
      store.add(name.trim()),
    );
    return c.json(response, 201);
  });

  app.delete("/:id", (c) => {
    hub.assertAvailable();
    const isKnown = saved(() => store.remove(c.req.param("id")));
    if (!isKnown) throw notFound("machine");
    return c.json({ ok: true });
  });

  return app;
}
