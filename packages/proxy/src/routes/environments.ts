/** /api/environments: the machines whose agents Porta can use. */

import { Hono } from "hono";
import type { EnvironmentsResponse } from "../contract/index.js";
import type { AgentDirectory } from "../environments/types.js";
import { handleHubError } from "./guard.js";

export function environmentRoutes(agents: AgentDirectory): Hono {
  const app = new Hono();
  app.onError(handleHubError);

  app.get("/", async (c) => {
    const response: EnvironmentsResponse = {
      environments: await agents.list(),
    };
    return c.json(response);
  });

  return app;
}
