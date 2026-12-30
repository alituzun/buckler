// Buckler core: chain access, command parsing, risk checks, swap building.
// No DOM here, so everything can be unit tested.
import { encodeFunctionData, decodeFunctionResult, parseAbi, getAddress, isAddress, parseUnits } from "viem";

export const CHAIN = {
  id: 19480, hex: "0x4c18", name: "QMS Testnet",
  rpc: "https://rpc.testnet.qms.finance",
  explorer: "https://testnet.qmsscan.io",
  faucet: "https://faucet.testnet.qms.finance",
};
// Checked against the live network on 2026-12-27. A testnet reset can invalidate these.
export const QWAP = {
  router: "0x59Ca63b6C1e0B42377edB27d93AA9c1a211f1cb1",
  factory: "0x2654735749D263ae355565a448d75c7D4184646b",
  wqms: "0x9AA510295aC664A3d5A3182a3eFe959DE2B12c34",
};
export const TOKENS = {
  QMS: { symbol: "QMS", decimals: 18, address: null },
  USDC: { symbol: "USDC", decimals: 6, address: "0xDd4D61DF875cc613E1372c78827a5F4C2741bf11" },
  USDT: { symbol: "USDT", decimals: 6, address: getAddress("0x5d1386fc130143f92511bc2d18124d3e414ed429") },
};
export const SLIPPAGE_BPS = 100n; // 1%

const ABI = parseAbi([
  "function owner() view returns (address)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function cap() view returns (uint256)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function nonces(address) view returns (uint256)",
  "function mint(address,uint256)",
  "function feeToSetter() view returns (address)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "function getPair(address,address) view returns (address)",
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function token0() view returns (address)",
  "function getAmountsOut(uint256,address[]) view returns (uint256[])",
  "function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])",
  "function swapExactTokensForETH(uint256,uint256,address[],address,uint256) returns (uint256[])",
  "function swapExactTokensForTokens(uint256,uint256,address[],address,uint256) returns (uint256[])",
]);
export const encode = (functionName, args = []) => encodeFunctionData({ abi: ABI, functionName, args });
export const toHex = (n) => "0x" + BigInt(n).toString(16);
const ZERO = "0x0000000000000000000000000000000000000000";

export class RpcError extends Error {
  constructor(message, reverted) { super(message); this.reverted = reverted; }
}

export function makeRpc(url = CHAIN.rpc, fetchFn = (...a) => fetch(...a)) {
  let id = 0;
  const call = async (method, params = []) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 12000);
        let body;
        try {
          const res = await fetchFn(url, {
            method: "POST", signal: ctl.signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
          });
          body = await res.json();
        } finally { clearTimeout(timer); }
        if (body.error) {
          const msg = String(body.error.message || "RPC error");
          throw new RpcError(msg, body.error.code === 3 || /revert/i.test(msg));
        }
        return body.result;
      } catch (e) {
        if (e.reverted || attempt >= 2) throw e instanceof RpcError ? e : new RpcError(String(e.message || e), false);
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  };
  // Returns undefined when the contract has no such function. Network failures still throw,
  // so "could not check" is never mistaken for "nothing found".
  const read = async (to, functionName, args = []) => {
    let data;
    try { data = await call("eth_call", [{ to, data: encode(functionName, args) }, "latest"]); }
    catch (e) { if (e.reverted) return undefined; throw e; }
    if (!data || data === "0x") return undefined;
    try { return decodeFunctionResult({ abi: ABI, functionName, data }); } catch { return undefined; }
  };
  return { call, read };
}

