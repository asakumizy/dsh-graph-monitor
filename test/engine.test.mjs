// Standalone test of the graph-monitor host engine + HTTP handler, with a
// stubbed Cordis ctx (no real services). Run with node from a directory where
// @deepseek-ai/dsh-home-paths resolves (the profiles shared node_modules).
import { GraphMonitorEngine, apply } from "../lib/index.js";

function stubCtx() {
  const listeners = new Map();
  const ctx = {
    logger: { warn: (...a) => console.warn("[warn]", ...a), info: () => {} },
    sessions: {
      sessions: new Map(),
      get: (id) => ctx.sessions.sessions.get(id),
    },
    events: {
      dispatch: () => [],
    },
    emit: () => {},
    tools: { register: () => () => {} },
    commands: { register: () => () => {} },
    systemPrompt: { section: () => ({}) },
    provided: null,
    provide(name, value) { ctx.provided = { name, value }; return () => {}; },
    effect(fn) { const result = fn(); return typeof result === "function" ? result : () => {}; },
    get(name) { return ctx.webServer; },
    webServer: null,
  };
  return ctx;
}

function fakeSession(id) {
  const events = [];
  return {
    id,
    append(type, data) {
      const event = { type, seq: events.length, time: Date.now(), data: JSON.parse(JSON.stringify(data)) };
      events.push(event);
      return event;
    },
    get events() { return events; },
  };
}

// A tiny node:http-like fake that captures the route handler.
function fakeWebServer(ctx) {
  const routes = [];
  return {
    register(route) { routes.push(route); return () => {}; },
    routes,
  };
}

function makeRequest(method, path, body) {
  return {
    method,
    url: path,
    [Symbol.asyncIterator]: async function* () {
      if (body !== void 0) yield Buffer.from(JSON.stringify(body));
    },
  };
}

function readResponse(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.writeHead = (status, headers) => { res.__status = status; res.__headers = headers; };
    res.end = (chunk) => {
      chunks.push(chunk || "");
      resolve({ status: res.__status, body: Buffer.concat(chunks.map((c) => Buffer.isBuffer(c) ? c : Buffer.from(c))).toString("utf8") });
    };
    res.on = () => {};
  });
}

const failures = [];
function check(name, cond, extra) {
  if (cond) console.log("  PASS", name);
  else { failures.push(name); console.log("  FAIL", name, extra !== void 0 ? JSON.stringify(extra) : ""); }
}

