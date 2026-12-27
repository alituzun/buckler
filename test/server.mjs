import http from "node:http"; import { readFileSync } from "node:fs"; import { mockFetch } from "./mock.mjs"; import { makeRpc, TOKENS } from "../src/core.js"; import { cleanRequest, runAgent } from "../src/agent.js";
const f = mockFetch(); globalThis.__req = [];
const tool = (name, input) => ({ type: "tool_use", id: "t" + Math.random(), name, input }), say = (text) => ({ type: "text", text });
// A scripted model, so the whole path can be tested without a network.
const client = { messages: { create: async ({ messages, system }) => { const last = messages.at(-1), q = [...messages].reverse().find((m) => typeof m.content === "string").content, first = typeof last.content === "string"; let c;
  await new Promise((r) => setTimeout(r, 150));
  if (/half/.test(q)) c = first ? [tool("get_balances", {})] : messages.length < 5 + messages.findLastIndex((m) => typeof m.content === "string") - 1 ? [tool("propose_action", { action: "swap", amount: "2.5", from: "QMS", to_token: "USDC" })] : [say("I prepared a swap of 2.5 QMS, half of your balance. The test USDC contract is high risk, because one wallet can mint new tokens. Review the card before you sign.")];
  else if (/Compare/.test(q)) c = first ? [tool("check_contract", { address: TOKENS.USDC.address }), tool("check_contract", { address: TOKENS.USDT.address })] : [say("They carry the same risk. One wallet, 0xD83a…7Dff, owns both contracts and can mint new tokens in each.")];
  else if (/why/i.test(q)) c = [say("Context: " + system[1].text)];
  else c = [say("<img src=x onerror=alert(1)> hello")]; return { content: c, usage: {} }; } } };
http.createServer((q, s) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", async () => {
  if (q.url.startsWith("/bal/")) { globalThis.__bal = BigInt(q.url.slice(5)); return s.end("ok"); }
  if (q.url.startsWith("/down/")) { globalThis.__down = q.url.slice(6); return s.end("ok"); }
  if (q.url === "/api/agent") { if (globalThis.__down) { s.statusCode = Number(globalThis.__down); return s.end('{"error":"budget"}'); } const r = await runAgent({ client, rpc: makeRpc("rpc", f), fetchFn: f, request: cleanRequest(JSON.parse(b)), onStep: (x) => s.write(JSON.stringify({ step: x }) + "\n") }); return s.end(JSON.stringify({ done: true, ...r }) + "\n"); }
  if (q.url !== "/mock") { s.setHeader("content-type", "text/html"); return s.end(readFileSync("dist/index.html")); }
  const j = JSON.parse(b); const r = await f(j.url, { body: j.body }); s.end(JSON.stringify(await r.json())); }); }).listen(8123, () => console.log("up"));
