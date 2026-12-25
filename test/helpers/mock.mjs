// mock.mjs — in-process stand-ins for the GOAT RPC node and the x402 API, plus a runner
// that executes a payment script against them. Loopback only; keys are random per run.
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SANDBOX = new URL("./sandbox.mjs", import.meta.url).href;

export const CHAIN = 2345;
export const USDC = "0x3022b87ac063DE95b1570F46f5e470F8B53112D8";
export const WALLET_A = "0x09eE632927821d7B18Ac76Ff743821A30DA7c6bF";

// Throwaway wallets, generated in memory. Never funded, never written to disk.
export const payer = ethers.Wallet.createRandom();
export const merchantWallet = ethers.Wallet.createRandom();

const hex = (n) => ethers.toQuantity(n);
const word = (n) => ethers.toBeHex(n, 32);
const abi = ethers.AbiCoder.defaultAbiCoder();
const now = () => Math.floor(Date.now() / 1000);

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      handler(req, res, body);
    });
    server.listen(0, "127.0.0.1", () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => { server.closeAllConnections(); server.close(); },
    }));
  });
}

/** Mock JSON-RPC node. `sent` collects every broadcast transaction. */
export async function mockRpc(opts = {}) {
  const o = {
    chainId: CHAIN, headAge: 0, gas: 10n ** 15n, usdc: 5_000_000n, decimals: 6,
    receiptStatus: 1, mines: true, sendError: null, httpStatus: 200, ...opts,
  };
  const sent = [];
  const calls = [];
  const blockHash = ethers.id("block");

  const answer = (method, params) => {
    calls.push(method);
    switch (method) {
      case "eth_chainId": return hex(o.chainId);
      case "net_version": return String(o.chainId);
      case "eth_blockNumber": return hex(1000 + calls.length);
      case "eth_getBlockByNumber": return {
        number: hex(1000), hash: blockHash, parentHash: ethers.id("parent"),
        timestamp: hex(now() - o.headAge), nonce: "0x0000000000000000", difficulty: "0x0",
        gasLimit: hex(30_000_000), gasUsed: "0x0", miner: ethers.ZeroAddress,
        extraData: "0x", baseFeePerGas: hex(1000), transactions: [],
      };
      case "eth_getBalance": return hex(o.gas);
      case "eth_gasPrice": case "eth_maxPriorityFeePerGas": return hex(1000);
      case "eth_estimateGas": return hex(50_000);
      case "eth_getTransactionCount": return "0x0";
      case "eth_call": {
        const selector = params[0].data.slice(0, 10);
        if (selector === "0x70a08231") return word(o.usdc);
        if (selector === "0x313ce567") return word(o.decimals);
        if (selector === "0x95d89b41") return abi.encode(["string"], ["USDC.e"]);
        throw new Error(`mock: unhandled eth_call ${selector}`);
      }
      case "eth_sendRawTransaction": {
        if (o.sendError) throw new Error(o.sendError);
        const tx = ethers.Transaction.from(params[0]);
        sent.push(tx);
        return tx.hash;
      }
      case "eth_getTransactionReceipt": {
        const tx = sent.find((t) => t.hash === params[0]);
        if (!tx || !o.mines) return null;
        return {
          to: tx.to, from: tx.from, contractAddress: null, transactionIndex: "0x0",
          gasUsed: hex(50_000), cumulativeGasUsed: hex(50_000), effectiveGasPrice: hex(1000),
          logsBloom: "0x" + "00".repeat(256), blockHash, transactionHash: tx.hash, logs: [],
          blockNumber: hex(1001), type: "0x2", status: hex(o.receiptStatus),
        };
      }
      case "eth_getTransactionByHash": return null;
      default: throw new Error(`mock: unhandled ${method}`);
    }
  };

  const server = await listen((req, res, body) => {
    if (o.httpStatus !== 200) { res.writeHead(o.httpStatus); return res.end("down"); }
    const one = ({ id, method, params }) => {
      try { return { jsonrpc: "2.0", id, result: answer(method, params) }; }
      catch (e) { return { jsonrpc: "2.0", id, error: { code: -32000, message: e.message } }; }
    };
    const parsed = JSON.parse(body);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(one) : one(parsed)));
  });
  return { ...server, sent, calls };
}

