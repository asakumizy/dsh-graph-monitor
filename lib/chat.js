// @module graph-monitor/chat (conversation integration)
//
// Lets the user start workflows right from the conversation window:
//   * a model tool `graph_monitor_run` — natural-language requests like
//     "创建 graph monitor" / "跑一下售后工作流" make the agent start a run,
//   * a slash command `/workflow <id> <input>` — direct invocation from the
//     chat input,
//   * a system-prompt section teaching the agent which workflow to pick.
// Every run is bound to the calling session, so the client conversationEvents
// fold (graph/run, graph/run-end) renders a live animated node/edge card
// inline in the chat while the run executes.

import { defineTool } from "@deepseek-ai/dsh-tools";
import { randomUUID } from "node:crypto";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll a run until it settles (or the timeout elapses) and return the record. */
async function waitForRun(engine, runId, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let run = engine.getRun(runId);
  while (run !== void 0 && run.status === "running" && Date.now() < deadline) {
    await sleep(150);
    run = engine.getRun(runId);
  }
  return run;
}

/** Start a workflow run bound to a session (so its card renders in that chat). */
function startBoundRun(engine, workflowId, input, sessionId, execContext) {
  return engine.startRun(workflowId, typeof input === "string" ? input : "", typeof sessionId === "string" ? sessionId : void 0, execContext);
}

/** Model-facing output schema for one workflow run. */
function runToolOutputSchema() {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      ok: { type: "boolean", required: true },
      runId: { type: "string" },
      workflowId: { type: "string" },
      workflowName: { type: "string" },
      status: { type: "string" },
      order: { type: "array", items: { type: "string" } },
      finalOutput: { type: "string" },
      error: { type: "string" }
    }
  };
}

/** Render one run as a compact text block for the tool result card. */
function renderRunResult(_args, value) {
  const text = value === null || value === void 0 ? "(no result)" : [
    "Graph Monitor run: " + (value.workflowName ?? value.workflowId ?? "?"),
    value.runId === void 0 ? "" : "runId: " + value.runId,
    value.status === void 0 ? "" : "status: " + value.status,
    Array.isArray(value.order) && value.order.length > 0 ? "path: " + value.order.join(" → ") : "",
    typeof value.finalOutput === "string" && value.finalOutput !== "" ? "output: " + value.finalOutput : "",
    typeof value.error === "string" && value.error !== "" ? "error: " + value.error : ""
  ].filter((line) => line !== "").join("\n");
  return [{ type: "text", text }];
}

/**
 * Register the agent tool, the /workflow slash command, and prompt guidance.
 * Runs with the calling session id so the chat card visualizes live.
 */