async function main() {
  const ctx = stubCtx();
  const session = fakeSession("session-test-1");
  ctx.sessions.sessions.set(session.id, session);
  const ws = fakeWebServer(ctx);
  ctx.webServer = ws;

  apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10 });
  await new Promise((r) => setTimeout(r, 50)); // let seed() finish

  const engine = ctx.provided.value;
  check("service provided", engine !== null && typeof engine.listWorkflows === "function");
  const workflows = engine.listWorkflows();
  check("builtin workflows seeded", ["research-triage", "text-pipeline", "customer-agent"].every((id) => workflows.some((w) => w.id === id)), workflows.map((w) => w.id));

  const handler = ws.routes[0].handler;
  check("route registered under /graph-monitor", ws.routes[0].path === "/graph-monitor");

  // --- workflow list via HTTP ---
  {
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("GET", "/graph-monitor/workflows"), res);
    const out = await done;
    const body = JSON.parse(out.body);
    check("GET workflows returns builtins", ["research-triage", "text-pipeline", "customer-agent"].every((id) => body.workflows.some((w) => w.id === id)));
    check("GET workflows has catalog", body.catalog && Object.keys(body.catalog.handlers).length >= 3);
  }

  // --- run the research-triage workflow with session events ---
  let runId;
  {
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("POST", "/graph-monitor/workflows/research-triage/run", { input: "help me research RAG papers, yes", sessionId: session.id }), res);
    const out = await done;
    runId = JSON.parse(out.body).runId;
    check("run started", typeof runId === "string" && runId.startsWith("run-"));
  }

  // Poll until the run completes.
  let final = null;
  for (let i = 0; i < 200 && final === null; i++) {
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("GET", "/graph-monitor/runs/" + runId), res);
    const out = JSON.parse((await done).body);
    if (out.ok && out.run.status !== "running") final = out.run;
    else await new Promise((r) => setTimeout(r, 20));
  }
  check("run completed", final !== null && final.status === "completed", final && final.status);
  check("run executed nodes in order", final.order.join(",") === "triage,small", final && final.order.join(","));
  const triage = final.nodes["triage"];
  check("node detail has input/output/duration", triage && triage.input !== void 0 && triage.output !== void 0 && triage.durationMs >= 0);
  check("session got graph/run + graph/run-end", session.events.some((e) => e.type === "graph/run") && session.events.some((e) => e.type === "graph/run-end"));

  // --- state log with cursor ---
  let state1, state2;
  {
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("GET", "/graph-monitor/state?cursor=0"), res);
    state1 = JSON.parse((await done).body);
    check("state log non-empty", state1.events.length > 0);
    check("state log has graph/start + graph/end", state1.events.some((e) => e.type === "graph/start") && state1.events.some((e) => e.type === "graph/end"));
    const res2 = {};
    const done2 = readResponse(res2);
    await handler(makeRequest("GET", "/graph-monitor/state?cursor=" + state1.cursor), res2);
    state2 = JSON.parse((await done2).body);
    check("cursor incremental: no replay", state2.events.length === 0);
  }

  // --- custom workflow save/validate/delete ---
  let savedId;
  {
    const custom = {
      id: "my-test-wf",
      name: "My test",
      entry: "a",
      nodes: [
        { id: "a", kind: "fn", label: "A", handler: "uppercase" },
        { id: "b", kind: "echo", label: "B" }
      ],
      edges: [
        { src: "START", dst: "a", label: "start" },
        { src: "a", dst: "b", label: "next" },
        { src: "b", dst: "END", label: "done" }
      ]
    };
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("PUT", "/graph-monitor/workflows", { workflow: custom }), res);
    const out = JSON.parse((await done).body);
    check("custom workflow saved", out.ok === true && out.workflow.id === "my-test-wf");
    savedId = out.workflow.id;
  }
  {
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("POST", "/graph-monitor/workflows/" + savedId + "/run", { input: "hello world" }), res);
    const runId2 = JSON.parse((await done).body).runId;
    let final2 = null;
    for (let i = 0; i < 200 && final2 === null; i++) {
      const r2 = {};
      const d2 = readResponse(r2);
      await handler(makeRequest("GET", "/graph-monitor/runs/" + runId2), r2);
      const o2 = JSON.parse((await d2).body);
      if (o2.ok && o2.run.status !== "running") final2 = o2.run;
      else await new Promise((r) => setTimeout(r, 20));
    }
    const a = final2.nodes["a"];
    check("fn handler ran (uppercase)", a && a.output === "HELLO WORLD", a && a.output);
  }
  {
    // invalid workflow should be rejected
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("PUT", "/graph-monitor/workflows", { workflow: { id: "bad id with spaces!", name: "", entry: "nope", nodes: [], edges: [] } }), res);
    const out = JSON.parse((await done).body);
    check("invalid workflow rejected", out.ok === false && Array.isArray(out.errors) && out.errors.length > 0);
  }
  {
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("DELETE", "/graph-monitor/workflows/" + savedId), res);
    const out = JSON.parse((await done).body);
    check("custom workflow deleted", out.ok === true);
  }
  {
    // deleting a builtin must fail
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("DELETE", "/graph-monitor/workflows/research-triage"), res);
    const out = JSON.parse((await done).body);
    check("builtin delete rejected", out.ok === false);
  }

  // --- persistence: saved file exists on disk ---
  {
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("PUT", "/graph-monitor/workflows", { workflow: {
      id: "persist-check", name: "Persist", entry: "x",
      nodes: [{ id: "x", kind: "echo", label: "X" }],
      edges: [{ src: "START", dst: "x" }, { src: "x", dst: "END" }]
    } }), res);
    await done;
    const { readdir } = await import("node:fs/promises");
    const { dshHomePath } = await import("@deepseek-ai/dsh-home-paths");
    const dir = dshHomePath("graph-monitor", "workflows");
    const files = await readdir(dir);
    check("workflow persisted to ~/.dsh/graph-monitor/workflows", files.includes("persist-check.json"), files);
    // cleanup
    await handler(makeRequest("DELETE", "/graph-monitor/workflows/persist-check"), { writeHead(){}, end(){} }).catch(() => {});
  }

  console.log(failures.length === 0 ? "\nALL TESTS PASSED" : `\n${failures.length} TEST(S) FAILED`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(2); });
