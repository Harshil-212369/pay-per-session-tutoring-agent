# Bugs found in the break-it lab

Every bug below was reproduced by a failing test on commit `8848284` before it was fixed.
Each test name starts with the bug's ID.

```bash
npm ci && npm test                                        # everything
node --test --test-name-pattern="BUG-03" test/*.test.mjs  # one bug
```

To see a bug fail again, check out the script from `8848284` and re-run its test:
`git checkout 8848284 -- payments/ README.md`, then `git checkout break-it-lab -- payments/ README.md`.

Tests run the real scripts against a mock RPC node and a mock x402 API on loopback
(`test/helpers/mock.mjs`). `test/helpers/sandbox.mjs` blocks every other outbound
connection, and wallets are random per run, so no test can reach GOAT or move funds.

| ID | Severity | Script | Bug |
|---|---|---|---|
| BUG-01 | High | `pay-session` | A settled `INVOICED` order is reported as a failed payment |
| BUG-02 | High | `pay-session` | After the money is sent, the error text can say to pay again |
| BUG-03 | High | `pay-session` | Pays an order that expired while the prompt was open |
| BUG-04 | Medium | `pay-session` | One failed status poll abandons confirmation |
| BUG-05 | Medium | `pay-session` | Hangs forever if the transfer never mines |
| BUG-06 | Low | `pay-session` | A transfer that failed is described as "not indexed yet" |
| BUG-07 | Low | `pay-session` | Closed stdin crashes the prompt and leaves the order open |
| BUG-08 | Low | `pay-session` | The documented `decimals()` check does not exist |
| BUG-09 | Medium | `create-order` | Accepts a mistyped payer address |
| BUG-10 | Low | `create-order` | Accepts an amount that is not a whole number |
| BUG-11 | Medium | `balance-check` | Never exits when the RPC node is down |
| BUG-12 | Medium | diagnostics | Failed checks exit 0 |
| BUG-13 | Low | `balance-check` | Reports balances from the wrong chain |
| BUG-14 | Medium | `merchant-check` | Says `LISTED ✓` for a maintenance page |
| BUG-15 | Low | `check-order` | Retries permanent errors for 15 minutes |
| BUG-16 | Low | `check-order` | Crashes if one proof download fails |
| BUG-17 | Medium | `fund-student` | Ignores `GOAT_RPC_URL` and skips the freshness check |
| BUG-18 | Low | README, site | Quickstart never loads the `.env` it tells you to create |

## `payments/session/pay-session.mjs`

### BUG-01 — A settled `INVOICED` order is reported as a failed payment (High)

- **Steps:** run with `--confirm`; the API answers `CHECKOUT_VERIFIED`, then `INVOICED`.
- **Expected:** payment confirmed, exit 0. The script and the skill both list `INVOICED` as settled.
- **Actual:** polls for the full 2 minutes, prints `PAYMENT DID NOT COMPLETE`, exits 1.
- **Cause:** the SDK's `waitForConfirmation` stops on `PAYMENT_CONFIRMED`, `FAILED`, `EXPIRED`
  and `CANCELLED`, but not `INVOICED`, so the script's own `INVOICED` check was unreachable.
  This is the timeout that `HANDOFF.md` open item 4 predicts. Why the platform leaves the
  order at `Invoiced` is a separate question.
- **Fix:** the script polls `getOrderStatus` itself and stops on `INVOICED`.

### BUG-02 — After the money is sent, the error text can say to pay again (High)

- **Steps:** run with `--confirm`; the transfer mines, then the order reports `EXPIRED`.
  Variant: the order confirms, then `/proof` returns 503.
- **Expected:** says the transfer was sent, gives its hash, warns against a second transfer.
- **Actual:** `PAYMENT DID NOT COMPLETE … Order expired. Create a new one.` Following that
  pays twice. The variant also says the payment did not complete.
- **Cause:** the advice depended only on order status, not on whether a transfer was broadcast.
- **Fix:** remember the transaction hash and choose the advice from it.

### BUG-03 — Pays an order that expired while the prompt was open (High)

- **Steps:** run with `--confirm`, wait past `expiresAt`, then type `CONFIRM PAYMENT`.
- **Expected:** nothing is sent.
- **Actual:** 1 USDC.e is sent against a dead order.
- **Cause:** `expiresAt` was printed but never checked.
- **Fix:** check it immediately before the transfer.

### BUG-04 — One failed status poll abandons confirmation (Medium)

- **Steps:** run with `--confirm`; the second status poll returns 503, the third `PAYMENT_CONFIRMED`.
- **Expected:** retry, then confirm.
- **Actual:** `PAYMENT DID NOT COMPLETE`, `reason: mock HTTP 503`, exit 1.
- **Cause:** `waitForConfirmation` lets the first request error escape.
- **Fix:** the polling loop from BUG-01 retries until its timeout.

### BUG-05 — Hangs forever if the transfer never mines (Medium)

- **Steps:** run with `--confirm`; the node accepts the transfer but never returns a receipt.
- **Expected:** a timeout with an explanation and the transaction hash.
- **Actual:** no output after the hash, and the script never exits.
- **Cause:** `tx.wait()` has no default timeout.
- **Fix:** `tx.wait(1, TIMEOUT_MS)`.

### BUG-06 — A transfer that failed is described as "not indexed yet" (Low)

