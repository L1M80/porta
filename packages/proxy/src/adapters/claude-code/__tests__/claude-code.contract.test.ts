import { describeAdapterContract } from "../../../testing/adapter-contract.js";
import { ClaudeHarness } from "./harness.js";

describeAdapterContract("Claude Code", async () => new ClaudeHarness());
