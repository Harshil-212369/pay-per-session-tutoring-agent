import test from "node:test";
import assert from "node:assert/strict";
import { mockRpc, envFor, run } from "./helpers/mock.mjs";

const SCRIPT = "payments/funding/fund-student.mjs";

test("BUG-17: fund-student uses GOAT_RPC_URL", async (t) => {
  const rpc = await mockRpc();
  t.after(() => rpc.close());
  const r = await run(SCRIPT, [], { env: envFor({ rpc }) });
  assert.doesNotMatch(r.out, /SANDBOX BLOCKED/, "tried to reach the hardcoded node");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /DRY RUN/);
  assert.equal(rpc.sent.length, 0);
});

test("BUG-17: fund-student refuses a stale RPC node", async (t) => {
  const rpc = await mockRpc({ headAge: 43 * 3600 });
  t.after(() => rpc.close());
  const r = await run(SCRIPT, ["--confirm"], { env: envFor({ rpc }) });
  assert.match(r.out, /STALE RPC/);
  assert.equal(r.code, 1);
  assert.equal(rpc.sent.length, 0);
});
