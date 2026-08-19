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
    get(name) { return ctx[name]; },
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

// A code runtime stub that actually evaluates the predicate program, wiring the
// `graph` global with `input` / `stateGet` from the engine's bindings. An
// optional `onRun(req, callCount)` override lets a test script error-then-
// succeed (retry) or inject latency (timeout).
function codeRuntimeStub(opts = {}) {
  const calls = [];
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const runtime = {
    calls,
    // Mutable so a single stub can switch behavior between workflows without
    // re-applying (the engine captures the code runtime once at build time).
    handler: typeof opts.onRun === "function" ? opts.onRun : null,
    async run(req) {
      calls.push(req);
      if (typeof runtime.handler === "function") return await runtime.handler(req, calls.length);
      const bind = (req.bindings || []).find((b) => b && b.global === "graph");
      const graph = {};
      if (bind && bind.functions) for (const [k, fn] of Object.entries(bind.functions)) graph[k] = fn;
      try {
        const value = await new AsyncFunction("graph", req.program)(graph);
        return { value, logs: [] };
      } catch (e) {
        return { error: String(e), logs: [] };
      }
    }
  };
  return runtime;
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
  check("4 builtin workflows seeded", ["research-triage", "text-pipeline", "customer-agent", "parallel-demo"].every((id) => workflows.some((w) => w.id === id)), workflows.map((w) => w.id));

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
    const { join } = await import("node:path");
    const { homedir } = await import("node:os");
    const dir = join(homedir(), ".dsh", "graph-monitor", "workflows");
    const files = await readdir(dir);
    check("workflow persisted to ~/.dsh/graph-monitor/workflows", files.includes("persist-check.json"), files);
    // cleanup
    await handler(makeRequest("DELETE", "/graph-monitor/workflows/persist-check"), { writeHead(){}, end(){} }).catch(() => {});
  }

  // --- parallel-demo: structured state + concurrent branches + merge ---
  {
    const t0 = Date.now();
    const res = {};
    const done = readResponse(res);
    await handler(makeRequest("POST", "/graph-monitor/workflows/parallel-demo/run", { input: "I love this product, it is amazing!" }), res);
    const runId3 = JSON.parse((await done).body).runId;
    let final3 = null;
    for (let i = 0; i < 200 && final3 === null; i++) {
      const r3 = {};
      const d3 = readResponse(r3);
      await handler(makeRequest("GET", "/graph-monitor/runs/" + runId3), r3);
      const o3 = JSON.parse((await d3).body);
      if (o3.ok && o3.run.status !== "running") final3 = o3.run;
      else await new Promise((r) => setTimeout(r, 20));
    }
    const elapsed = Date.now() - t0;
    check("parallel-demo completed", final3 !== null && final3.status === "completed", final3 && final3.status);
    const hasSentiment = final3 && Object.keys(final3.nodes).some((k) => k.startsWith("sentiment"));
    const hasEntities = final3 && Object.keys(final3.nodes).some((k) => k.startsWith("entities"));
    const hasJoin = final3 && Object.keys(final3.nodes).some((k) => k.startsWith("join"));
    check("parallel-demo ran sentiment branch", hasSentiment);
    check("parallel-demo ran entities branch", hasEntities);
    check("parallel-demo merged branches", hasJoin);
    const mergeEvent = final3 && final3.events.find((e) => e.type === "graph/merge");
    const mergeInputs = mergeEvent && Array.isArray(mergeEvent.inputs) ? mergeEvent.inputs : [];
    const mergeStates = mergeInputs.map((i) => i.state).filter(Boolean);
    const mergedData = mergeStates.reduce((acc, s) => Object.assign(acc, s.data || {}), {});
    check("parallel-demo merge captured sentiment", typeof mergedData.sentiment === "string", mergedData);
    check("parallel-demo merge captured entities", typeof mergedData.entities === "string", mergedData);
    check("parallel-demo final summary is a string", final3 && final3.state && typeof final3.state.data.summary === "string", final3 && final3.state);
    // With nodeDelayMs=5 and llmDelayMs=5, sequential would be ~30ms; concurrent should be ~20ms.
    // We only assert it is not absurdly slow, but the order of branch keys proves concurrency.
    check("parallel-demo ran in reasonable time", elapsed < 500, elapsed);
    check("parallel-demo order has branch keys", final3 && final3.order.some((k) => k.includes(":branch-")));
  }

  // --- real executor: fn code + tool execute bound when capability exists ---
  {
    const ctx = stubCtx();
    const codeCalls = [];
    const toolCalls = [];
    ctx.codeRuntime = {
      run: async (req) => { codeCalls.push(req.program); return { value: "CODE_OUTPUT", logs: ["ok"] }; }
    };
    ctx.tools = {
      register: () => () => {},
      execute: async (exec) => { toolCalls.push(exec.name); return { isError: false, value: "TOOL_OUTPUT" }; }
    };
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;

    const fnWf = {
      id: "real-fn", name: "Real fn", entry: "f",
      nodes: [{ id: "f", kind: "fn", label: "F", code: "return 'hello from code'" }],
      edges: [{ src: "START", dst: "f" }, { src: "f", dst: "END" }]
    };
    await engine.saveWorkflow(fnWf);
    const r1 = engine.startRun("real-fn", "input", undefined);
    let run1 = null;
    for (let i = 0; i < 200 && run1 === null; i++) {
      const cur = engine.getRun(r1.runId);
      if (cur && cur.status !== "running") { run1 = cur; break; }
      await new Promise((r) => setTimeout(r, 20));
    }
    check("real fn invoked codeRuntime with its code", codeCalls.length > 0 && codeCalls[0] === "return 'hello from code'", codeCalls);
    check("real fn output comes from codeRuntime value", run1 && run1.finalOutput === "CODE_OUTPUT", run1 && run1.finalOutput);

    const toolWf = {
      id: "real-tool", name: "Real tool", entry: "t",
      nodes: [{ id: "t", kind: "tool", label: "T", tool: "my_tool", arguments: { x: 1 } }],
      edges: [{ src: "START", dst: "t" }, { src: "t", dst: "END" }]
    };
    await engine.saveWorkflow(toolWf);
    const r2 = engine.startRun("real-tool", "input", undefined);
    let run2 = null;
    for (let i = 0; i < 200 && run2 === null; i++) {
      const cur = engine.getRun(r2.runId);
      if (cur && cur.status !== "running") { run2 = cur; break; }
      await new Promise((r) => setTimeout(r, 20));
    }
    check("real tool invoked tools.execute", toolCalls.includes("my_tool"), toolCalls);
    check("real tool output comes from tool value", run2 && run2.finalOutput === "TOOL_OUTPUT", run2 && run2.finalOutput);

    await engine.deleteWorkflow("real-fn");
    await engine.deleteWorkflow("real-tool");
  }

  // --- real executor falls back to simulated when capability is missing ---
  {
    const ctx = stubCtx(); // no codeRuntime / tools.execute
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;
    const fnWf = {
      id: "real-fn-fallback", name: "Real fn fallback", entry: "f",
      nodes: [{ id: "f", kind: "fn", label: "F", code: "return 'x'" }],
      edges: [{ src: "START", dst: "f" }, { src: "f", dst: "END" }]
    };
    await engine.saveWorkflow(fnWf);
    const r = engine.startRun("real-fn-fallback", "input", undefined);
    let run = null;
    for (let i = 0; i < 200 && run === null; i++) {
      const cur = engine.getRun(r.runId);
      if (cur && cur.status !== "running") { run = cur; break; }
      await new Promise((r2) => setTimeout(r2, 20));
    }
    check("real fn without codeRuntime falls back and completes", run && run.status === "completed", run && run.status);
    await engine.deleteWorkflow("real-fn-fallback");
  }

  // --- real executor: agent delegation + llm stream bound when capability exists ---
  {
    const ctx = stubCtx();
    const agentStarts = [];
    const llmStreams = [];
    ctx.subagents = {
      list: () => ["in-process"],
      start: async (provider, request) => {
        agentStarts.push({ provider, prompt: request.prompt });
        return { result: { output: "AGENT_DONE" }, dispose: () => {} };
      }
    };
    ctx.llm = {
      stream: async function* (options) {
        llmStreams.push(options.provider + "/" + options.model);
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: "REAL_LLM" };
        yield { type: "block-end", index: 0, block: { type: "text", text: "REAL_LLM" } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    };
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;

    const execAgent = { options: { provider: "deepseek", model: "deepseek-chat", maxTokens: 100 } };

    const agentWf = {
      id: "real-agent", name: "Real agent", entry: "a",
      nodes: [{ id: "a", kind: "agent", label: "A" }],
      edges: [{ src: "START", dst: "a" }, { src: "a", dst: "END" }]
    };
    await engine.saveWorkflow(agentWf);
    const r1 = engine.startRun("real-agent", "delegate me", undefined, { agent: execAgent, subagentProvider: "in-process" });
    let run1 = null;
    for (let i = 0; i < 200 && run1 === null; i++) {
      const cur = engine.getRun(r1.runId);
      if (cur && cur.status !== "running") { run1 = cur; break; }
      await new Promise((r) => setTimeout(r, 20));
    }
    check("real agent invoked subagents.start with prompt", agentStarts.length > 0 && agentStarts[0].prompt === "delegate me", agentStarts);
    check("real agent output from subagent", run1 && run1.finalOutput === "AGENT_DONE", run1 && run1.finalOutput);

    const llmWf = {
      id: "real-llm", name: "Real llm", entry: "l",
      nodes: [{ id: "l", kind: "llm", label: "L" }],
      edges: [{ src: "START", dst: "l" }, { src: "l", dst: "END" }]
    };
    await engine.saveWorkflow(llmWf);
    const r2 = engine.startRun("real-llm", "think about this", undefined, { agent: execAgent });
    let run2 = null;
    for (let i = 0; i < 200 && run2 === null; i++) {
      const cur = engine.getRun(r2.runId);
      if (cur && cur.status !== "running") { run2 = cur; break; }
      await new Promise((r) => setTimeout(r, 20));
    }
    check("real llm invoked llm.stream with agent route", llmStreams.length > 0 && llmStreams[0] === "deepseek/deepseek-chat", llmStreams);
    check("real llm output from stream", run2 && run2.finalOutput === "REAL_LLM", run2 && run2.finalOutput);

    await engine.deleteWorkflow("real-agent");
    await engine.deleteWorkflow("real-llm");
  }

  // --- new primitives: gate / switch / subgraph ---
  {
    const ctx = stubCtx();
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10 });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;

    async function pollRun(runId) {
      for (let i = 0; i < 200; i++) {
        const cur = engine.getRun(runId);
        if (cur && cur.status !== "running") return cur;
        await new Promise((r) => setTimeout(r, 15));
      }
      return engine.getRun(runId);
    }

    await engine.saveWorkflow({
      id: "gate-pass", name: "Gate pass", entry: "g",
      nodes: [
        { id: "g", kind: "gate", label: "G", condition: { source: "router", name: "containsYes" }, pass: "yes-node" },
        { id: "yes-node", kind: "echo", label: "Yes" }
      ],
      edges: [{ src: "START", dst: "g", label: "start" }, { src: "yes-node", dst: "END", label: "done" }]
    });
    const gatePass = await pollRun(engine.startRun("gate-pass", "yes").runId);
    check("gate passes through on containsYes", gatePass.status === "completed" && gatePass.finalOutput === "yes", gatePass.status + " / " + gatePass.finalOutput);
    check("gate pass routed to pass target", gatePass.order.includes("yes-node"), gatePass.order);
    const gateEv = gatePass.events.find((e) => e.type === "graph/gate");
    check("gate emitted graph/gate passed", gateEv && gateEv.passed === true, gateEv && gateEv.passed);

    await engine.saveWorkflow({
      id: "gate-block", name: "Gate block", entry: "g",
      nodes: [
        { id: "g", kind: "gate", label: "G", condition: { source: "router", name: "containsYes" }, pass: "yes-node" },
        { id: "yes-node", kind: "echo", label: "Yes" }
      ],
      edges: [{ src: "START", dst: "g" }, { src: "yes-node", dst: "END" }]
    });
    const gateBlock = await pollRun(engine.startRun("gate-block", "no").runId);
    const gateBlockEv = gateBlock.events.find((e) => e.type === "graph/gate");
    check("gate blocks with status blocked", gateBlock.status === "blocked" && !gateBlock.order.includes("yes-node"), gateBlock.status + " / " + gateBlock.order);
    check("gate emitted graph/gate not passed", gateBlockEv && gateBlockEv.passed === false, gateBlockEv && gateBlockEv.passed);
    check("run has blockedAt set", gateBlock.blockedAt === "g", gateBlock.blockedAt);

    await engine.saveWorkflow({
      id: "switch-r", name: "Switch", entry: "s",
      nodes: [
        { id: "s", kind: "switch", label: "S", cases: [{ when: { source: "router", name: "containsYes" }, to: "a-node" }], default: "b-node" },
        { id: "a-node", kind: "echo", label: "A" },
        { id: "b-node", kind: "echo", label: "B" }
      ],
      edges: [{ src: "START", dst: "s" }, { src: "a-node", dst: "END" }, { src: "b-node", dst: "END" }]
    });
    const sw1 = await pollRun(engine.startRun("switch-r", "yes").runId);
    const sw2 = await pollRun(engine.startRun("switch-r", "zzz").runId);
    check("switch routed to case on match", sw1.order.includes("a-node") && !sw1.order.includes("b-node"), sw1.order);
    check("switch routed to default on miss", sw2.order.includes("b-node") && !sw2.order.includes("a-node"), sw2.order);

    await engine.saveWorkflow({
      id: "sub-r", name: "Subgraph", entry: "sg",
      nodes: [
        { id: "sg", kind: "subgraph", label: "SG", graph: {
          entry: "inner-a",
          nodes: [{ id: "inner-a", kind: "fn", label: "Inner", handler: "uppercase" }],
          edges: [{ src: "START", dst: "inner-a" }, { src: "inner-a", dst: "END" }]
        } }
      ],
      edges: [{ src: "START", dst: "sg" }, { src: "sg", dst: "END" }]
    });
    const sub = await pollRun(engine.startRun("sub-r", "hello").runId);
    check("subgraph ran nested fn and passed output", sub.status === "completed" && sub.finalOutput === "HELLO", sub.status + " / " + sub.finalOutput);
    check("subgraph emitted nested node events", sub.events.some((e) => e.type === "graph/node-start" && e.node === "inner-a"));

    await engine.deleteWorkflow("gate-pass");
    await engine.deleteWorkflow("gate-block");
    await engine.deleteWorkflow("switch-r");
    await engine.deleteWorkflow("sub-r");
  }

  // --- mutation: fn code produces ops, graph grows mid-run ---
  {
    const ctx = stubCtx();
    ctx.codeRuntime = {
      run: async () => ({ value: { ops: [
        { op: "addNode", node: { id: "added", kind: "echo", label: "Added" } },
        { op: "addEdge", edge: { src: "m", dst: "added" } },
        { op: "addEdge", edge: { src: "added", dst: "END" } }
      ] } })
    };
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;
    await engine.saveWorkflow({
      id: "mut-r", name: "Mutate", entry: "m",
      nodes: [{ id: "m", kind: "fn", label: "M", code: "return { ops: graphOps() }" }],
      edges: [{ src: "START", dst: "m" }]
    });
    const runId = engine.startRun("mut-r", "hi").runId;
    let run = null;
    for (let i = 0; i < 200 && run === null; i++) {
      const cur = engine.getRun(runId);
      if (cur && cur.status !== "running") { run = cur; break; }
      await new Promise((r) => setTimeout(r, 15));
    }
    check("mutation added node was executed", run && run.order.includes("added"), run && run.order);
    check("mutation graph includes added node", run && run.graph && run.graph.nodes.some((n) => n.id === "added"), run && run.graph && run.graph.nodes.map((n) => n.id));
    const mutEv = run && run.events.find((e) => e.type === "graph/mutate");
    check("mutation emitted graph/mutate ok", mutEv && mutEv.ok === true, mutEv && JSON.stringify(mutEv.errors));
    await engine.deleteWorkflow("mut-r");
  }

  // --- stage B: llm node emits structured ops (fenced JSON) and mutates graph ---
  {
    const ctx = stubCtx();
    const prompts = [];
    ctx.llm = {
      stream: async function* (options) {
        prompts.push(JSON.stringify(options));
        const json = '```json\n{"ops":[' +
          '{"op":"addNode","node":{"id":"llm-added","kind":"echo","label":"LLMAdded"}},' +
          '{"op":"addEdge","edge":{"src":"l","dst":"llm-added"}},' +
          '{"op":"addEdge","edge":{"src":"llm-added","dst":"END"}}' +
          ']}\n```';
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: json };
        yield { type: "block-end", index: 0, block: { type: "text", text: json } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    };
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;
    await engine.saveWorkflow({
      id: "ops-llm", name: "Ops llm", entry: "l",
      nodes: [{ id: "l", kind: "llm", label: "L", emitOps: true }],
      edges: [{ src: "START", dst: "l" }]
    });
    const execAgent = { options: { provider: "deepseek", model: "deepseek-chat" } };
    const runId = engine.startRun("ops-llm", "make a node", undefined, { agent: execAgent }).runId;
    let run = null;
    for (let i = 0; i < 200 && run === null; i++) {
      const cur = engine.getRun(runId);
      if (cur && cur.status !== "running") { run = cur; break; }
      await new Promise((r) => setTimeout(r, 15));
    }
    check("llm emitOps injects OPS_PROMPT", prompts.length > 0 && prompts[0].includes("graph-mutation ops"), prompts);
    check("llm emitOps mutated graph (added node executed)", run && run.order.includes("llm-added"), run && run.order);
    const mutEv = run && run.events.find((e) => e.type === "graph/mutate");
    check("llm emitOps emitted graph/mutate ok", mutEv && mutEv.ok === true, mutEv && JSON.stringify(mutEv.errors));
    await engine.deleteWorkflow("ops-llm");
  }

  // --- stage B: agent node emits structured ops (bare array) and mutates graph ---
  {
    const ctx = stubCtx();
    const prompts = [];
    ctx.subagents = {
      list: () => ["in-process"],
      start: async (provider, request) => {
        prompts.push(request.prompt);
        const ops = [
          { op: "addNode", node: { id: "ag-added", kind: "echo", label: "AGAdded" } },
          { op: "addEdge", edge: { src: "a", dst: "ag-added" } },
          { op: "addEdge", edge: { src: "ag-added", dst: "END" } }
        ];
        return { result: { output: JSON.stringify(ops) }, dispose: () => {} };
      }
    };
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;
    await engine.saveWorkflow({
      id: "ops-agent", name: "Ops agent", entry: "a",
      nodes: [{ id: "a", kind: "agent", label: "A", emitOps: true }],
      edges: [{ src: "START", dst: "a" }]
    });
    const execAgent = { options: { provider: "deepseek", model: "deepseek-chat" } };
    const runId = engine.startRun("ops-agent", "delegate", undefined, { agent: execAgent, subagentProvider: "in-process" }).runId;
    let run = null;
    for (let i = 0; i < 200 && run === null; i++) {
      const cur = engine.getRun(runId);
      if (cur && cur.status !== "running") { run = cur; break; }
      await new Promise((r) => setTimeout(r, 15));
    }
    check("agent emitOps injects OPS_PROMPT", prompts.length > 0 && prompts[0].includes("graph-mutation ops"), prompts);
    check("agent emitOps mutated graph (added node executed)", run && run.order.includes("ag-added"), run && run.order);
    const mutEv = run && run.events.find((e) => e.type === "graph/mutate");
    check("agent emitOps emitted graph/mutate ok", mutEv && mutEv.ok === true, mutEv && JSON.stringify(mutEv.errors));
    await engine.deleteWorkflow("ops-agent");
  }

  // --- stage B: unparseable model output surfaces graph/mutate rejection ---
  {
    const ctx = stubCtx();
    ctx.llm = {
      stream: async function* () {
        const junk = "sorry, no json from me today";
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: junk };
        yield { type: "block-end", index: 0, block: { type: "text", text: junk } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    };
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;
    await engine.saveWorkflow({
      id: "ops-bad", name: "Ops bad", entry: "l",
      nodes: [{ id: "l", kind: "llm", label: "L", emitOps: true }],
      edges: [{ src: "START", dst: "l" }, { src: "l", dst: "END" }]
    });
    const execAgent = { options: { provider: "deepseek", model: "deepseek-chat" } };
    const runId = engine.startRun("ops-bad", "hi", undefined, { agent: execAgent }).runId;
    let run = null;
    for (let i = 0; i < 200 && run === null; i++) {
      const cur = engine.getRun(runId);
      if (cur && cur.status !== "running") { run = cur; break; }
      await new Promise((r) => setTimeout(r, 15));
    }
    const mutEv = run && run.events.find((e) => e.type === "graph/mutate");
    check("unparseable ops rejected via graph/mutate", mutEv && mutEv.ok === false && Array.isArray(mutEv.errors) && mutEv.errors.length > 0, mutEv && JSON.stringify(mutEv.errors));
    check("run completes normally despite ops rejection", run && run.status === "completed", run && run.status);
    await engine.deleteWorkflow("ops-bad");
  }

  // --- inline predicates: gate / switch `source:"code"` via the code runtime ---
  {
    const ctx = stubCtx();
    ctx.codeRuntime = codeRuntimeStub();
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;

    async function pollRun(runId) {
      for (let i = 0; i < 200; i++) {
        const cur = engine.getRun(runId);
        if (cur && cur.status !== "running") return cur;
        await new Promise((r) => setTimeout(r, 15));
      }
      return engine.getRun(runId);
    }

    await engine.saveWorkflow({
      id: "gate-code-pass", name: "Gate code pass", entry: "g",
      nodes: [
        { id: "g", kind: "gate", label: "G", condition: { source: "code", code: "return (await graph.input()) === 'yes'" }, pass: "yes-node" },
        { id: "yes-node", kind: "echo", label: "Yes" }
      ],
      edges: [{ src: "START", dst: "g" }, { src: "yes-node", dst: "END" }]
    });
    const codePass = await pollRun(engine.startRun("gate-code-pass", "yes").runId);
    check("inline-code gate passes on true", codePass.status === "completed" && codePass.order.includes("yes-node"), codePass.status + " / " + codePass.order);

    await engine.saveWorkflow({
      id: "gate-code-block", name: "Gate code block", entry: "g",
      nodes: [
        { id: "g", kind: "gate", label: "G", condition: { source: "code", code: "return (await graph.input()) === 'yes'" }, pass: "yes-node" },
        { id: "yes-node", kind: "echo", label: "Yes" }
      ],
      edges: [{ src: "START", dst: "g" }, { src: "yes-node", dst: "END" }]
    });
    const codeBlock = await pollRun(engine.startRun("gate-code-block", "no").runId);
    check("inline-code gate blocks on false", codeBlock.status === "blocked" && codeBlock.blockedAt === "g" && !codeBlock.order.includes("yes-node"), codeBlock.status + " / " + codeBlock.order);

    await engine.saveWorkflow({
      id: "switch-code", name: "Switch code", entry: "s",
      nodes: [
        { id: "s", kind: "switch", label: "S", cases: [{ when: { source: "code", code: "return (await graph.input()) === 'a'" }, to: "a-node" }], default: "b-node" },
        { id: "a-node", kind: "echo", label: "A" },
        { id: "b-node", kind: "echo", label: "B" }
      ],
      edges: [{ src: "START", dst: "s" }, { src: "a-node", dst: "END" }, { src: "b-node", dst: "END" }]
    });
    const swCodeA = await pollRun(engine.startRun("switch-code", "a").runId);
    const swCodeB = await pollRun(engine.startRun("switch-code", "zzz").runId);
    check("inline-code switch routes to case", swCodeA.order.includes("a-node") && !swCodeA.order.includes("b-node"), swCodeA.order);
    check("inline-code switch routes to default", swCodeB.order.includes("b-node") && !swCodeB.order.includes("a-node"), swCodeB.order);

    await engine.deleteWorkflow("gate-code-pass");
    await engine.deleteWorkflow("gate-code-block");
    await engine.deleteWorkflow("switch-code");
  }

  // --- loop / retry / timeout primitives (nested graphs) ---
  {
    const ctx = stubCtx();
    const rt = codeRuntimeStub();
    ctx.codeRuntime = rt;
    const ws = fakeWebServer(ctx);
    ctx.webServer = ws;
    apply(ctx, { nodeDelayMs: 5, llmDelayMs: 5, keepRuns: 10, nodeExecutor: "real" });
    await new Promise((r) => setTimeout(r, 50));
    const engine = ctx.provided.value;

    async function pollRun(runId) {
      for (let i = 0; i < 300; i++) {
        const cur = engine.getRun(runId);
        if (cur && cur.status !== "running") return cur;
        await new Promise((r) => setTimeout(r, 15));
      }
      return engine.getRun(runId);
    }

    // loop: iterate a nested echo graph while a code predicate holds.
    await engine.saveWorkflow({
      id: "loop-r", name: "Loop", entry: "lp",
      nodes: [
        { id: "lp", kind: "loop", label: "LP", maxIterations: 3, while: { source: "code", code: "return true" }, graph: {
          entry: "inner", nodes: [{ id: "inner", kind: "echo", label: "Inner" }],
          edges: [{ src: "START", dst: "inner" }, { src: "inner", dst: "END" }]
        } }
      ],
      edges: [{ src: "START", dst: "lp" }, { src: "lp", dst: "END" }]
    });
    const loopRun = await pollRun(engine.startRun("loop-r", "x").runId);
    const loopEv = loopRun.events.find((e) => e.type === "graph/loop");
    const innerRuns = loopRun.events.filter((e) => e.type === "graph/node-start" && e.node === "inner").length;
    check("loop ran maxIterations times", loopRun.status === "completed" && loopEv && loopEv.iterations === 3, JSON.stringify(loopEv));
    check("loop nested node executed per iteration", innerRuns === 3, "innerRuns=" + innerRuns);

    // retry: nested fn errors once then succeeds.
    let attemptNo = 0;
    rt.handler = async () => { attemptNo += 1; return attemptNo === 1 ? { error: "boom" } : { value: "ok" }; };
    await engine.saveWorkflow({
      id: "retry-r", name: "Retry", entry: "rt",
      nodes: [
        { id: "rt", kind: "retry", label: "RT", maxAttempts: 3, graph: {
          entry: "f", nodes: [{ id: "f", kind: "fn", label: "F", code: "return 'x'" }],
          edges: [{ src: "START", dst: "f" }, { src: "f", dst: "END" }]
        } }
      ],
      edges: [{ src: "START", dst: "rt" }, { src: "rt", dst: "END" }]
    });
    const retryRun = await pollRun(engine.startRun("retry-r", "in").runId);
    const retryEv = retryRun.events.find((e) => e.type === "graph/retry");
    check("retry recovered on second attempt", retryRun.status === "completed" && retryRun.finalOutput === "ok" && retryEv && retryEv.attempts === 2 && retryEv.exhausted === false, retryRun.finalOutput + " / " + JSON.stringify(retryEv));

    // timeout: nested fn takes longer than the budget; run reports a timeout.
    rt.handler = async () => { await new Promise((r) => setTimeout(r, 60)); return { value: "late" }; };
    await engine.saveWorkflow({
      id: "timeout-r", name: "Timeout", entry: "to",
      nodes: [
        { id: "to", kind: "timeout", label: "TO", ms: 10, graph: {
          entry: "f", nodes: [{ id: "f", kind: "fn", label: "F", code: "return 'x'" }],
          edges: [{ src: "START", dst: "f" }, { src: "f", dst: "END" }]
        } }
      ],
      edges: [{ src: "START", dst: "to" }, { src: "to", dst: "END" }]
    });
    const timeoutRun = await pollRun(engine.startRun("timeout-r", "in").runId);
    const timeoutEv = timeoutRun.events.find((e) => e.type === "graph/timeout");
    check("timeout tripped under budget", timeoutRun.status === "completed" && /^ERROR: timeout/.test(timeoutRun.finalOutput || "") && timeoutEv && timeoutEv.timedOut === true, timeoutRun.finalOutput + " / " + JSON.stringify(timeoutEv));

    await engine.deleteWorkflow("loop-r");
    await engine.deleteWorkflow("retry-r");
    await engine.deleteWorkflow("timeout-r");
  }

  console.log(failures.length === 0 ? "\nALL TESTS PASSED" : `\n${failures.length} TEST(S) FAILED`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(2); });

