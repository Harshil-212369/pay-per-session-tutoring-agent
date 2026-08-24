---
name: payment-session
description: Use when taking an x402 payment for a tutoring session on GOAT mainnet — creating an order, checking or explaining order status, or handling a confirmation timeout. Delegates all money movement to the deterministic engine; never inlines payment logic.
user-invocable: true
---

# SKILL: x402 payment session

> The payment half of a session. This skill defines how Aitch takes an x402 payment. All
> money movement is delegated to the deterministic engine
> [`payments/session/pay-session.mjs`](../../payments/session/pay-session.mjs) — this
> markdown gates and interprets; it never signs or transfers.

## Contract

- **Network:** GOAT mainnet, chain **2345**. Token: **USDC.e**
  (`0x3022b87ac063DE95b1570F46f5e470F8B53112D8`, 6 decimals).
- **SDK:** `GoatX402Client({ baseUrl, apiKey, apiSecret })`. Base URL
  `https://flow-api.goat.network` (the API — **not** `flow-merchant`, which is the portal
  UI). Not `GoatX402` / `apiUrl` / `middleware()`.
- **Two wallets:** payer (student, B) ≠ merchant (Aitch, A). Enforced in code.
- **Spend cap:** low tier 0.1 USDC.e. At/above it, human confirmation is required.

## Order flow

```
createOrder(dappOrderId, chainId 2345, USDC, tokenContract, fromAddress, amountWei)
   → order { orderId, flow, payToAddress, amountWei, expiresAt }
   → GUARD: flow == "ERC20_DIRECT"          (else halt — do not guess)
   → GUARD: payToAddress == AGENT_ADDRESS    (else halt — wrong receiver)
ERC-20 transfer(payToAddress, amountWei)     (ethers v6, payer key from env)
   → wait for tx.status == 1                  (else: transfer reverted)
waitForConfirmation(orderId)                 (poll; emit status pings)
   → PAYMENT_CONFIRMED | INVOICED
getOrderProof(orderId)                        (signed proof: from, to, tx_hash, flow)
```

## How the agent invokes it

Deterministic, shell-out only. The agent never constructs a transaction.

Use **absolute paths**. Relative paths resolve against the agent's working directory,
not the repo, and silently fail. Pin the interpreter too — `node` is not on PATH in
non-interactive shells here.

```bash
NODE=/home/harry/.nvm/versions/node/v22.22.3/bin/node
REPO=/home/harry/.openclaw/workspace/aitch-repo

# Preflight (read-only, moves nothing, needs no keys):
$NODE $REPO/payments/diagnostics/merchant-check.mjs   # merchant listed + USDC.e ready?
STUDENT_ADDRESS=0x<payer> $NODE $REPO/payments/diagnostics/gas-check.mjs

# Issue an invoice for an EXTERNAL payer (agent-to-agent). No key needed —
# the buyer signs on their side. Prints orderId + payToAddress:
$NODE $REPO/payments/session/create-order.mjs 0x<payer address>

# Dry run of the full self-pay path (creates an order, sends nothing):
$NODE $REPO/payments/session/pay-session.mjs

# Execute (moves 1 USDC.e). Requires --confirm; above cap also prompts for
# the typed phrase CONFIRM PAYMENT:
$NODE $REPO/payments/session/pay-session.mjs --confirm
```

`pay-session.mjs` requires `STUDENT_PRIVATE_KEY` because it signs the transfer itself —
use it only when Aitch's own payer wallet is paying. When someone else pays, use
`create-order.mjs`, which needs no key at all.

## Result interpretation

| Engine outcome | Meaning | Agent action |
|---|---|---|
| `PAYMENT_CONFIRMED` / `INVOICED` + proof | Settled and proven | Unlock the session; deliver the study pack |
| `CHECKOUT_VERIFIED` | **The ORDER was created and validated. NO money has arrived.** This is the status an unpaid invoice sits at. It does *not* mean "payment hit the system" — never describe it that way | Say the invoice is open and awaiting payment. Do **not** imply a payment was detected |
| tx mined but confirmation pending / timeout | On-chain transfer done; order state not yet advanced. **Do not attribute this to indexer lag** — measured confirmation was ~5s after the transfer mined. The usual cause is a poll window opened before the transfer was broadcast | Tell the user it settled on-chain and give them the tx hash; reconciliation pending; **do not re-pay** |
| `EXPIRED` | Order window elapsed before transfer | Create a new order |
| `flow != ERC20_DIRECT` | Unsupported flow | Halt; explain; do not guess signatures/approvals |
| `payToAddress != AGENT_ADDRESS` | Wrong receiver | Halt; the merchant receiving address is misconfigured |
| key mismatch / payer == merchant | Guard tripped | Halt; refuse to move funds |

## Never infer payment from status alone

An order status is a claim about the *order*, not proof that money moved. The only proof a
payment happened is a **transaction hash whose transfer is visible on-chain**.

If a student says "I paid" and you have no tx hash: ask for the hash. Do not say a payment
was received, detected, pending, propagating, or "hit the system". Say the invoice is still
open and you have not seen a transfer yet. Being wrong in the student's favour here means
handing out free sessions to anyone who types "I sent it".

Equally: never tell a student their payment failed on one reading. See the stale-RPC rule —
a source that answers is not a source that is current.

## Guardrails

- **Dry-run by default.** Real funds move only with `--confirm`.
- **Two independent gates** for above-cap spend: the typed `CONFIRM PAYMENT` phrase in
  chat *and* the `--confirm` flag on the engine. A stray call satisfies neither by itself.
- **On-chain guards run before money moves:** chain id == 2345, derived signer ==
  expected address, payer ≠ merchant, on-chain `decimals()` matches quote.
- **Latency is expected.** Never freeze; never send a second transfer to "fix" a slow
  confirmation.
- **Secrets from `process.env` only.** This skill and the engine never log or echo a key.