/* ---------- Commands ---------- */
const NUM = "(\\d+(?:\\.\\d+)?)";
const SYM = "(qms|usdc|usdt)";
export function parseCommand(raw) {
  const text = String(raw || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return { type: "empty" };
  const addrs = text.match(/0x[a-f0-9]+/g) || [];
  if (addrs.some((a) => a.length !== 42) || addrs.length > 1) return { type: "badAddress" };
  let address = null;
  if (addrs.length) {
    const original = String(raw).match(/0x[a-fA-F0-9]{40}/i)?.[0];
    const mixed = original && /[a-f]/.test(original.slice(2)) && /[A-F]/.test(original.slice(2));
    if (!original || (mixed && !isAddress(original))) return { type: "badAddress" };
    address = getAddress(original.toLowerCase().replace(/^0X/i, "0x"));
  }
  const nums = text.replace(/0x[a-f0-9]+/g, " ").match(/\d+(?:[.,]\d+)*/g) || [];
  if (nums.length > 1 || (nums[0] && !/^\d+(?:\.\d+)?$/.test(nums[0]))) return { type: "badAmount" };

  const sending = /(send|transfer)/.test(text);
  const m1 = text.match(new RegExp(NUM + "\\s*" + SYM));
  if (sending) {
    if (!address || !m1) return { type: "incompleteSend" };
    return { type: "send", amount: m1[1], token: m1[2].toUpperCase(), to: address };
  }
  const m = text.match(new RegExp(NUM + "\\s*" + SYM + "\\s+(?:to|for|into|->|→|>)?\\s*" + SYM));
  if (m && !address) {
    const from = m[2].toUpperCase(), to = m[3].toUpperCase();
    if (from === to) return { type: "sameToken" };
    return { type: "swap", amount: m[1], from, to };
  }
  if (address) return { type: "check", address };
  return { type: "unknown" };
}

// Only complete, unambiguous commands. Everything else goes to the agent.
export function directCommand(raw) {
  const s = String(raw || "").trim(), n = "\\d+(?:\\.\\d+)?", sym = "(?:qms|usdc|usdt)", a = "0x[a-fA-F0-9]{40}";
  const ok = [`(?:(?:swap|convert|exchange)\\s+)?${n}\\s*${sym}\\s+(?:to|for|into|->|→)\\s*${sym}`, `(?:send|transfer)\\s+${n}\\s*${sym}\\s+to\\s+${a}`, `(?:check\\s+)?${a}`].some((p) => new RegExp(`^${p}[.!]?$`, "i").test(s));
  if (!ok) return null;
  const cmd = parseCommand(s);
  return ["swap", "send", "check"].includes(cmd.type) ? cmd : null;
}

/* ---------- Risk checks ---------- */
const SLOT_ADMIN = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
const SLOT_IMPL = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const word = (w) => { const h = String(w || "0x").slice(2).padStart(64, "0"); return getAddress("0x" + h.slice(24)); };
const RANK = { ok: 0, info: 0, warn: 1, unknown: 2, high: 3 };
export const worst = (levels) => levels.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");

async function describeController(rpc, address, role) {
  if (address === ZERO) return { role, address, type: "renounced" };
  const code = await rpc.call("eth_getCode", [address, "latest"]);
  if (code === "0x" || code.startsWith("0xef0100")) {
    const nonce = BigInt(await rpc.call("eth_getTransactionCount", [address, "latest"]));
    return { role, address, type: "wallet", exposed: nonce > 0n };
  }
  const [threshold, owners] = [await rpc.read(address, "getThreshold"), await rpc.read(address, "getOwners")];
  if (threshold !== undefined && owners?.length) {
    const nonces = await Promise.all(owners.slice(0, 20).map((o) => rpc.call("eth_getTransactionCount", [o, "latest"])));
    return { role, address, type: "multisig", threshold: Number(threshold), owners: owners.length, exposed: nonces.filter((n) => BigInt(n) > 0n).length };
  }
  const inner = await rpc.read(address, "owner");
  if (inner && inner !== ZERO && inner !== address) {
    const c = (await rpc.call("eth_getCode", [inner, "latest"]));
    if (c === "0x" || c.startsWith("0xef0100")) {
      const nonce = BigInt(await rpc.call("eth_getTransactionCount", [inner, "latest"]));
      return { role, address: inner, type: "wallet", exposed: nonce > 0n, via: address };
    }
  }
  return { role, address, type: "contract" };
}

// Token names are chosen by strangers: drop control and direction characters, and keep them short.
export const tidyName = (s) => (typeof s === "string" ? s.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 40) : "");
const PROBE = "0x000000000000000000000000000000000000b0c1"; // an address with no rights anywhere
async function canCall(rpc, from, to, data) {
  try { await rpc.call("eth_call", [{ from, to, data }, "latest"]); return true; } catch (e) { if (e.reverted) return false; throw e; }
}

