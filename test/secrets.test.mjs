import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ROOT, mockRpc, mockX402, envFor, run, payer } from "./helpers/mock.mjs";

const key = payer.privateKey; // random, in memory only
const PUBLIC_HASH = "0xe89e16dffd7713954b27b0b2e788af6700cea0c9e0346c787e8ec89672b6c7c5";

for (const [script, name] of [
  ["payments/session/pay-session.mjs", "STUDENT_PRIVATE_KEY"],
  ["payments/funding/fund-student.mjs", "WALLET_PRIVATE_KEY"],
]) {
  test(`SEC: a malformed ${name} is rejected without being printed`, async (t) => {
    const rpc = await mockRpc();
    const api = await mockX402();
    t.after(() => { rpc.close(); api.close(); });
    for (const bad of [`${key} `, `"${key}"`, `${key}\r`, `${key}ab`, key.slice(0, -1)]) {
      const r = await run(script, [], { env: envFor({ rpc, api, [name]: bad }) });
      assert.equal(r.code, 1);
      assert.ok(!r.out.includes(key.slice(2, 40)), "key material reached the output");
      assert.match(r.out, new RegExp(name));
    }
  });
}

const which = (cmd) => spawnSync("bash", ["-c", `command -v ${cmd}`], { encoding: "utf8" }).stdout.trim();

/** Run the scanner over a scratch tree, with or without ripgrep on PATH. */
function scan(t, files, useRg) {
  const dir = mkdtempSync(join(tmpdir(), "aitch-scan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "node_modules/bin"); // a directory the scanner skips
  mkdirSync(bin, { recursive: true });
  for (const c of ["bash", "grep", "sed", "dirname", ...(useRg ? ["rg"] : [])]) symlinkSync(which(c), join(bin, c));
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  return spawnSync(which("bash"), [join(dir, "scripts/scan-secrets.sh")], { env: { PATH: bin }, encoding: "utf8" });
}

for (const useRg of [false, true]) {
  const skip = useRg && !which("rg") ? "ripgrep not installed" : false;
  test(`SEC: scan-secrets finds every key shape (${useRg ? "rg" : "grep"})`, { skip }, (t) => {
    const clean = scan(t, { "a.md": `tx ${PUBLIC_HASH}\nsha ${"ab".repeat(20)}\n` }, useRg);
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    for (const [label, files] of Object.entries({
      "plain": { "a.txt": `k=${key}` },
      "no 0x prefix": { "a.txt": `k=${key.slice(2)}` },
      "same line as a public hash": { "a.txt": `tx ${PUBLIC_HASH} k=${key}` },
      "hidden folder": { ".github/x.yml": `k: ${key}` },
    })) {
      const r = scan(t, files, useRg);
      assert.equal(r.status, 1, `missed: ${label}\n${r.stdout}${r.stderr}`);
    }
  });
}