/**
 * Mock x402 API. `statuses` is the sequence of answers to status polls (the last one
 * repeats); a number means "reply with that HTTP status".
 */
export async function mockX402(opts = {}) {
  const o = {
    payTo: merchantWallet.address, statuses: ["PAYMENT_CONFIRMED"], proof: [200],
    expiresIn: 1200, merchantBody: null, ...opts,
  };
  const created = [];
  const cancelled = [];
  let polls = 0;
  let proofs = 0;

  const server = await listen((req, res, body) => {
    const json = (code, v) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    const next = (list, i) => list[Math.min(i, list.length - 1)];

    if (req.url.startsWith("/merchants/")) {
      if (o.merchantBody !== null) { res.writeHead(200); return res.end(o.merchantBody); }
      return json(200, {
        merchant_id: "TestMerchant", receive_type: "DIRECT",
        wallets: [{ address: o.payTo, chain_id: CHAIN, token_symbol: "USDC", token_contract: USDC }],
      });
    }
    if (req.method === "POST" && req.url === "/api/v1/orders") {
      const order = JSON.parse(body);
      created.push(order);
      return json(402, {
        order_id: "order-1", flow: "ERC20_DIRECT", token_symbol: "USDC",
        accepts: [{ network: `eip155:${CHAIN}`, asset: USDC, payTo: o.payTo, amount: o.amount ?? order.amount_wei }],
        extensions: { goatx402: { destinationChain: `eip155:${CHAIN}`, expiresAt: now() + o.expiresIn } },
      });
    }
    if (req.url.endsWith("/cancel")) { cancelled.push(req.url); return json(200, {}); }
    if (req.url.endsWith("/proof")) {
      const code = next(o.proof, proofs++);
      if (code !== 200) return json(code, { error: `proof HTTP ${code}` });
      return json(200, {
        payload: { from_addr: payer.address, to_addr: o.payTo, tx_hash: ethers.id("tx"), flow: "ERC20_DIRECT" },
        signature: ethers.id("sig"),
      });
    }
    if (req.url.startsWith("/api/v1/orders/")) {
      const s = next(o.statuses, polls++);
      if (typeof s === "number") return json(s, { error: `mock HTTP ${s}` });
      return json(200, {
        order_id: "order-1", merchant_id: "TestMerchant", token_symbol: "USDC",
        amount_wei: "1000000", status: s,
      });
    }
    json(404, { error: "mock: no route" });
  });
  return { ...server, created, cancelled, polls: () => polls };
}

/** Environment for the scripts. Starts empty so nothing real leaks in from the host. */
export function envFor({ rpc, api, ...extra } = {}) {
  return {
    PATH: process.env.PATH,
    GOAT_RPC_URL: rpc?.url ?? "http://127.0.0.1:1",
    GOATX402_API_URL: api?.url ?? "http://127.0.0.1:1",
    GOATX402_MERCHANT_ID: "TestMerchant",
    GOATX402_API_KEY: "test-key",
    GOATX402_API_SECRET: "test-secret",
    STUDENT_ADDRESS: payer.address,
    STUDENT_PRIVATE_KEY: payer.privateKey,
    AGENT_ADDRESS: merchantWallet.address,
    WALLET_PRIVATE_KEY: merchantWallet.privateKey,
    ...extra,
  };
}

/**
 * Run a script to completion. `input: null` closes stdin at once; `inputDelay` holds the
 * answer back. A script still alive after `killAfter` ms is killed: { hung: true }.
 */
export function run(script, args = [], { env = envFor(), input = null, inputDelay = 0, scale = 1, killAfter = 15_000, cwd = ROOT } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", SANDBOX, ROOT + script, ...args], {
      cwd, env: { ...env, TEST_TIME_SCALE: String(scale) },
    });
    let out = "";
    let hung = false;
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.stdin.on("error", () => {});
    if (input === null) child.stdin.end();
    else setTimeout(() => child.stdin.end(input), inputDelay);
    const timer = setTimeout(() => { hung = true; child.kill("SIGKILL"); }, killAfter);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, hung }); });
  });
}