export async function assess(rpc, address, { fetchFn = (...a) => fetch(...a), label, onProgress = () => {} } = {}) {
  address = getAddress(address);
  const out = { address, label: label || null, kind: "contract", findings: [], controllers: [], level: "ok" };
  const add = (id, level, params = {}) => out.findings.push({ id, level, ...params });
  const source = readSource(fetchFn, address);
  try {
    const [code, head] = await Promise.all([rpc.call("eth_getCode", [address, "latest"]), rpc.call("eth_getBlockByNumber", ["latest", false])]);
    out.block = Number(head.number); out.time = head.timestamp ? Number(head.timestamp) * 1000 : Date.now();
    if (code === "0x" || code.startsWith("0xef0100")) {
      out.kind = "wallet";
      const nonce = BigInt(await rpc.call("eth_getTransactionCount", [address, "latest"]));
      add("isWallet", "info");
      add(nonce > 0n ? "keyExposed" : "keyNotSeen", nonce > 0n ? "warn" : "info");
      out.level = worst(out.findings.map((f) => f.level));
      return out;
    }
    onProgress("found");
    const [adminW, implW, owner, setter, name, symbol, domain, nonceOf] = await Promise.all([
      rpc.call("eth_getStorageAt", [address, SLOT_ADMIN, "latest"]), rpc.call("eth_getStorageAt", [address, SLOT_IMPL, "latest"]),
      rpc.read(address, "owner"), rpc.read(address, "feeToSetter"), rpc.read(address, "name"), rpc.read(address, "symbol"),
      rpc.read(address, "DOMAIN_SEPARATOR"), rpc.read(address, "nonces", [PROBE]),
    ]);
    const impl = word(implW), admin = word(adminW);
    let logic = code;
    if (impl !== ZERO) logic += await rpc.call("eth_getCode", [impl, "latest"]);

    const listed = Object.values(TOKENS).some((x) => x.address === address);
    if (tidyName(name) && tidyName(symbol)) {
      out.token = { name: tidyName(name), symbol: tidyName(symbol), listed };
      const like = out.token.symbol.toUpperCase();
      if (!listed && Object.hasOwn(TOKENS, like)) add("lookalike", "warn", { symbol: like });
    }

    const roleHolders = [admin !== ZERO && ["upgrade", admin], owner !== undefined && ["owner", owner], setter !== undefined && ["fee", setter]].filter(Boolean);
    out.controllers.push(...(await Promise.all(roleHolders.map(([role, a]) => describeController(rpc, a, role)))));
    onProgress("control");

    const canMint = logic.includes("40c10f19"), canPause = logic.includes("8456cb59"), roles = logic.includes("91d14854");
    // Who can really mint is tested with calls that change nothing, not guessed from the code.
    let mint = null;
    if (canMint) {
      const data = encode("mint", [PROBE, 1n]);
      const [anyone, byOwner, cap] = await Promise.all([canCall(rpc, PROBE, address, data), owner && owner !== ZERO ? canCall(rpc, owner, address, data) : false, rpc.read(address, "cap")]);
      mint = { who: anyone ? "anyone" : byOwner ? "owner" : owner === ZERO ? "none" : "unknown", capped: cap !== undefined };
    }

    for (const c of out.controllers) {
      const powers = c.role === "upgrade" ? ["upgrade"] : c.role === "owner" ? [canMint && mint.who !== "anyone" && "mint", canPause && "pause", impl !== ZERO && "upgrade"].filter(Boolean) : [];
      const strong = powers.length > 0;
      if (c.type === "renounced") add("renounced", "ok", { role: c.role });
      else if (c.type === "wallet") {
        add("singleKey", strong ? "high" : "warn", { role: c.role, address: c.address, powers });
        if (c.exposed) add("controllerKeyExposed", "warn", { address: c.address });
      } else if (c.type === "multisig") {
        add("multisig", c.threshold > 1 ? "ok" : strong ? "high" : "warn", { role: c.role, m: c.threshold, n: c.owners });
        if (c.exposed) add("signersExposed", "info", { count: c.exposed, n: c.owners });
      } else add("contractController", "warn", { role: c.role, address: c.address });
    }
    if (impl !== ZERO) add("upgradeable", admin === ZERO && owner === undefined ? "warn" : "info");
    if (mint) add("canMint", mint.who === "anyone" ? "high" : mint.who === "none" ? "info" : "warn", mint);
    if (canPause) add("canPause", owner === ZERO ? "info" : "warn");
    if (roles) add("roles", "warn");
    if (domain !== undefined && nonceOf !== undefined) add("permit", "info");
    if (!out.controllers.length && !roles && impl === ZERO) add("noAdminFound", "ok");
  } catch { add("checkFailed", "unknown"); }

  // If the explorer is down, the check is incomplete. It is never reported as fine.
  const src = await source;
  if (!src) add("explorerDown", "unknown");
  else if (!src.is_verified) add("notVerified", "warn");
  else {
    if (src.is_changed_bytecode) add("codeChanged", "warn");
    if (src.is_fully_verified === true) add("verifiedFull", "ok"); else add("verifiedPartial", "info");
    if (src.name) out.name = tidyName(src.name);
  }
  onProgress("source");
  out.level = worst(out.findings.map((f) => f.level));
  return out;
}
async function readSource(fetchFn, address) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetchFn(`${CHAIN.explorer}/api/v2/smart-contracts/${address}`, { signal: ctl.signal });
    if (res.status === 404) return { is_verified: false };
    return res.ok ? await res.json() : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

