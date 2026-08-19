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

  console.log(failures.length === 0 ? "\nALL TESTS PASSED" : `\n${failures.length} TEST(S) FAILED`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(2); });

