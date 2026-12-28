import { exec } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Stands in for pnpm. The proxy writes down its environment and ends, which
 * also ends the script. The web app goes on until the folder of the test is gone.
 */
const PNPM = `#!/usr/bin/env node
const { existsSync, writeFileSync } = require("node:fs");
if (process.argv.includes("@porta/proxy")) {
  writeFileSync("proxy.json", JSON.stringify(process.env));
} else {
  setInterval(() => existsSync("pnpm") || process.exit(), 20);
}
`;
const TAILSCALE = "#!/bin/sh\necho 100.64.0.7\n";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "porta-scripts-"));
  await writeFile(join(folder, "pnpm"), PNPM, { mode: 0o755 });
  await writeFile(join(folder, "tailscale"), TAILSCALE, { mode: 0o755 });
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** Names of the variables that the proxy gets when a command starts it. */
async function variablesFrom(command: string): Promise<string[]> {
  const env = { PATH: `${folder}${delimiter}${process.env.PATH}` };
  await promisify(exec)(command, { cwd: folder, env });
  const file = join(folder, "proxy.json");
  const variables = Object.keys(JSON.parse(await readFile(file, "utf8")));
  await rm(file);
  return variables;
}

// Agents get the environment of the proxy, and hand it on to what they start.
describe.skipIf(process.platform === "win32")("the start script", () => {
  it.each(["dev", "dev-tailscale", "start-prod"])(
    "%s gives the proxy no variables but Porta's own",
    async (name) => {
      const script = new URL(
        `../../../../scripts/${name}.mjs`,
        import.meta.url,
      );
      const plain = await variablesFrom("pnpm @porta/proxy");
      const started = await variablesFrom(
        `"${process.execPath}" "${fileURLToPath(script)}"`,
      );
      const added = started.filter((variable) => !plain.includes(variable));
      expect(added.filter((name) => !name.startsWith("PORTA_"))).toEqual([]);
    },
  );
});