/* ---------- Swaps and transfers ---------- */
export const pathFor = (from, to) => {
  const a = TOKENS[from].address || QWAP.wqms, b = TOKENS[to].address || QWAP.wqms;
  return a === QWAP.wqms || b === QWAP.wqms ? [a, b] : [a, QWAP.wqms, b];
};
export function toUnits(amount, symbol) {
  const { decimals } = TOKENS[symbol];
  if ((amount.split(".")[1] || "").length > decimals) return null;
  const v = parseUnits(amount, decimals);
  return v > 0n ? v : null;
}
export async function quote(rpc, from, to, amountIn) {
  const path = pathFor(from, to);
  const amounts = await rpc.read(QWAP.router, "getAmountsOut", [amountIn, path]);
  if (!amounts) return null;
  const out = amounts[amounts.length - 1];
  if (out === 0n) return null;
  // Price impact against pool reserves, before the 0.3% fee per hop.
  let spot = amountIn * 10n ** 18n;
  for (let i = 0; i < path.length - 1; i++) {
    const pair = await rpc.read(QWAP.factory, "getPair", [path[i], path[i + 1]]);
    const [r, t0] = await Promise.all([rpc.read(pair, "getReserves"), rpc.read(pair, "token0")]);
    const [rin, rout] = getAddress(t0) === getAddress(path[i]) ? [r[0], r[1]] : [r[1], r[0]];
    spot = (spot * rout * 997n) / (rin * 1000n);
  }
  const bps = spot > 0n ? 10000n - (out * 10n ** 18n * 10000n) / spot : 0n;
  return { path, out, minOut: (out * (10000n - SLIPPAGE_BPS)) / 10000n, impactBps: Number(bps < 0n ? 0n : bps) };
}
export function swapTx({ from, to, amountIn, minOut, path, account, now = Date.now() }) {
  const deadline = BigInt(Math.floor(now / 1000) + 600);
  if (from === "QMS") return { to: QWAP.router, value: toHex(amountIn), data: encode("swapExactETHForTokens", [minOut, path, account, deadline]) };
  const fn = to === "QMS" ? "swapExactTokensForETH" : "swapExactTokensForTokens";
  return { to: QWAP.router, value: "0x0", data: encode(fn, [amountIn, minOut, path, account, deadline]) };
}
export const approveTx = (symbol, amount) => ({ to: TOKENS[symbol].address, value: "0x0", data: encode("approve", [QWAP.router, amount]) });
export const sendTx = (symbol, to, amount) => symbol === "QMS"
  ? { to, value: toHex(amount), data: "0x" }
  : { to: TOKENS[symbol].address, value: "0x0", data: encode("transfer", [to, amount]) };

export async function balances(rpc, account) {
  const entries = await Promise.all(Object.values(TOKENS).map(async (t) => [t.symbol,
    t.address ? (await rpc.read(t.address, "balanceOf", [account])) ?? null : BigInt(await rpc.call("eth_getBalance", [account, "latest"]))]));
  return Object.fromEntries(entries);
}
// Dry-run first, then add the margins the QMS docs recommend (20% gas, room for base fee growth).
export async function prepare(rpc, tx, from) {
  const req = { ...tx, from };
  await rpc.call("eth_call", [req, "latest"]);
  const [gas, block, tip] = await Promise.all([
    rpc.call("eth_estimateGas", [req]), rpc.call("eth_getBlockByNumber", ["latest", false]), rpc.call("eth_maxPriorityFeePerGas"),
  ]);
  const prio = BigInt(tip);
  return { ...req, gas: toHex((BigInt(gas) * 12n) / 10n), maxPriorityFeePerGas: toHex(prio), maxFeePerGas: toHex(BigInt(block.baseFeePerGas) * 4n + prio * 2n) };
}
