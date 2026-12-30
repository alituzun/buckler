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
  for (const id of ["singleKey", "controllerKeyExposed", "canMint", "verifiedPartial", "permit"]) assert.ok(ids.includes(id), id);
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
const run = (opt, a = A) => { const f = mockFetch(opt); return assess(makeRpc("rpc", f), a, { fetchFn: f }); };
test("a partial match is never shown as a full one", async () => {
  const ids = (r) => r.findings.map((x) => x.id);
  assert.ok(ids(await run()).includes("verifiedPartial")); assert.equal((await run()).findings.find((x) => x.id === "verifiedPartial").level, "info");
  assert.ok(ids(await run({}, QWAP.factory)).includes("verifiedFull"));
});
test("who can mint is tested, not guessed", async () => {
  assert.deepEqual((({ who, capped }) => ({ who, capped }))((await run()).findings.find((x) => x.id === "canMint")), { who: "owner", capped: false });
  const open = (await run({ openMint: true })).findings.find((x) => x.id === "canMint"); assert.equal(open.who, "anyone"); assert.equal(open.level, "high");
});
test("token name, block and permit", async () => { const r = await run(); assert.deepEqual(r.token, { name: "USD Coin", symbol: "USDC", listed: true }); assert.equal(r.block, 0x394d4); assert.equal(r.time, 0x6b34c4cc * 1000); assert.ok(!(await run({}, QWAP.router)).findings.some((x) => x.id === "permit")); });
test("a silent explorer makes the check incomplete, not fine", async () => { const r = await run({ explorerDown: true }, QWAP.router); assert.equal(r.level, "unknown"); });
test("a copied symbol is flagged and odd characters are removed", async () => {
  const fake = "0x3333333333333333333333333333333333333333"; const r = await run({ fake: { [fake]: ["USD\u0007 Coin", "usdc"] } }, fake);
  assert.ok(r.findings.some((x) => x.id === "lookalike")); assert.equal(r.token.name, "USD Coin"); assert.equal(r.token.listed, false);
});
