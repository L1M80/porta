import { describeAdapterContract } from "../../../testing/adapter-contract.js";
import { AntigravityHarness } from "./harness.js";

describeAdapterContract(
  "Antigravity",
  () => AntigravityHarness.create({ timing: { lostMs: 400 } }),
  { crashStatus: "interrupted" },
);
