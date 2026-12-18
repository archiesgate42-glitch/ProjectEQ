#!/usr/bin/env node
// Runs overlay_selftest.html in headless Chrome over the DevTools protocol, in real time
// (virtual time stops frame production, so requestAnimationFrame and ResizeObserver never fire there).
// No dependencies: Node >= 22 (built-in WebSocket and fetch).
//
//   node edge_ui/tests/run_overlay_selftest.mjs            exit 0 = all green
//   CHROME=/path/to/chrome node edge_ui/tests/run_overlay_selftest.mjs

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const PAGE = pathToFileURL(fileURLToPath(new URL("./overlay_selftest.html", import.meta.url))).href;
const CANDIDATES = [process.env.CHROME, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].filter(Boolean);
const TIMEOUT_MS = 60_000;

function launch(profile) {
  return new Promise((resolve, reject) => {
    const tryNext = (i) => {
      if (i >= CANDIDATES.length) return reject(new Error("Chrome niet gevonden; zet CHROME=/pad/naar/chrome"));
      const proc = spawn(CANDIDATES[i], [
        "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
        "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
        `--user-data-dir=${profile}`, "--window-size=1280,800", "about:blank",
      ], { stdio: ["ignore", "ignore", "pipe"] });
      let buf = "";
      proc.on("error", () => tryNext(i + 1));
      proc.stderr.on("data", (chunk) => {
        buf += chunk;
        const m = buf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/\S+)/);
        if (m) resolve({ proc, port: m[2] });
      });
    };
    tryNext(0);
  });
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("DevTools-websocket faalde")), { once: true });
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  return { ready, send, evaluate, close: () => ws.close() };
}

const profile = mkdtempSync(join(tmpdir(), "rtt-hud-test-"));
let chrome;
let code = 1;
try {
  chrome = await launch(profile);
  const targets = await (await fetch(`http://127.0.0.1:${chrome.port}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  const client = cdp(page.webSocketDebuggerUrl);
  await client.ready;
  await client.send("Page.navigate", { url: PAGE });

  const deadline = Date.now() + TIMEOUT_MS;
  let title = "";
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    title = await client.evaluate("document.title").catch(() => "");
    if (title === "PASS" || title === "FAIL") break;
    if ((await client.evaluate("document.getElementById('out')?.textContent || ''").catch(() => "")).includes("RESULT FAILED")) break;
  }
  const out = await client.evaluate("document.getElementById('out').textContent");
  console.log(out);
  if (title !== "PASS" && title !== "FAIL" && !out.includes("RESULT")) console.log(`TIMEOUT na ${TIMEOUT_MS / 1000} s`);
  code = title === "PASS" ? 0 : 1;
  client.close();
} catch (err) {
  console.error(err.message);
} finally {
  chrome?.proc.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(profile, { recursive: true, force: true });
}
process.exit(code);
