import test from "node:test";
import assert from "node:assert/strict";
import { mockRpc, mockX402, envFor, run } from "./helpers/mock.mjs";

const SCRIPT = "payments/session/pay-session.mjs";
const CONFIRM = "CONFIRM PAYMENT\n";

/** Run pay-session --confirm against fresh mocks; the clock runs 30x fast. */
async function pay(t, { rpc: rpcOpts, api: apiOpts, args = ["--confirm"], ...opts } = {}) {
  const rpc = await mockRpc(rpcOpts);
  const api = await mockX402(apiOpts);
  t.after(() => { rpc.close(); api.close(); });
  const r = await run(SCRIPT, args, { env: envFor({ rpc, api }), scale: 30, input: CONFIRM, ...opts });
  return { ...r, rpc, api };
}

test("baseline: a confirmed payment sends one transfer and exits 0", async (t) => {
  const r = await pay(t);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.rpc.sent.length, 1);
  assert.match(r.out, /x402 PAYMENT CONFIRMED/);
});

test("baseline: dry run sends nothing", async (t) => {
  const r = await pay(t, { args: [] });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.rpc.sent.length, 0);
});

test("BUG-01: an order that settles as INVOICED is reported as paid", async (t) => {
  const r = await pay(t, { api: { statuses: ["CHECKOUT_VERIFIED", "INVOICED"] } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /x402 PAYMENT CONFIRMED/);
});

test("BUG-02: after a mined transfer, an EXPIRED order never suggests paying again", async (t) => {
  const r = await pay(t, { api: { statuses: ["EXPIRED"] } });
  assert.equal(r.code, 1);
  assert.equal(r.rpc.sent.length, 1);
  assert.doesNotMatch(r.out, /Create a new one/);
  assert.match(r.out, /do NOT send a second transfer/i);
  assert.ok(r.out.split("TRANSFER SENT")[1]?.includes(r.rpc.sent[0].hash), r.out);
});

test("BUG-02: a failed proof download is not reported as a failed payment", async (t) => {
  const r = await pay(t, { api: { proof: [503] } });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /PAYMENT DID NOT COMPLETE/);
  assert.match(r.out, /do NOT send a second transfer/i);
});

test("BUG-03: an order that expires at the prompt is not paid", async (t) => {
  const r = await pay(t, { api: { expiresIn: 30, statuses: ["EXPIRED"] }, inputDelay: 4000 });
  assert.equal(r.rpc.sent.length, 0, "transfer was sent to an expired order");
  assert.equal(r.code, 1);
  assert.match(r.out, /expired/i);
});

test("BUG-04: one failed status poll does not abandon confirmation", async (t) => {
  const r = await pay(t, { api: { statuses: ["CHECKOUT_VERIFIED", 503, "PAYMENT_CONFIRMED"] } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /x402 PAYMENT CONFIRMED/);
});

test("BUG-05: a transfer that never mines times out instead of hanging", async (t) => {
  const r = await pay(t, { rpc: { mines: false }, api: { statuses: ["CHECKOUT_VERIFIED"] } });
  assert.equal(r.hung, false, "script was still waiting after 7.5 simulated minutes");
  assert.equal(r.code, 1);
  assert.match(r.out, /do NOT send a second transfer/i);
});

test("BUG-06: a rejected broadcast is not described as waiting to be indexed", async (t) => {
  const r = await pay(t, { rpc: { sendError: "insufficient funds" }, api: { statuses: ["CHECKOUT_VERIFIED"] } });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /not have been indexed/);
  assert.match(r.out, /No transfer was accepted/);
});

test("BUG-06: a reverted transfer is reported as reverted", async (t) => {
  const r = await pay(t, { rpc: { receiptStatus: 0 }, api: { statuses: ["CHECKOUT_VERIFIED"] } });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /not have been indexed/);
  assert.match(r.out, /no USDC\.e moved/);
});

test("BUG-07: closed stdin at the prompt aborts and cancels the order", async (t) => {
  const r = await pay(t, { input: null });
  assert.equal(r.rpc.sent.length, 0);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Aborted/);
  assert.equal(r.api.cancelled.length, 1);
});

test("BUG-08: a decimals() mismatch stops before an order is created", async (t) => {
  const r = await pay(t, { rpc: { decimals: 18 } });
  assert.equal(r.rpc.sent.length, 0, "transfer was sent despite a decimals mismatch");
  assert.equal(r.api.created.length, 0);
  assert.match(r.out, /decimals/);
});

test("SEC: an order amount that differs from the requested amount is never paid", async (t) => {
  const r = await pay(t, { api: { amount: "5000000" } });
  assert.equal(r.rpc.sent.length, 0, "signed an amount the user did not confirm");
  assert.equal(r.code, 1);
  assert.match(r.out, /order amount 5000000/);
});
