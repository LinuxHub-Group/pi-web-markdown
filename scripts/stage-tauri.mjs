#!/usr/bin/env node
// Stages the built UI for compile-time embedding:
//   src-tauri/resources/dist/   embedded into the exe by src-tauri/src/lib.rs (include_dir!)
// This folder is a build input only; it is not shipped next to the executable.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const res = path.join(root, "src-tauri", "resources");
const dist = path.join(root, "dist");

if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error("[stage] dist/index.html not found; run npm run build first");
  process.exit(1);
}

// The resources folder is a generated build artifact (it used to hold a ~97 MB
// node.exe); on Windows remove it with rmdir so shells that wrap rmSync in a
// recycle-bin shim do not time out moving it to the trash.
if (fs.existsSync(res)) {
  if (process.platform === "win32") {
    spawnSync("cmd", ["/c", "rmdir", "/s", "/q", res], { stdio: "ignore" });
  } else {
    fs.rmSync(res, { recursive: true, force: true });
  }
}
fs.mkdirSync(res, { recursive: true });
fs.cpSync(dist, path.join(res, "dist"), { recursive: true });

console.log(`[stage] resources -> ${res}`);
