import test from "node:test"; import assert from "node:assert/strict";
import { parseCommand as p, assess, quote, makeRpc, swapTx, toUnits, TOKENS, QWAP, prepare } from "../src/core.js";
import { mockFetch, OWNER } from "./mock.mjs";
const A = "0xDd4D61DF875cc613E1372c78827a5F4C2741bf11";
test("commands", () => {
  for (const s of ["swap 1.5 QMS to USDC", "Swap 1.5 qms for usdc", "1.5 qms usdc", "convert 1.5 QMS into USDC", "1.5 QMS → USDC"])
    assert.deepEqual(p(s), { type: "swap", amount: "1.5", from: "QMS", to: "USDC" }, s);
  assert.deepEqual(p("exchange 10 USDT for QMS"), { type: "swap", amount: "10", from: "USDT", to: "QMS" });
  assert.deepEqual(p(`send 0.5 QMS to ${A}`), { type: "send", amount: "0.5", token: "QMS", to: A });
  assert.deepEqual(p(`transfer 2 USDC to ${A}`), { type: "send", amount: "2", token: "USDC", to: A });
  assert.deepEqual(p(`is ${A} safe?`), { type: "check", address: A });
  assert.equal(p(A.slice(0, 40)).type, "badAddress");
  assert.equal(p(A.replace("Dd", "dD")).type, "badAddress");
  assert.equal(p("swap 1,000.5 QMS to USDC").type, "badAmount");
  assert.equal(p("swap 1,5 QMS to USDC").type, "badAmount");
  assert.equal(p("swap 1 QMS to QMS").type, "sameToken");
  assert.equal(p("hello").type, "unknown");
  assert.equal(p("send 1 QMS").type, "incompleteSend");
});
test("units", () => { assert.equal(toUnits("1.5", "USDC"), 1500000n); assert.equal(toUnits("0.0000001", "USDC"), null); assert.equal(toUnits("0", "QMS"), null); });
test("test USDC: single exposed key that can mint is high risk", async () => {
  const f = mockFetch(); const r = await assess(makeRpc("rpc", f), A, { fetchFn: f });
  assert.equal(r.level, "high"); const ids = r.findings.map((x) => x.id);
  for (const id of ["singleKey", "controllerKeyExposed", "canMint", "verified"]) assert.ok(ids.includes(id), id);
  assert.equal(r.controllers[0].address.toLowerCase(), OWNER);
});
test("router: no admin", async () => { const f = mockFetch(); const r = await assess(makeRpc("rpc", f), QWAP.router, { fetchFn: f }); assert.equal(r.level, "ok"); assert.ok(r.findings.some((x) => x.id === "noAdminFound")); });
test("RPC failure is never reported as safe", async () => { const f = async () => { throw new Error("offline"); }; const r = await assess(makeRpc("rpc", f), A, { fetchFn: f }); assert.equal(r.level, "unknown"); assert.ok(!r.findings.some((x) => x.level === "ok")); });
test("quote and minimum", async () => {
  const q = await quote(makeRpc("rpc", mockFetch()), "QMS", "USDC", 10n ** 18n);
  assert.equal(q.out, 0x79543n); assert.equal(q.minOut, (0x79543n * 99n) / 100n); assert.ok(q.impactBps < 5, "impact " + q.impactBps);
  const tx = swapTx({ from: "QMS", to: "USDC", amountIn: 10n ** 18n, ...q, account: A });
  assert.ok(tx.data.startsWith("0x7ff36ab5")); assert.equal(BigInt(tx.value), 10n ** 18n);
});
test("a reverting transaction is stopped before signing", async () => {
  const f = mockFetch({ revertSim: true });
  await assert.rejects(prepare(makeRpc("rpc", f), { to: QWAP.router, value: "0x0", data: "0x7ff36ab5" }, A), (e) => e.reverted === true);
});
