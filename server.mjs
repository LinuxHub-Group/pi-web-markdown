#!/usr/bin/env node
// Pi MD local server: serves the built reader UI and the files under one root folder.
// No dependencies beyond Node 22 built-ins.

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, "dist");

// ---------- CLI ----------
function parseArgs(argv) {
  const opts = { port: Number(process.env.PI_MD_PORT || 30142), host: process.env.PI_MD_HOSTNAME || "127.0.0.1", open: true, root: null };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === "--port" || a === "-p") && args[i + 1]) { opts.port = Number(args[++i]); continue; }
    if (a.startsWith("--port=")) { opts.port = Number(a.slice(7)); continue; }
    if ((a === "--hostname" || a === "-H") && args[i + 1]) { opts.host = args[++i]; continue; }
    if (a.startsWith("--hostname=")) { opts.host = a.slice(11); continue; }
    if (a === "--no-open") { opts.open = false; continue; }
    if (a === "--help" || a === "-h") { printHelp(); process.exit(0); }
    if (!a.startsWith("-") && !opts.root) { opts.root = a; continue; }
    // A second positional is an unknown extra; ignore quietly.
  }
  if (process.env.PI_MD_NO_OPEN === "1") opts.open = false;
  return opts;
}

function printHelp() {
  console.log(`Pi MD — local Markdown reader

Usage:
  node server.mjs [folder] [options]

Options:
  -p, --port <port>         server port (default 30142, env PI_MD_PORT)
  -H, --hostname <host>     bind address (default 127.0.0.1, env PI_MD_HOSTNAME)
      --no-open             do not open the browser (env PI_MD_NO_OPEN=1)
  -h, --help                show this help

Examples:
  node server.mjs D:\\notes
  node server.mjs "D:\\My Docs" --port 8080 --no-open`);
}

const opts = parseArgs(process.argv);
const ROOT = path.resolve(opts.root || process.env.PI_MD_ROOT || process.cwd());

