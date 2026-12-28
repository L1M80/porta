import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { API_PORT, stopProcess, waitForHttp } from "./appHarness";

const PROXY_ROOT = resolve(import.meta.dirname, "../../../proxy");

/** A real Porta server in its own process, with agents that follow a script. */
export class ScriptedServer {
  private folder = "";
  private process: ChildProcess | null = null;

  async start() {
    this.folder ||= await mkdtemp(join(tmpdir(), "porta-e2e-server-"));
    this.process = spawn(
      globalThis.process.execPath,
      [
        "--import",
        "tsx",
        "src/testing/scripted-server.ts",
        String(API_PORT),
        this.folder,
      ],
      {
        cwd: PROXY_ROOT,
        // Keeps the developer's own conversations out of the test.
        env: { ...globalThis.process.env, HOME: this.folder },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    await waitForHttp(`http://127.0.0.1:${API_PORT}/api/health`, 20_000);
  }

  /** Starts again with what was stored. The agents have forgotten it all. */
  async restart() {
    await stopProcess(this.process);
    await this.start();
  }

  async stop() {
    await stopProcess(this.process);
    await rm(this.folder, { recursive: true, force: true });
  }
}
