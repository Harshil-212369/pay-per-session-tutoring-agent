import test from "node:test";
import assert from "node:assert/strict";
import { mockRpc, mockX402, envFor, run } from "./helpers/mock.mjs";

const script = (name) => `payments/diagnostics/${name}.mjs`;

async function check(t, name, { rpc: rpcOpts, api: apiOpts, env, args = [], ...opts } = {}) {
  const rpc = await mockRpc(rpcOpts);
  const api = await mockX402(apiOpts);
  t.after(() => { rpc.close(); api.close(); });
  const r = await run(script(name), args, { env: envFor({ rpc, api, ...env }), ...opts });
  return { ...r, rpc, api };
}

test("baseline: every diagnostic passes against healthy services", async (t) => {
  for (const [name, args] of [["balance-check"], ["gas-check"], ["merchant-check"], ["check-order", ["order-1"]]]) {
    const r = await check(t, name, { args });
    assert.equal(r.code, 0, `${name}: ${r.out}`);
  }
});

test("BUG-11: balance-check exits when the RPC node is down", async (t) => {
  const r = await check(t, "balance-check", { rpc: { httpStatus: 503 }, killAfter: 6000 });
  assert.equal(r.hung, false, "still retrying after 6 s");
  assert.equal(r.code, 1);
  assert.match(r.out, /Read failed/);
});

test("BUG-12: balance-check exits non-zero when it refuses a stale node", async (t) => {
  const r = await check(t, "balance-check", { rpc: { headAge: 43 * 3600 } });
  assert.match(r.out, /STALE RPC/);
  assert.equal(r.code, 1);
});

test("BUG-12: gas-check exits non-zero on FAIL", async (t) => {
  const r = await check(t, "gas-check", { rpc: { gas: 0n } });
  assert.match(r.out, /FAIL/);
  assert.equal(r.code, 1);
});

test("BUG-12: merchant-check exits non-zero when unreachable or USDC.e is missing", async (t) => {
  const down = await check(t, "merchant-check", { env: { GOATX402_API_URL: "http://127.0.0.1:1" } });
  assert.match(down.out, /NOT retrievable/);
  assert.equal(down.code, 1);

  const body = JSON.stringify({ merchant_id: "TestMerchant", receive_type: "DIRECT", wallets: [] });
  const missing = await check(t, "merchant-check", { api: { merchantBody: body } });
  assert.match(missing.out, /MISSING/);
  assert.equal(missing.code, 1);
});

test("BUG-13: balance-check refuses an RPC node on the wrong chain", async (t) => {
  const r = await check(t, "balance-check", { rpc: { chainId: 48816 } });
  assert.doesNotMatch(r.out, /Gas {2}\(BTC\)/);
  assert.match(r.out, /48816/);
  assert.equal(r.code, 1);
});

test("BUG-14: merchant-check does not report LISTED for a non-API response", async (t) => {
  const r = await check(t, "merchant-check", { api: { merchantBody: "<html>maintenance</html>" } });
  assert.doesNotMatch(r.out, /LISTED/);
  assert.equal(r.code, 1);
});

test("BUG-15: check-order fails at once when credentials are missing", async (t) => {
  const r = await check(t, "check-order", { args: ["order-1"], env: { GOATX402_API_SECRET: undefined }, killAfter: 4000 });
  assert.equal(r.hung, false, "still polling without credentials");
  assert.equal(r.code, 1);
  assert.match(r.out, /Missing env: GOATX402_API_SECRET/);
});

for (const status of [401, 404]) {
  test(`BUG-15: check-order does not retry a permanent HTTP ${status}`, async (t) => {
    const r = await check(t, "check-order", { args: ["no-such-order"], api: { statuses: [status] }, scale: 30, killAfter: 4000 });
    assert.equal(r.hung, false, `still retrying HTTP ${status}`);
    assert.equal(r.code, 1);
    assert.equal(r.api.polls(), 1);
  });
}

test("check-order still retries a transient HTTP 503", async (t) => {
  const r = await check(t, "check-order", { args: ["order-1"], api: { statuses: [503, "PAYMENT_CONFIRMED"] }, scale: 30 });
  assert.equal(r.code, 0, r.out);
});

test("BUG-16: check-order retries a failed proof download", async (t) => {
  const r = await check(t, "check-order", { args: ["order-1"], api: { proof: [503, 200] }, scale: 30 });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /x402 PAYMENT CONFIRMED/);
});

test("BUG-16: check-order shows the settled status and stops if the proof does not exist", async (t) => {
  const r = await check(t, "check-order", { args: ["order-1"], api: { proof: [404] }, scale: 30, killAfter: 4000 });
  assert.equal(r.hung, false, "still retrying a proof that does not exist");
  assert.equal(r.code, 1);
  assert.match(r.out, /status → PAYMENT_CONFIRMED/);
});

for (const status of ["CHECKOUT_VERIFIED", "EXPIRED", "CANCELLED"]) {
  test(`SEC: check-order never claims a transfer happened for an unpaid ${status} order`, async (t) => {
    const r = await check(t, "check-order", { args: ["order-1"], api: { statuses: [status] }, scale: 300 });
    assert.doesNotMatch(r.out, /transfer still succeeded|Transfer is on-chain|not a payment failure/);
    assert.match(r.out, /tx hash/);
    assert.equal(r.code, 1);
  });
}