- **Steps:** run with `--confirm`; the node rejects the broadcast, or the transfer reverts.
- **Expected:** says that nothing was accepted, or that the transfer reverted.
- **Actual:** `The transfer may not have been indexed yet. Re-run getOrderStatus in ~30s`.
- **Cause:** same as BUG-02.
- **Fix:** separate messages for "not accepted" and "reverted".

### BUG-07 — Closed stdin crashes the prompt and leaves the order open (Low)

- **Steps:** `pay-session.mjs --confirm < /dev/null`, as a shell-out without a terminal would.
- **Expected:** treated as "no": order cancelled, clean exit. Nothing is sent either way.
- **Actual:** `Warning: Detected unsettled top-level await`, exit 13, order not cancelled.
- **Cause:** `readline.question()` never settles if its input closes first.
- **Fix:** treat the `close` event as an empty answer.

### BUG-08 — The documented `decimals()` check does not exist (Low)

- **Steps:** run with `--confirm` against a token that reports 18 decimals.
- **Expected:** abort, as `ENGINEERING_DECISIONS.md` §8, `ARCHITECTURE.md` and the
  payment-session skill all state.
- **Actual:** the transfer is sent.
- **Cause:** the check was documented but never written.
- **Fix:** read `decimals()` with the other guards, before the order is created.

## `payments/session/create-order.mjs`

### BUG-09 — Accepts a mistyped payer address (Medium)

- **Steps:** pass a mixed-case address with one wrong character, such as
  `0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee`.
- **Expected:** `Not a valid address`, no order.
- **Actual:** an order is created for a wallet the student does not own.
- **Cause:** a regex checked the shape but not the EIP-55 checksum.
- **Fix:** also call `ethers.isAddress`. All-lowercase addresses carry no checksum and still pass.

### BUG-10 — Accepts an amount that is not a whole number (Low)

- **Steps:** pass `abc`, `1.5`, `1e6`, `$1` or a blank as the amount.
- **Expected:** rejected before the API is called.
- **Actual:** sent to the API as is. If the API accepts it, the invoice reads `NaN USDC.e`
  or `0.0000015 USDC.e`.
- **Cause:** no validation of the argument.
- **Fix:** require digits only.

## Diagnostics

### BUG-11 — `balance-check` never exits when the RPC node is down (Medium)

- **Steps:** point `GOAT_RPC_URL` at a node that returns 503.
- **Expected:** `Read failed`, exit 1.
- **Actual:** prints `Read failed`, then `failed to detect network … retry in 1s` forever.
- **Cause:** ethers' background retry keeps the process alive after the error is caught.
- **Fix:** exit explicitly.

### BUG-12 — Failed checks exit 0 (Medium)

- **Steps:** `balance-check` on a stale node; `gas-check` with no gas; `merchant-check`
  with the API down or USDC.e not configured.
- **Expected:** a non-zero exit code.
- **Actual:** exit 0, so `check && next-step` carries on.
- **Cause:** failures were printed but the exit code was never set.
- **Fix:** exit 1 in each case.

### BUG-13 — `balance-check` reports balances from the wrong chain (Low)

- **Steps:** point `GOAT_RPC_URL` at a node on chain 48816.
- **Expected:** `WRONG CHAIN`.
- **Actual:** prints that chain's gas balance as if it were mainnet.
- **Cause:** the only RPC script without a chain check.
- **Fix:** check for chain 2345 first.

### BUG-14 — `merchant-check` says `LISTED ✓` for a maintenance page (Medium)

- **Steps:** the API returns HTTP 200 with an HTML body.
- **Expected:** an error.
- **Actual:** `LISTED ✓  id=undefined`, then advice to add USDC.e in the portal.
- **Cause:** the SDK turns an unparseable 200 into an empty merchant.
- **Fix:** require a merchant ID in the response.

### BUG-15 — `check-order` retries permanent errors for 15 minutes (Low)

- **Steps:** run with no API secret set, or with an order ID that returns 404 or 401.
- **Expected:** fails at once and says why.
- **Actual:** retries every 5 seconds for 15 minutes.
- **Cause:** every error was treated as temporary.
- **Fix:** check credentials first; stop on 400, 401, 403 and 404. Other errors still retry.

### BUG-16 — `check-order` crashes if one proof download fails (Low)

- **Steps:** the order is confirmed and `/proof` returns 503 once.
- **Expected:** retry.
- **Actual:** uncaught exception.
- **Cause:** the proof request was outside the `try` block.
- **Fix:** retry temporary failures; stop on 400, 401, 403 and 404.

## Funding and docs

### BUG-17 — `fund-student` ignores `GOAT_RPC_URL` and skips the freshness check (Medium)

- **Steps:** set `GOAT_RPC_URL` to a healthy or a stale node and run the script.
- **Expected:** uses that node, and refuses it if it is stale.
- **Actual:** always calls `rpc.goat.network` and never checks freshness, so it plans real
  transfers from balances that may be old.
- **Cause:** the URL was hardcoded, and the script was missed when the freshness check was added.
- **Fix:** use the shared `RPC_URL` and `assertRpcFresh`.

### BUG-18 — Quickstart never loads the `.env` it tells you to create (Low)

- **Steps:** follow the README: `cp .env.example .env`, fill it in, run the step 3 commands.
- **Expected:** the scripts read `.env`.
- **Actual:** `STUDENT_ADDRESS is not set`, `Set GOATX402_MERCHANT_ID`, `Missing env: …`.
- **Cause:** nothing in the repo loads `.env`.
- **Fix:** the commands now use `node --env-file=.env` (Node 20.6 or later), in the README and on
  the project page.
