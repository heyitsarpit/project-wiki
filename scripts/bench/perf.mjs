// Hillclimb benchmark: one repeatable number per path that matters, for CLI and daemon.
// Usage: node scripts/bench/perf.mjs [--only cli|daemon] [--fixtures DIR] [--label NAME]
// Needs a tsc build in dist/ (nub run build) and a bundle in .bench/bundle
// (./node_modules/.bin/vp pack --out-dir .bench/bundle). Never touches a running daemon.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const only = flag("--only", "all");
const label = flag("--label", "run");
const flowState = flag("--flow-state", "/Users/arpit/Developer/flow-state");
const CLI = join(repo, ".bench/bundle/workflow-cli-bootstrap.mjs");
const MAIN = join(repo, "dist/specd-main.js");
const { SpecdClient } = await import(join(repo, "dist/specd-client.js"));

const now = () => performance.now();
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const p95 = (xs) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(0.95 * xs.length) - 1)];
const fmt = (x) => (x < 10 ? x.toFixed(2) : x < 100 ? x.toFixed(1) : Math.round(x).toString());
const results = {};
const record = (name, samples) => {
  results[name] = { median: median(samples), p95: p95(samples), n: samples.length };
  console.log(`${name.padEnd(46)} median ${fmt(median(samples)).padStart(7)} ms   p95 ${fmt(p95(samples)).padStart(7)} ms   n=${samples.length}`);
};

const scratch = mkdtempSync(join(tmpdir(), "wk-perf-"));
const children = new Set();
process.on("exit", () => {
  for (const child of children) child.kill("SIGKILL");
  rmSync(scratch, { recursive: true, force: true });
});

function fixture(name) {
  const dest = join(scratch, name);
  if (name === "ks") {
    cpSync(join(repo, "examples/kitchen-sink"), dest, { recursive: true });
  } else {
    // Only the records folder matters; copy it plus config, not the whole repository.
    mkdirSync(dest, { recursive: true });
    cpSync(join(flowState, "wiki"), join(dest, "wiki"), { recursive: true });
    if (existsSync(join(flowState, "wk.config.json")))
      cpSync(join(flowState, "wk.config.json"), join(dest, "wk.config.json"));
  }
  return dest;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

async function resolvableReference(client, root) {
  const seen = [];
  for (const file of walk(join(root, "wiki")).sort()) {
    if (!/\.(task|plan)$/.test(file)) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      for (const m of lines[i].matchAll(/@(spec|task|plan)\.[A-Za-z][A-Za-z0-9.]*/g)) {
        const ref = { path: file.slice(root.length + 1), position: { line: i, character: m.index + m[0].indexOf(".") + 2 } };
        const [d, h] = await Promise.all([client.editorDefinition(ref).catch(() => undefined), client.editorHover(ref).catch(() => undefined)]);
        if (d && h) return ref;
        if (seen.push(ref) > 400) throw new Error(`no resolvable reference found in ${root}`);
      }
    }
  }
  throw new Error(`no resolvable reference found in ${root}`);
}

function referencePosition(root) {
  for (const file of walk(join(root, "wiki")).sort()) {
    if (!/\.(task|plan)$/.test(file)) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const m = /@(spec|task|plan)\.[A-Za-z]/.exec(lines[i]);
      // Land on the first letter of the target name, not on the kind keyword.
      if (m)
        return { path: file.slice(root.length + 1), position: { line: i, character: m.index + m[0].length - 1 } };
    }
  }
  throw new Error(`no reference found in ${root}`);
}

function timeCli(argv, cwd, runs = 7) {
  const samples = [];
  for (let i = 0; i < runs + 1; i += 1) {
    const t = now();
    const r = spawnSync(process.execPath, [CLI, ...argv], { cwd, encoding: "utf8" });
    const ms = now() - t;
    if (r.status !== 0 && r.status !== 1) throw new Error(`wk ${argv.join(" ")} exited ${r.status}: ${r.stderr}`);
    if (i > 0) samples.push(ms); // first run warms the OS cache
  }
  return samples;
}

async function startDaemon(root) {
  const t0 = now();
  // Same young-generation cap the extension passes when it spawns the daemon (specd-adapter.ts).
  const child = spawn(process.execPath, ["--max-semi-space-size=2", MAIN, root], { stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  await new Promise((resolveReady, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`daemon not ready: ${stderr}`)), 60000);
    child.stdout.on("data", (d) => {
      buf += d;
      if (buf.includes('"ready":true')) {
        clearTimeout(timer);
        resolveReady();
      }
    });
    child.on("exit", (code) => reject(new Error(`daemon exited ${code}: ${stderr}`)));
  });
  const client = await SpecdClient.connect(root, { connectTimeoutMs: 15000, reconnectAttempts: 0 });
  await client.health();
  return { child, client, readyMs: now() - t0 };
}

