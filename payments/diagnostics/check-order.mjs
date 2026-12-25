// check-order.mjs — READ ONLY. Polls an existing order. Sends nothing, signs nothing.
// usage: node check-order.mjs <orderId>
import { GoatX402Client } from "goatx402-sdk-server";

const orderId = process.argv[2];
if (!orderId) { console.error("usage: node check-order.mjs <orderId>"); process.exit(1); }

for (const k of ["GOATX402_API_KEY", "GOATX402_API_SECRET"])
  if (!process.env[k]) throw new Error(`Missing env: ${k}`);

const client = new GoatX402Client({
  baseUrl:   process.env.GOATX402_API_URL || "https://flow-api.goat.network",
  apiKey:    process.env.GOATX402_API_KEY,
  apiSecret: process.env.GOATX402_API_SECRET,
});

const PERMANENT = [400, 401, 403, 404];
const t0 = Date.now();
let last = null;

while (Date.now() - t0 < 15 * 60 * 1000) {   // patient: 15 min
  let s;
  try {
    s = await client.getOrderStatus(orderId);
  } catch (e) {
    // Bad request, bad credentials or unknown order: waiting will not change the answer.
    if (PERMANENT.includes(e.status)) {
      console.error(`Cannot read order ${orderId}: HTTP ${e.status} ${e.message}`);
      process.exit(1);
    }
    console.log(`  [${((Date.now()-t0)/1000).toFixed(0)}s] poll error: ${e.message} — retrying`);
    await new Promise(r => setTimeout(r, 5000));
    continue;
  }

  if (s.status !== last) {
    console.log(`  [${((Date.now()-t0)/1000).toFixed(0)}s] status → ${s.status}${s.txHash ? `  tx ${s.txHash}` : ""}`);
    last = s.status;
  }

  if (s.status === "PAYMENT_CONFIRMED" || s.status === "INVOICED") {
    let signed;
    try {
      signed = await client.getOrderProof(orderId);
    } catch (e) {
      console.log(`  order is ${s.status}, but its proof could not be read: ${e.message}`);
      if (PERMANENT.includes(e.status)) process.exit(1);
      await new Promise(r => setTimeout(r, 5000));
      continue;
    }
    console.log(`\n═══ x402 PAYMENT CONFIRMED ═══`);
    console.table({
      orderId:  s.orderId,
      status:   s.status,
      merchant: s.merchantId,
      amount:   `${Number(s.amountWei) / 1e6} ${s.tokenSymbol}`,
      from:     signed.payload.from_addr,
      to:       signed.payload.to_addr,
      txHash:   signed.payload.tx_hash,
      flow:     signed.payload.flow,
    });
    console.log(`proof signature: ${signed.signature.slice(0, 24)}…`);
    console.log(`\nhttps://explorer.goat.network/tx/${signed.payload.tx_hash}\n`);
    process.exit(0);
  }

  if (["FAILED", "EXPIRED", "CANCELLED"].includes(s.status)) {
    console.error(`\nOrder terminal: ${s.status}. This does not show whether a transfer was made: check for a tx hash on https://explorer.goat.network.`);
    process.exit(1);
  }

  await new Promise(r => setTimeout(r, 5000));
}

// An order status never proves a transfer. Only a tx hash visible on the explorer does.
console.error(`\nNOT CONFIRMED after 15 min (last status: ${last ?? "never read"}).`);
console.error("This does not show that a payment was made. Ask for the tx hash and check it on");
console.error("https://explorer.goat.network before unlocking the session.");
process.exit(1);
