// sandbox.mjs — preloaded (node --import) into every script under test.
//
// 1. Refuses every non-loopback socket, so a test can never reach a live RPC node, the
//    x402 API or anything else, whatever URL the script under test is hardcoded to.
// 2. Optionally speeds up the clock (TEST_TIME_SCALE) so 2- and 15-minute poll windows
//    finish in seconds. Timers and Date.now() are scaled together.
import net from "node:net";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const realConnect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === "object" && first !== null
    ? first.host ?? first.hostname ?? "localhost"
    : typeof args[1] === "string" ? args[1] : "localhost";
  if (!LOOPBACK.has(host)) {
    process.stderr.write(`SANDBOX BLOCKED ${host}\n`);
    process.nextTick(() => this.destroy(new Error(`sandbox: outbound connection to ${host} blocked`)));
    return this;
  }
  return realConnect.apply(this, args);
};

const scale = Number(process.env.TEST_TIME_SCALE || 1);
if (scale !== 1) {
  const realNow = Date.now;
  const start = realNow();
  Date.now = () => Math.floor(start + (realNow() - start) * scale);
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms = 0, ...rest) => realSetTimeout(fn, ms / scale, ...rest);
}
