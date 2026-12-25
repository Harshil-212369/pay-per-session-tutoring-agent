import test from "node:test";
import assert from "node:assert/strict";
import { mockX402, envFor, run, payer, WALLET_A } from "./helpers/mock.mjs";

const SCRIPT = "payments/session/create-order.mjs";

async function create(t, args) {
  const api = await mockX402({ payTo: WALLET_A });
  t.after(() => api.close());
  return { ...(await run(SCRIPT, args, { env: envFor({ api }) })), api };
}

test("baseline: valid payer and amount create one order", async (t) => {
  for (const args of [[payer.address], [payer.address.toLowerCase(), "2000000"]]) {
    const r = await create(t, args);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.api.created.length, 1);
  }
});

test("BUG-09: a mistyped payer address (bad EIP-55 checksum) is rejected", async (t) => {
  // Published EIP-55 example address with its last character changed from d to e.
  const r = await create(t, ["0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee"]);
  assert.equal(r.api.created.length, 0, "an order was created for a mistyped address");
  assert.equal(r.code, 1);
  assert.match(r.out, /Not a valid address/);
});

for (const amount of ["abc", "1.5", "1e6", "$1", " "]) {
  test(`BUG-10: amount ${JSON.stringify(amount)} is rejected before an order is created`, async (t) => {
    const r = await create(t, [payer.address, amount]);
    assert.equal(r.api.created.length, 0, r.out);
    assert.equal(r.code, 1);
    assert.match(r.out, /amountWei/);
  });
}