function registerConversationIntegration(ctx, engine) {
  ctx.tools.register(defineTool({
    name: "graph_monitor_run",
    description: "Run one Graph Monitor workflow in the current conversation and wait for it to finish; its nodes/edges appear and light up live in the chat. Use it whenever the user asks to create/run/show a graph workflow or 客服/电商/天气工作流. Workflows: ecommerce (电商客服 — 售前商品咨询/推荐/下单引导 + 售后 退货退款/质保保修/维修/物流), csr-router (客服总入口 — intent routing: 商品信息→售前, 退货/退款/质保/保修/维修→售后, 要求人工→转人工), csr-presales (售前商品咨询), csr-aftersales (售后 退货/质保/维修), weather (天气查询 — 通过高德天气 API 查询实时天气与未来 4 天预报，输入如：北京天气), research-triage, text-pipeline, customer-agent.",
    parameters: {
      workflow_id: {
        type: "string",
        required: true,
        description: "Workflow id to run: ecommerce | csr-router | csr-presales | csr-aftersales | weather | research-triage | text-pipeline | customer-agent."
      },
      input: {
        type: "string",
        description: "The run input — usually the customer's message or the city to query (e.g. 这款手机什么配置？ / 怎么退货？ / 请转人工客服 / 北京天气)."
      }
    },
    output: {
      schema: runToolOutputSchema(),
      render: renderRunResult
    },
    async execute(args, exec) {
      const agent = exec && exec.agent;
      const sessionId = agent && agent.session ? agent.session.id : void 0;
      const started = startBoundRun(engine, args.workflow_id, args.input, sessionId, agent ? { agent } : void 0);
      if (!started.ok) return { ok: false, error: String(started.error ?? "workflow-not-found") };
      const run = await waitForRun(engine, started.runId, 30000);
      if (run === void 0) return { ok: false, error: "run record unavailable" };
      return {
        ok: run.status === "completed",
        runId: run.runId,
        workflowId: run.workflowId,
        workflowName: run.workflowName,
        status: run.status,
        order: run.order,
        ...run.finalOutput === void 0 ? {} : { finalOutput: run.finalOutput },
        ...run.status === "failed" && run.finalOutput !== void 0 ? { error: run.finalOutput } : {}
      };
    },
    presentCall: (args) => ({
      card: "generic",
      title: "Run graph workflow",
      kind: "other",
      ...args.input === void 0 ? {} : { rawInput: args.input }
    })
  }));

  ctx.commands.register({
    name: "workflow",
    description: "在对话中运行 Graph Monitor 工作流（客服总入口 / 售前 / 售后…）并实时可视化 node/edge",
    input: { hint: "[<workflow-id> <输入…>]（不带参数则列出可用工作流）" },
    handler: async (invocation) => {
      const raw = typeof invocation?.rawInput === "string" ? invocation.rawInput.trim() : "";
      if (raw === "") {
        const list = engine.listWorkflows();
        const sessionId = invocation?.agent?.session?.id;
        const session = typeof sessionId === "string" ? ctx.sessions.get(sessionId) : void 0;
        if (session?.append) {
          try {
            session.append("graph/workflow-list", {
              listId: `list-${randomUUID()}`,
              workflows: list.map((w) => ({
                id: w.id,
                name: w.name,
                description: typeof w.description === "string" ? w.description : "",
                builtin: w.builtin === true,
                nodes: Array.isArray(w.nodes) ? w.nodes.length : 0,
                edges: Array.isArray(w.edges) ? w.edges.length : 0
              }))
            });
          } catch (error) {
            ctx.logger?.warn?.(`graph-monitor: workflow-list session append failed: ${String(error)}`);
          }
        }
        return {
          kind: "success",
          text: "可用工作流：\n" + list.map((w) => w.id + " — " + w.name).join("\n") + "\n\n用法：/workflow <workflow-id> <输入…>（例如 /workflow csr-aftersales 怎么退货？）"
        };
      }
      const match = /^(\S+)\s*([\s\S]*)$/.exec(raw);
      const id = match === null ? raw : match[1];
      const input = match === null ? "" : match[2].trim();
      const callAgent = invocation && invocation.agent;
      const started = startBoundRun(engine, id, input, callAgent && callAgent.session ? callAgent.session.id : void 0, callAgent ? { agent: callAgent } : void 0);
      if (!started.ok) {
        return {
          kind: "error",
          text: "工作流 \"" + id + "\" 不存在。可用：" + engine.listWorkflows().map((w) => w.id).join(", ")
        };
      }
      const run = await waitForRun(engine, started.runId, 20000);
      const lines = [
        "已运行工作流 " + (run === void 0 ? id : run.workflowName),
        "runId: " + started.runId,
        run === void 0 ? "状态：运行中…" : "状态：" + run.status + (run.status !== "running" ? "（节点顺序 " + run.order.join(" → ") + "）" : ""),
        run !== void 0 && run.finalOutput !== void 0 ? "输出：" + run.finalOutput : "",
        "对话中已生成实时可视化卡片，节点与连线随执行点亮。"
      ];
      return { kind: "success", text: lines.filter((l) => l !== "").join("\n") };
    }
  });

  ctx.systemPrompt.section({
    name: "graph-monitor",
    order: 300,
    text: "Graph Monitor 工作流：当用户要求「创建/运行/演示 graph（monitor）工作流」或「客服/电商/天气工作流」时，调用 graph_monitor_run 工具。工作流选择：电商（售前+售后一体，含下单引导与物流处理）→ ecommerce；消息含退货/退款/质保/保修/维修/售后/物流/快递等词 → 优先 ecommerce 或 csr-aftersales；含参数/配置/价格/多少钱/推荐/商品信息等词 → ecommerce 或 csr-presales；用户要求转人工客服 → 工作流会自动转接人工；查询天气/天气预报/气温/温度 → weather（高德天气 API，输入城市名，如：北京天气）；无法判断或用户未指定 → csr-router（总入口，自动路由售前/售后/转人工）。运行结果会在当前对话中以卡片形式实时可视化（node 逐个点亮、edge 高亮）。"
  });
}

export { registerConversationIntegration };