if (!fs.existsSync(ROOT) || !fs.statSync(ROOT).isDirectory()) {
  console.error(`[pi-md] Folder not found: ${ROOT}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
  console.error(`[pi-md] The UI is not built yet. Run "npm install" then "npm run build" in ${__dirname}`);
  process.exit(1);
}

let ROOT_REAL = fs.realpathSync(ROOT);
let ROOT_NAME = path.basename(ROOT_REAL) || ROOT_REAL;

// ---------- helpers ----------
const SKIP_DIRS = new Set(["node_modules", ".git", ".hg", ".svn", "$RECYCLE.BIN", "System Volume Information"]);

const MIME = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", cjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json; charset=utf-8", map: "application/json; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  pdf: "application/pdf", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  wasm: "application/wasm", txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8",
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov"]);
const MARKDOWN_EXTS = new Set(["md", "markdown", "mdown", "mkd", "mdx"]);
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_TREE_ENTRIES = 20000;

const EXT_TO_LANGUAGE = {
  ts: "typescript", tsx: "tsx", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
  py: "python", rb: "ruby", php: "php", lua: "lua", pl: "perl", r: "r",
  go: "go", rs: "rust", java: "java", kt: "kotlin", kts: "kotlin", swift: "swift",
  scala: "scala", groovy: "groovy", gradle: "groovy", dart: "dart", zig: "zig",
  c: "c", cpp: "cpp", h: "c", hpp: "cpp", cs: "csharp", mm: "objectivec",
  ex: "elixir", exs: "elixir", hs: "haskell", ml: "ocaml", clj: "clojure", nix: "nix",
  html: "html", htm: "html", vue: "markup", svelte: "markup", astro: "markup",
  css: "css", scss: "scss", less: "less",
  json: "json", jsonl: "json", yaml: "yaml", yml: "yaml",
  toml: "toml", ini: "ini", cfg: "ini", properties: "properties",
  xml: "xml", md: "markdown", mdx: "markdown", tex: "latex",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  ps1: "powershell", psm1: "powershell", bat: "batch", cmd: "batch",
  sql: "sql", graphql: "graphql", gql: "graphql", proto: "protobuf",
  dockerfile: "dockerfile", tf: "hcl", hcl: "hcl", diff: "diff", patch: "diff",
  env: "bash", gitignore: "bash", txt: "text", cmake: "cmake", log: "text", csv: "text", tsv: "text",
};

function extOf(name) {
  const base = path.basename(name).toLowerCase();
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1) : base;
}

function languageOf(name) {
  const base = path.basename(name).toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base === "cmakelists.txt") return "cmake";
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : base;
  return EXT_TO_LANGUAGE[ext] || "text";
}

/** Resolves a client-supplied path (relative to root or absolute) and confines it to ROOT. */
function resolveInside(inputPath) {
  if (typeof inputPath !== "string" || inputPath.length === 0) return null;
  const cleaned = inputPath.replace(/\\/g, "/");
  const candidate = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(ROOT_REAL, cleaned);
  const rel = path.relative(ROOT_REAL, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return candidate;
}

function toPosix(p) {
  return p.replace(/\\/g, "/");
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(text);
}

// ---------- tree ----------
let treeCounter = 0;
async function listDir(absDir, relDir, counter) {
  let dirents;
  try {
    dirents = await fsp.readdir(absDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs = [];
  const files = [];
  for (const d of dirents) {
    if (++counter.count > MAX_TREE_ENTRIES) break;
    const name = d.name;
    if (name.startsWith(".")) continue;
    if (d.isDirectory() && SKIP_DIRS.has(name)) continue;
    const childAbs = path.join(absDir, name);
    const childRel = relDir ? `${relDir}/${name}` : name;
    if (d.isDirectory()) {
      dirs.push({ name, path: childRel, type: "dir", children: null });
    } else if (d.isFile()) {
      let size = 0;
      try { size = (await fsp.stat(childAbs)).size; } catch { /* ignore */ }
      files.push({ name, path: childRel, type: "file", size });
    }
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  dirs.sort((a, b) => collator.compare(a.name, b.name));
  files.sort((a, b) => collator.compare(a.name, b.name));
  return [...dirs, ...files];
}

async function buildTree() {
  const counter = { count: 0 };
  async function walk(absDir, relDir) {
    const entries = await listDir(absDir, relDir, counter);
    for (const entry of entries) {
      if (entry.type === "dir") {
        entry.children = await walk(path.join(absDir, entry.name), entry.path);
      }
    }
    return entries;
  }
  return walk(ROOT_REAL, "");
}

// ---------- watch (SSE) ----------
const sseClients = new Set();
let pendingChanges = new Map(); // relPath (posix) or "" for root -> null
let changeTimer = null;

function flushChanges() {
  changeTimer = null;
  if (sseClients.size === 0) { pendingChanges.clear(); return; }
  const payload = JSON.stringify({ paths: [...pendingChanges.keys()] });
  pendingChanges.clear();
  for (const res of sseClients) {
    try { res.write(`event: change\ndata: ${payload}\n\n`); } catch { /* drop */ }
  }
}

function queueChange(relPath) {
  pendingChanges.set(relPath);
  if (!changeTimer) changeTimer = setTimeout(flushChanges, 180);
}

let watcher = null;
let pollFallback = null;
const mtimeCache = new Map();

function relativeFromRoot(absPath) {
  const rel = path.relative(ROOT_REAL, absPath);
  return toPosix(rel);
}

function startWatching() {
  try {
    watcher = fs.watch(ROOT_REAL, { recursive: true }, (eventType, filename) => {
      if (!filename) { queueChange(""); return; }
      const name = String(filename);
      const firstSeg = name.split(/[\\/]/)[0];
      if (firstSeg.startsWith(".") || SKIP_DIRS.has(firstSeg)) return;
      queueChange(toPosix(name));
    });
    watcher.on("error", () => { /* fall through to polling */ });
    return;
  } catch {
    // Recursive watching is unavailable on some platforms (Linux); poll instead.
  }
  const scan = async () => {
    try {
      const stack = [ROOT_REAL];
      let n = 0;
      while (stack.length && n < 5000) {
        const dir = stack.pop();
        const ents = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const d of ents) {
          if (d.name.startsWith(".") || (d.isDirectory() && SKIP_DIRS.has(d.name))) continue;
          const abs = path.join(dir, d.name);
          if (d.isDirectory()) { stack.push(abs); continue; }
          if (!d.isFile()) continue;
          n++;
          const st = await fsp.stat(abs).catch(() => null);
          if (!st) continue;
          const key = toPosix(abs);
          const prev = mtimeCache.get(key);
          if (prev !== undefined && prev !== st.mtimeMs) queueChange(relativeFromRoot(abs));
          mtimeCache.set(key, st.mtimeMs);
        }
      }
      for (const key of [...mtimeCache.keys()]) {
        if (!fs.existsSync(key)) { mtimeCache.delete(key); queueChange(relativeFromRoot(key)); }
      }
    } catch { /* ignore */ }
  };
  void scan();
  pollFallback = setInterval(scan, 1500);
}

function stopWatching() {
  try { watcher?.close(); } catch { /* ignore */ }
  watcher = null;
  if (pollFallback) { clearInterval(pollFallback); pollFallback = null; }
  if (changeTimer) { clearTimeout(changeTimer); changeTimer = null; }
  pendingChanges.clear();
  mtimeCache.clear();
}

// ---------- runtime root switch (desktop shell only) ----------
// The desktop app keeps one server on one origin for its whole lifetime, so
// settings stored in localStorage survive opening another folder. Only requests
// carrying the per-process token from PI_MD_CONTROL_TOKEN may switch the root.
const CONTROL_TOKEN = process.env.PI_MD_CONTROL_TOKEN || "";

function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error("Body too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

async function handleSetRoot(req, res) {
  if (req.method !== "POST") { sendJson(res, 405, { error: "Method not allowed" }); return; }
  if (!CONTROL_TOKEN || req.headers["x-pi-md-token"] !== CONTROL_TOKEN) { sendJson(res, 403, { error: "Forbidden" }); return; }
  let body;
  try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { error: String(err.message || err) }); return; }
  const next = body && typeof body.root === "string" ? path.resolve(body.root) : "";
  let real;
  try {
    if (!next || !(await fsp.stat(next)).isDirectory()) throw new Error("not a folder");
    real = await fsp.realpath(next);
  } catch { sendJson(res, 400, { error: "Folder not found", root: next }); return; }
  if (real !== ROOT_REAL) {
    stopWatching();
    ROOT_REAL = real;
    ROOT_NAME = path.basename(real) || real;
    startWatching();
    // Drop stale event streams from the previous folder; the client's EventSource reconnects.
    for (const client of sseClients) { try { client.end(); } catch { /* ignore */ } }
    sseClients.clear();
  }
  sendJson(res, 200, { root: ROOT_REAL, name: ROOT_NAME });
}

// ---------- static files ----------
function contentTypeFor(file) {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  return MIME[ext] || "application/octet-stream";
}

async function serveStatic(req, res, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { sendText(res, 400, "Bad request"); return; }
  let rel = decoded.replace(/^\/+/, "");
  if (rel === "") rel = "index.html";
  let file = path.resolve(DIST_DIR, rel);
  if (!file.startsWith(DIST_DIR)) { sendText(res, 403, "Forbidden"); return; }
  let stat = await fsp.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) {
    // SPA fallback for routes without a file extension.
    if (!path.extname(rel)) {
      file = path.join(DIST_DIR, "index.html");
      stat = await fsp.stat(file).catch(() => null);
    }
  }
  if (!stat || !stat.isFile()) { sendText(res, 404, "Not found"); return; }
  const headers = {
    "Content-Type": contentTypeFor(file),
    "Content-Length": stat.size,
    "Cache-Control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
  };
  res.writeHead(200, headers);
  if (req.method === "HEAD") { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}

// ---------- raw file server (/api/files/<encoded>?type=read) ----------
async function serveRawFile(req, res, urlObj, encodedPath) {
  let segments;
  try {
    segments = encodedPath.split("/").filter(Boolean).map(decodeURIComponent);
  } catch { sendText(res, 400, "Bad path"); return; }
  let joined = segments.join("/");
  // Windows drive paths ("D:/...") and UNC roots arrive absolute; everything else is relative to the root.
  const abs = /^[A-Za-z]:\//.test(joined) || joined.startsWith("//");
  const finalAbs = abs ? path.resolve(joined) : resolveInside(joined);
  if (!finalAbs) { sendText(res, 403, "Forbidden"); return; }
  let real;
  try { real = await fsp.realpath(finalAbs); } catch { sendText(res, 404, "Not found"); return; }
  const relCheck = path.relative(ROOT_REAL, real);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) { sendText(res, 403, "Forbidden"); return; }
  let stat;
  try { stat = await fsp.stat(real); } catch { sendText(res, 404, "Not found"); return; }
  if (!stat.isFile()) { sendText(res, 404, "Not found"); return; }

  const type = contentTypeFor(real);
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      let start = m[1] === "" ? null : Number(m[1]);
      let end = m[2] === "" ? null : Number(m[2]);
      if (start === null && end !== null) { start = Math.max(0, stat.size - end); end = stat.size - 1; }
      if (start === null) start = 0;
      if (end === null || end >= stat.size) end = stat.size - 1;
      if (start > end || start >= stat.size) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Type": type,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Cache-Control": "no-cache",
      });
      fs.createReadStream(real, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  });
  if (req.method === "HEAD") { res.end(); return; }
  fs.createReadStream(real).pipe(res);
}

// ---------- file write (JSON) ----------
// Saving is JSON-only so a cross-origin page cannot trigger it with a simple form post.
async function handleWriteFile(req, res) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) { sendJson(res, 415, { error: "Content-Type must be application/json" }); return; }
  let body;
  try { body = await readJsonBody(req, MAX_TEXT_BYTES + 65536); }
  catch (err) { sendJson(res, 413, { error: String(err.message || err) }); return; }
  const rel = body && typeof body.path === "string" ? body.path : "";
  const content = body && typeof body.content === "string" ? body.content : null;
  if (!rel || content === null) { sendJson(res, 400, { error: "path and content are required" }); return; }
  const abs = resolveInside(rel);
  if (!abs) { sendJson(res, 403, { error: "Forbidden" }); return; }
  let real;
  try { real = await fsp.realpath(abs); } catch { sendJson(res, 404, { error: "Not found" }); return; }
  const relCheck = path.relative(ROOT_REAL, real);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) { sendJson(res, 403, { error: "Forbidden" }); return; }
  let stat;
  try { stat = await fsp.stat(real); } catch { sendJson(res, 404, { error: "Not found" }); return; }
  if (!stat.isFile()) { sendJson(res, 400, { error: "Not a file" }); return; }
  const ext = extOf(real);
  if (!MARKDOWN_EXTS.has(ext) && ext !== "txt") { sendJson(res, 415, { error: "Only markdown and text files can be edited here" }); return; }
  if (Buffer.byteLength(content, "utf8") > MAX_TEXT_BYTES) { sendJson(res, 413, { error: "File too large to save" }); return; }
  try {
    await fsp.writeFile(real, content, "utf8");
  } catch (err) {
    sendJson(res, 500, { error: String(err && err.message || err) });
    return;
  }
  const next = await fsp.stat(real).catch(() => null);
  sendJson(res, 200, { ok: true, size: next && next.size, mtime: next && next.mtimeMs });
}

// ---------- create / rename inside the root ----------
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function isValidEntryName(name) {
  if (typeof name !== "string" || name.length === 0 || name.length > 255) return false;
  if (name === "." || name === ".." || name.startsWith(".") || name.startsWith(" ")) return false;
  if (name.endsWith(".") || name.endsWith(" ")) return false;
  if (/[<>:"|?*\\/\x00-\x1f\x7f]/.test(name)) return false;
  const stem = name.split(".")[0];
  return !WIN_RESERVED.test(stem);
}

function splitNewPath(input) {
  if (typeof input !== "string" || input.length === 0) return null;
  const cleaned = input.replace(/\\/g, "/");
  if (cleaned.startsWith("/") || /^[A-Za-z]:\//.test(cleaned)) return null;
  const parts = cleaned.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  const name = parts.pop();
  if (!isValidEntryName(name)) return null;
  return { parentRel: parts.join("/"), name };
}

async function resolveExistingDir(parentRel) {
  const abs = parentRel ? resolveInside(parentRel) : ROOT_REAL;
  if (!abs) return null;
  let real;
  try { real = await fsp.realpath(abs); } catch { return null; }
  const relCheck = path.relative(ROOT_REAL, real);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) return null;
  const stat = await fsp.stat(real).catch(() => null);
  if (!stat || !stat.isDirectory()) return null;
  return real;
}

// Creation and renaming are JSON-only so a cross-origin page cannot trigger them with a simple form post.
async function handleCreateEntry(req, res, asDir) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) { sendJson(res, 415, { error: "Content-Type must be application/json", code: "bad_content_type" }); return; }
  let body;
  try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { error: String(err.message || err), code: "invalid_json" }); return; }
  const split = splitNewPath(body && body.path);
  if (!split) { sendJson(res, 400, { error: "Invalid name", code: "invalid_name" }); return; }
  const parent = await resolveExistingDir(split.parentRel);
  if (!parent) { sendJson(res, 404, { error: "Parent folder not found", code: "not_found" }); return; }
  const target = path.join(parent, split.name);
  if (await fsp.lstat(target).catch(() => null)) { sendJson(res, 409, { error: "Already exists", code: "exists" }); return; }
  try {
    if (asDir) await fsp.mkdir(target);
    else await fsp.writeFile(target, "", { encoding: "utf8", flag: "wx" });
  } catch (err) {
    if (err && err.code === "EEXIST") { sendJson(res, 409, { error: "Already exists", code: "exists" }); return; }
    sendJson(res, 500, { error: String(err && err.message || err), code: "failed" });
    return;
  }
  const outRel = toPosix(path.relative(ROOT_REAL, target));
  sendJson(res, 200, { ok: true, path: outRel, type: asDir ? "dir" : "file" });
}

async function handleRename(req, res) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) { sendJson(res, 415, { error: "Content-Type must be application/json", code: "bad_content_type" }); return; }
  let body;
  try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { error: String(err.message || err), code: "invalid_json" }); return; }
  const rel = body && typeof body.path === "string" ? body.path : "";
  const name = body && typeof body.name === "string" ? body.name : "";
  if (!rel || !name) { sendJson(res, 400, { error: "path and name are required", code: "invalid_name" }); return; }
  if (!isValidEntryName(name)) { sendJson(res, 400, { error: "Invalid name", code: "invalid_name" }); return; }
  const abs = resolveInside(rel);
  if (!abs) { sendJson(res, 403, { error: "Forbidden", code: "forbidden" }); return; }
  let real;
  try { real = await fsp.realpath(abs); } catch { sendJson(res, 404, { error: "Not found", code: "not_found" }); return; }
  const relCheck = path.relative(ROOT_REAL, real);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) { sendJson(res, 403, { error: "Forbidden", code: "forbidden" }); return; }
  const oldRel = toPosix(relCheck);
  if (!oldRel) { sendJson(res, 403, { error: "The root folder cannot be renamed", code: "forbidden" }); return; }
  if (path.basename(real) === name) { sendJson(res, 200, { ok: true, from: oldRel, to: oldRel }); return; }
  const target = path.join(path.dirname(real), name);
  const existing = await fsp.realpath(target).catch(() => null);
  if (existing) {
    const same = process.platform === "win32"
      ? toPosix(existing).toLowerCase() === toPosix(real).toLowerCase()
      : existing === real;
    if (!same) { sendJson(res, 409, { error: "Already exists", code: "exists" }); return; }
  } else if (await fsp.lstat(target).catch(() => null)) {
    sendJson(res, 409, { error: "Already exists", code: "exists" }); return;
  }
  try {
    await fsp.rename(real, target);
  } catch (err) {
    sendJson(res, 500, { error: String(err && err.message || err), code: "failed" });
    return;
  }
  sendJson(res, 200, { ok: true, from: oldRel, to: toPosix(path.relative(ROOT_REAL, target)) });
}

// Deleting is JSON-only for the same reason as create / rename above.
async function handleDelete(req, res) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) { sendJson(res, 415, { error: "Content-Type must be application/json", code: "bad_content_type" }); return; }
  let body;
  try { body = await readJsonBody(req); } catch (err) { sendJson(res, 400, { error: String(err.message || err), code: "invalid_json" }); return; }
  const rel = body && typeof body.path === "string" ? body.path : "";
  if (!rel) { sendJson(res, 400, { error: "path is required", code: "invalid_path" }); return; }
  const abs = resolveInside(rel);
  if (!abs) { sendJson(res, 403, { error: "Forbidden", code: "forbidden" }); return; }
  let real;
  try { real = await fsp.realpath(abs); } catch { sendJson(res, 404, { error: "Not found", code: "not_found" }); return; }
  const relCheck = path.relative(ROOT_REAL, real);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) { sendJson(res, 403, { error: "Forbidden", code: "forbidden" }); return; }
  const outRel = toPosix(relCheck);
  if (!outRel) { sendJson(res, 403, { error: "The root folder cannot be deleted", code: "forbidden" }); return; }
  const stat = await fsp.stat(real).catch(() => null);
  if (!stat) { sendJson(res, 404, { error: "Not found", code: "not_found" }); return; }
  try {
    if (stat.isDirectory()) await fsp.rm(real, { recursive: true, force: false });
    else await fsp.unlink(real);
  } catch (err) {
    sendJson(res, 500, { error: String(err && err.message || err), code: "failed" });
    return;
  }
  sendJson(res, 200, { ok: true, path: outRel, type: stat.isDirectory() ? "dir" : "file" });
}

// ---------- file read (JSON) ----------
async function handleFile(res, urlObj) {
  const relParam = urlObj.searchParams.get("path") || "";
  const abs = resolveInside(relParam);
  if (!abs) { sendJson(res, 403, { error: "Forbidden" }); return; }
  let real;
  try { real = await fsp.realpath(abs); } catch { sendJson(res, 404, { error: "Not found" }); return; }
  const relCheck = path.relative(ROOT_REAL, real);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) { sendJson(res, 403, { error: "Forbidden" }); return; }
  let stat;
  try { stat = await fsp.stat(real); } catch { sendJson(res, 404, { error: "Not found" }); return; }
  if (!stat.isFile()) { sendJson(res, 400, { error: "Not a file" }); return; }

  const name = path.basename(real);
  const ext = extOf(name);
  const base = { path: toPosix(path.relative(ROOT_REAL, real)), abs: toPosix(real), dir: toPosix(path.dirname(real)), name, size: stat.size, mtime: stat.mtimeMs, language: languageOf(name) };

  if (IMAGE_EXTS.has(ext)) { sendJson(res, 200, { ...base, kind: "image" }); return; }
  if (AUDIO_EXTS.has(ext)) { sendJson(res, 200, { ...base, kind: "audio" }); return; }
  if (VIDEO_EXTS.has(ext)) { sendJson(res, 200, { ...base, kind: "video" }); return; }
  if (ext === "pdf") { sendJson(res, 200, { ...base, kind: "pdf" }); return; }

  if (stat.size > MAX_TEXT_BYTES) {
    sendJson(res, 200, { ...base, kind: "toolarge" });
    return;
  }
  const buf = await fsp.readFile(real);
  if (isProbablyBinary(buf)) {
    sendJson(res, 200, { ...base, kind: "binary" });
    return;
  }
  const content = buf.toString("utf8");
  const kind = MARKDOWN_EXTS.has(ext) ? "markdown" : "text";
  sendJson(res, 200, { ...base, kind, content });
}

function isProbablyBinary(buf) {
  const n = Math.min(buf.length, 8000);
  if (n === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < n; i++) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32 && b !== 27)) suspicious++;
  }
  return suspicious / n > 0.3;
}

// ---------- HTTP ----------
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = urlObj.pathname;

    if (pathname === "/api/info") {
      sendJson(res, 200, { root: ROOT_REAL, name: ROOT_NAME });
      return;
    }
    if (pathname === "/api/tree") {
      sendJson(res, 200, { root: ROOT_REAL, name: ROOT_NAME, entries: await buildTree() });
      return;
    }
    if (pathname === "/api/file") {
      if (req.method === "POST") await handleWriteFile(req, res);
      else await handleFile(res, urlObj);
      return;
    }
    if (pathname === "/api/mkdir" || pathname === "/api/create" || pathname === "/api/rename" || pathname === "/api/delete") {
      if (req.method !== "POST") { sendJson(res, 405, { error: "Method not allowed", code: "method_not_allowed" }); return; }
      if (pathname === "/api/mkdir") await handleCreateEntry(req, res, true);
      else if (pathname === "/api/create") await handleCreateEntry(req, res, false);
      else if (pathname === "/api/rename") await handleRename(req, res);
      else await handleDelete(req, res);
      return;
    }
    if (pathname === "/api/root") {
      await handleSetRoot(req, res);
      return;
    }
    if (pathname.startsWith("/api/files/")) {
      await serveRawFile(req, res, urlObj, pathname.slice("/api/files/".length));
      return;
    }
    if (pathname === "/api/watch") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      const heartbeat = setInterval(() => {
        try { res.write(": ping\n\n"); } catch { /* ignore */ }
      }, 25000);
      req.on("close", () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }
    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Unknown API" });
      return;
    }
    await serveStatic(req, res, pathname);
  } catch (error) {
    console.error("[pi-md] request failed:", error);
    if (!res.headersSent) sendText(res, 500, String(error && error.message || error));
    else res.end();
  }
});

// ---------- start ----------
startWatching();

const MAX_PORT_TRIES = 20;
let listenPort = opts.port;
let portTries = 0;

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE" && listenPort !== 0 && portTries < MAX_PORT_TRIES && listenPort < 65535) {
    portTries += 1;
    listenPort += 1;
    if (portTries === 1) console.warn(`[pi-md] port ${opts.port} is already in use, trying the next free one...`);
    server.listen(listenPort, opts.host);
    return;
  }
  console.error(`[pi-md] could not listen on ${opts.host}:${listenPort}: ${err && err.code === "EADDRINUSE" ? "port already in use" : (err && err.message) || err}`);
  process.exit(1);
});

function onListening() {
  const addr = server.address();
  const actualPort = addr && typeof addr === "object" ? addr.port : listenPort;
  const shownHost = opts.host === "0.0.0.0" || opts.host === "::" ? "127.0.0.1" : opts.host;
  const url = `http://${shownHost}:${actualPort}`;
  console.log(`[pi-md] reading  ${ROOT_REAL}`);
  if (portTries > 0) console.log(`[pi-md] note     port ${opts.port} was busy, using ${actualPort}`);
  console.log(`[pi-md] open      ${url}`);
  if (opts.open) openBrowser(url);
}

server.once("listening", onListening);
server.listen(listenPort, opts.host);

function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch { /* opening the browser is best-effort */ }
}

function shutdown() {
  stopWatching();
  for (const res of sseClients) { try { res.end(); } catch { /* ignore */ } }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
