import Anthropic from "@anthropic-ai/sdk";
import { getStore } from "@netlify/blobs";
import { makeRpc } from "../../src/core.js";
import { cleanRequest, runAgent } from "../../src/agent.js";

// Netlify's free plan pauses the whole site when its credits run out, so the agent stops well before that.
// $1 of model use is 180 credits: $0.50 a month is about 90 of the 300 free credits.
const MONTHLY_USD = Number(process.env.AGENT_MONTHLY_USD || 0.5);
const DAILY_USD = MONTHLY_USD / 5;
const cost = (u) => ((u?.input_tokens || 0) * 0.1 + (u?.cache_creation_input_tokens || 0) * 0.125 + (u?.cache_read_input_tokens || 0) * 0.01 + (u?.output_tokens || 0) * 0.5) / 1e6;
const json = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

export default async (req) => {
  // Keeps other websites from using this endpoint in their pages. It is not a login.
  const origin = req.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(req.url).host) return json(403, "origin");
  const raw = await req.text(); if (raw.length > 20000) return json(413, "size");
  let request; try { request = cleanRequest(JSON.parse(raw)); } catch { request = null; }
  if (!request) return json(400, "request");

  const day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  let store, spent;
  try {
    store = getStore({ name: "agent-budget", consistency: "strong" });
    const [d, m] = await Promise.all([store.get("day-" + day), store.get("month-" + month)]);
    spent = { d: Number(d || 0), m: Number(m || 0) };
  } catch (e) { console.error("budget store", e?.message); return json(503, "unavailable"); }
  if (spent.d >= DAILY_USD || spent.m >= MONTHLY_USD) return json(503, "budget");

  const enc = new TextEncoder(); let used = 0;
  return new Response(new ReadableStream({
    async start(c) {
      const send = (o) => c.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      try {
        const client = new Anthropic({ timeout: 25000, maxRetries: 1 });
        const result = await runAgent({ client, rpc: makeRpc(), fetchFn: fetch, request, onStep: (label) => send({ step: label }), onUsage: (u) => { used += cost(u); } });
        send({ done: true, ...result });
      } catch (e) { console.error("agent", e?.status, e?.message); send({ error: "unavailable" }); }
      try {
        const [d, m] = await Promise.all([store.get("day-" + day), store.get("month-" + month)]);
        await Promise.all([store.set("day-" + day, String(Number(d || 0) + used)), store.set("month-" + month, String(Number(m || 0) + used))]);
      } catch (e) { console.error("budget write", e?.message); }
      c.close();
    },
  }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
};

export const config = { path: "/api/agent", method: "POST", rateLimit: { windowLimit: 12, windowSize: 60, aggregateBy: ["ip", "domain"] } };