async function stopDaemon({ child, client }) {
  try {
    await client.shutdown();
  } catch {}
  await client.close().catch(() => {});
  await new Promise((r) => setTimeout(r, 150));
  child.kill("SIGKILL");
  children.delete(child);
}

async function daemonBench(name) {
  const root = fixture(name);
  const readies = [];
  for (let i = 0; i < 3; i += 1) {
    const d = await startDaemon(root);
    readies.push(d.readyMs);
    await stopDaemon(d);
  }
  record(`daemon.${name}.start-to-ready`, readies);

  let d = await startDaemon(root);
  try {
    // Time only questions that have answers: pick a reference that resolves for both.
    const ref = await resolvableReference(d.client, root);
    // Restart so the first-request numbers below are cold.
    await stopDaemon(d);
    d = await startDaemon(root);
    let t = now();
    await d.client.editorDefinition(ref);
    record(`daemon.${name}.first-definition`, [now() - t]);
    t = now();
    await d.client.editorHover(ref);
    record(`daemon.${name}.first-hover`, [now() - t]);

    const warmDef = [];
    const warmHover = [];
    const warmCheck = [];
    for (let i = 0; i < 12; i += 1) {
      t = now();
      await d.client.editorDefinition(ref);
      warmDef.push(now() - t);
      t = now();
      await d.client.editorHover(ref);
      warmHover.push(now() - t);
      t = now();
      await d.client.check();
      warmCheck.push(now() - t);
    }
    record(`daemon.${name}.warm-definition`, warmDef);
    record(`daemon.${name}.warm-hover`, warmHover);
    record(`daemon.${name}.warm-check`, warmCheck);

    // Unsaved-buffer edit, then the questions an editor asks next.
    const path = ref.path;
    const original = readFileSync(join(root, path), "utf8");
    const bufDef = [];
    const bufHover = [];
    let version = 1;
    await d.client.openEditorDocument({ path, version, text: original });
    for (let i = 0; i < 10; i += 1) {
      version += 1;
      const text = original + "\n".repeat(i + 1);
      await d.client.changeEditorDocument({ path, version, text });
      t = now();
      await d.client.editorDefinition({ ...ref, version });
      bufDef.push(now() - t);
      t = now();
      await d.client.editorHover({ ...ref, version });
      bufHover.push(now() - t);
    }
    await d.client.closeEditorDocument({ path, version });
    record(`daemon.${name}.edit-buffer-definition`, bufDef);
    record(`daemon.${name}.edit-buffer-hover`, bufHover);

    // Saved edit on disk, queried immediately (watcher race included).
    const diskDef = [];
    for (let i = 0; i < 10; i += 1) {
      writeFileSync(join(root, path), original + "\n".repeat(i + 1));
      t = now();
      await d.client.editorDefinition(ref);
      diskDef.push(now() - t);
      await new Promise((r) => setTimeout(r, 150));
    }
    writeFileSync(join(root, path), original);
    record(`daemon.${name}.edit-disk-definition`, diskDef);

    const health = await d.client.health();
    results[`daemon.${name}.rss-mb`] = { median: health.memory.rssBytes / 1e6, p95: health.memory.rssBytes / 1e6, n: 1 };
    console.log(`daemon.${name}.rss-mb`.padEnd(46), `${Math.round(health.memory.rssBytes / 1e6)} MB`);
  } finally {
    await stopDaemon(d);
  }
}

if (only === "all" || only === "cli") {
  const ks = fixture("ks");
  const fs = fixture("fs");
  record("cli.help", timeCli(["--help"], ks, 9));
  for (const [name, root] of [["ks", ks], ["fs", fs]]) {
    record(`cli.${name}.check`, timeCli(["check", "--root", root], root));
    record(`cli.${name}.list-task`, timeCli(["list", "task", "--root", root], root));
    record(`cli.${name}.status`, timeCli(["status", "--root", root], root));
  }
}
if (only === "all" || only === "daemon") {
  await daemonBench("ks");
  await daemonBench("fs");
}

const out = join(repo, ".bench", `perf-${label}.json`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(results, null, 2));
console.log(`\nsaved ${out}`);
process.exit(0);
