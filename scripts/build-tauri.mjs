#!/usr/bin/env node
// Builds the Tauri 2 Windows desktop app:
//   default: portable single-file exe -> src-tauri/target/release/pi-web-markdown.exe
//            (Tauri shell + embedded file server + build-time embedded UI)
//   --bundles nsis: additionally builds the NSIS installer under
//            src-tauri/target/release/bundle/nsis/
// Nothing else is needed next to the portable exe: copying just the exe to another PC works.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";

function run(label, command, args, options = {}) {
  console.log(`[tauri-build] ${label}`);
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", ...options });
  if (result.status !== 0) {
    console.error(`[tauri-build] ${label} failed (${result.status ?? result.error})`);
    process.exit(result.status || 1);
  }
}

// Rewrite build-machine paths that rustc embeds in the binary (panic locations,
// debug info): user profile, Cargo home / registry mirror, and the repo path.
// rustc lets the LAST matching prefix win, so the broadest mappings go first
// and the most specific (the registry source directory) goes last.
function privacyFlags() {
  const home = os.homedir();
  const cargoHome = process.env.CARGO_HOME || path.join(home, ".cargo");
  const placeholder = isWin ? "C:\\build" : "/build";
  const flags = [];
  flags.push(`--remap-path-prefix=${root}=${path.join(placeholder, "pi-md")}`);
  flags.push(`--remap-path-prefix=${home}=${placeholder}`);
  flags.push(`--remap-path-prefix=${cargoHome}=${path.join(placeholder, "cargo")}`);
  const registrySrc = path.join(cargoHome, "registry", "src");
  try {
    for (const entry of fs.readdirSync(registrySrc, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        flags.push(`--remap-path-prefix=${path.join(registrySrc, entry.name)}=crates`);
      }
    }
  } catch {
    // no extracted registry sources — nothing to remap there
  }
  return flags;
}

function buildEnv() {
  const existing = (process.env.RUSTFLAGS || "").trim();
  const tokens = existing ? existing.split(/\s+/) : [];
  const encoded = [...tokens, ...privacyFlags()].join("\x1f");
  const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: encoded };
  delete env.RUSTFLAGS;
  return env;
}

run("vite build", process.execPath, [path.join(root, "node_modules", "vite", "bin", "vite.js"), "build"]);
run("stage resources", process.execPath, [path.join(root, "scripts", "stage-tauri.mjs")]);

const tauriCli = path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const extra = process.argv.slice(2);
// `--bundles ...` asks Tauri to package installers; otherwise skip bundling and
// just produce the portable exe. Keeping the same rustflags in both modes lets
// the bundling pass reuse the already-compiled binary from cache.
const bundling = extra.some((arg) => arg === "--bundles" || arg.startsWith("--bundles="));
const tauriArgs = ["build", ...(bundling ? [] : ["--no-bundle"]), ...extra];
run("tauri build", process.execPath, [tauriCli, ...tauriArgs], { env: buildEnv() });

const builtExe = path.join(root, "src-tauri", "target", "release", "pi-web-markdown.exe");
if (!fs.existsSync(builtExe)) {
  console.error("[tauri-build] built exe not found:", builtExe);
  process.exit(1);
}

const exeSize = fs.statSync(builtExe).size;
console.log(`[tauri-build] done -> ${builtExe} (${(exeSize / 1024 / 1024).toFixed(1)} MB exe)`);
