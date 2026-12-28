import { describeAdapterContract } from "../../../testing/adapter-contract.js";
import { FakeCodex } from "./fake-codex.js";

async function setup(shared: boolean) {
  const codex = new FakeCodex();
  if (shared) await codex.serve();
  let adapter = codex.adapter();
  return {
    adapter,
    cwd: codex.cwd,
    next: codex.next.bind(codex),
    prompts: codex.prompts.bind(codex),
    images: codex.images.bind(codex),
    restart: async () => {
      await adapter.close();
      adapter = codex.adapter();
      return adapter;
    },
    dispose: codex.dispose.bind(codex),
  };
}

describeAdapterContract("Codex", () => setup(false));

// Codex serves its shared server on a Unix socket.
if (process.platform !== "win32") {
  describeAdapterContract("Codex with a shared server", () => setup(true), {
    // The turn may go on there, so losing the connection is not a failure.
    crashStatus: "interrupted",
  });
}
