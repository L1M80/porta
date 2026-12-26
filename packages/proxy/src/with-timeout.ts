import { AdapterError } from "./adapters/types.js";

const notInTime = (name: string) =>
  new AdapterError("agent_unavailable", `${name} did not answer in time.`);

/** Gives up waiting for an agent. The work itself is not stopped. */
export function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  name = "The agent",
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(notInTime(name)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
