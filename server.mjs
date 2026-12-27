#!/usr/bin/env node
// Keep the Node entry point; all CLI, file and HTTP behavior lives in Rust.
import { execFileSync, spawn } from "node:child_process";

export function buildServer({ desktop = false, targetDir } = {}) {
  const name = desktop ? "pi-md-api-test" : "pi-md-server";
  const args = ["build", "--locked", "--quiet", "--manifest-path", "server-core/Cargo.toml",
    "--message-format=json-render-diagnostics", desktop ? "--example" : "--bin", name];
  if (targetDir) args.push("--target-dir", targetDir);
  // Ask Cargo for the executable path (including any custom target and .exe).
  const output = execFileSync("cargo", args, {
    cwd: import.meta.dirname, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  for (const line of output.trim().split("\n")) {
    const { target, executable } = JSON.parse(line);
    if (target?.name === name && executable) return executable;
  }
  throw new Error(`Cargo did not produce ${name}`);
}

if (import.meta.main) {
  const child = spawn(buildServer(), process.argv.slice(2), {
    stdio: ["pipe", "inherit", "inherit"],
    env: { ...process.env, PI_MD_EXIT_ON_STDIN_CLOSE: "1" },
  });
  child.on("exit", code => { process.exitCode = code ?? 1; });
}
