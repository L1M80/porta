import { AdapterError, toRunError } from "../adapters/types.js";

/** A request the hub refuses, with the reason for the person who made it. */
export class HubError extends Error {
  readonly status: 400 | 404 | 409 | 503;
  readonly code: string;

  constructor(status: HubError["status"], code: string, message: string) {
    super(message);
    this.name = "HubError";
    this.status = status;
    this.code = code;
  }
}

export const invalid = (message: string) =>
  new HubError(400, "invalid", message);
export const notFound = (what: string) =>
  new HubError(404, "not_found", `Porta could not find this ${what}.`);
export const conflict = (code: string, message: string) =>
  new HubError(409, code, message);

export function fromAdapter(err: unknown): HubError {
  if (err instanceof HubError) return err;
  const { code, message } = toRunError(err);
  const unreachable =
    code === "environment_offline" ||
    code === "connection_lost" ||
    code === "agent_unavailable";
  const status = code === "session_not_found" ? 404 : unreachable ? 503 : 409;
  return new HubError(
    status,
    err instanceof AdapterError ? code : "agent_error",
    message,
  );
}
