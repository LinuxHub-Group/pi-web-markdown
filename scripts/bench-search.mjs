// Opt-in, offline: node scripts/bench-search.mjs
// The Rust test owns and removes its synthetic library. No user library or server.
import { spawnSync } from "node:child_process";

const { error, status } = spawnSync("cargo", [
  "test", "--offline", "--locked", "--release", "--lib",
  "--manifest-path", "server-core/Cargo.toml",
  "--", "--ignored", "--exact", "search::tests::bench_search", "--nocapture",
], { cwd: new URL("../", import.meta.url), stdio: "inherit" });
if (error) throw error;
process.exitCode = status ?? 1;
