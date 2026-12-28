import {
  hasAliveSignal,
  isAntigravityExecutable,
  parseLsofPorts,
  parsePsCandidates,
  runCommand,
} from "./shared.js";
import type { PlatformAdapter } from "./types.js";

export const darwinAdapter: PlatformAdapter = {
  id: "darwin",

  async isPidAlive(pid) {
    if (!hasAliveSignal(pid)) return false;

    try {
      const comm = await runCommand("ps", ["-p", String(pid), "-o", "comm="]);
      return comm.includes("language_server") || isAntigravityExecutable(comm);
    } catch {
      return false;
    }
  },

  async discoverFromProcess() {
    try {
      const output = await runCommand("ps", ["-axo", "pid=,args="]);
      return parsePsCandidates(output);
    } catch {
      return [];
    }
  },

  async discoverPortsForPid(pid) {
    try {
      const output = await runCommand("lsof", [
        "-nP",
        "-iTCP",
        "-sTCP:LISTEN",
        "-a",
        "-p",
        String(pid),
      ]);
      return parseLsofPorts(output);
    } catch {
      return [];
    }
  },
};
