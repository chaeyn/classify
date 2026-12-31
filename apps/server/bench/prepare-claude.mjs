import process from "node:process";
import { claudeAdapterCommand, setAdapterRoot } from "../dist/providers/agent/adapter.js";

if (!process.env.MARU_HOME) throw new Error("missing benchmark data directory");
setAdapterRoot(process.env.MARU_HOME);
await claudeAdapterCommand();
