// balance-check.mjs  —  READ ONLY. No key required. Sends nothing.  (ethers v6)
// usage: node balance-check.mjs [address]      env fallback: WALLET_ADDRESS
//        defaults to wallet A (merchant/Aitch) so `npm run balance` is unchanged.
import { ethers } from 'ethers';
import { assertRpcFresh, RPC_URL } from '../lib/rpc-freshness.mjs';

const RPC    = RPC_URL;
const CHAIN  = 2345n;
const USDC_E = '0x3022b87ac063DE95b1570F46f5e470F8B53112D8';
const WALLET_A = '0x09eE632927821d7B18Ac76Ff743821A30DA7c6bF'; // merchant / Aitch
const WALLET = process.argv[2] || process.env.WALLET_ADDRESS || WALLET_A;

if (!ethers.isAddress(WALLET)) {
  console.error(`Not a valid address: ${WALLET}`);
  process.exit(1);
}

// Echo the address so a run is self-documenting — you can never mistake which
// wallet a given output describes.
console.log(`Reading ${WALLET}${WALLET.toLowerCase() === WALLET_A.toLowerCase() ? '  (wallet A — merchant/Aitch)' : ''}`);

const ERC20 = [
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
];

const provider = new ethers.JsonRpcProvider(RPC);
const token = new ethers.Contract(USDC_E, ERC20, provider);

try {
  const { chainId } = await provider.getNetwork();
  if (chainId !== CHAIN) throw new Error(`WRONG CHAIN: got ${chainId}, want ${CHAIN}`);

  // A stale node reports old balances as if they were current. Fail loudly instead.
  const { blockNumber, ageSeconds } = await assertRpcFresh(provider);
  console.log(`RPC head block ${blockNumber} (${ageSeconds}s old) ✓`);

  // Native BTC gas — required to actually SEND a payment, not just hold tokens.
  const gasRaw = await provider.getBalance(WALLET);
  console.log(`Gas  (BTC): ${ethers.formatEther(gasRaw)}  (raw=${gasRaw})`);

  // USDC.e token balance — the funds you'd be paying with.
  const [raw, decimals, symbol] = await Promise.all([
    token.balanceOf(WALLET),
    token.decimals(),
    token.symbol(),
  ]);
  console.log(`${symbol}: ${ethers.formatUnits(raw, decimals)}  (raw=${raw}, decimals=${decimals})`);
} catch (err) {
  console.error('Read failed:', err?.shortMessage ?? err?.message ?? err);
  console.error("→ Test RPC: curl -s https://rpc.goat.network -X POST " +
    "-H 'content-type: application/json' " +
    `-d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'`);
  // Explicit exit: ethers keeps retrying network detection, which would hold the process open.
  process.exit(1);
}
