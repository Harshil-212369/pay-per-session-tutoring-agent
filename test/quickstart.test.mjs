import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, envFor } from "./helpers/mock.mjs";

// The README's own commands, in order, minus the one that pays.
const commands = readFileSync(join(ROOT, "README.md"), "utf8")
  .split("\n")
  .filter((l) => /^node .*payments\//.test(l) && !l.includes("--confirm"))
  .map((l) => l.replace(/\s+#.*/, "").split(/\s+/).slice(1));

test("BUG-18: the README quickstart commands read the .env it tells you to create", async (t) => {
  assert.ok(commands.length >= 4, "quickstart commands not found in README.md");
  // Closed port: each script gets past its config checks, then stops at the network.
  const dir = mkdtempSync(join(tmpdir(), "aitch-quickstart-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(join(ROOT, "payments"), join(dir, "payments"));
  const { PATH, ...vars } = envFor();
  writeFileSync(join(dir, ".env"), Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n"));

  for (const args of commands) {
    const r = spawnSync(process.execPath, ["--import", new URL("./helpers/sandbox.mjs", import.meta.url).href, ...args],
      { cwd: dir, env: { PATH }, encoding: "utf8", timeout: 3000 });
    const out = r.stdout + r.stderr;
    assert.doesNotMatch(out, /Missing env|is not set|Set GOATX402/, `node ${args.join(" ")}\n${out}`);
    assert.doesNotMatch(out, /SANDBOX BLOCKED/, `node ${args.join(" ")} ignored GOAT_RPC_URL from .env`);
  }
});
