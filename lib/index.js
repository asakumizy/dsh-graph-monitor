// @module graph-monitor (host half)
//
// A self-contained GRAPH workflow engine + live monitor for DeepSeek Harness,
// modeled on LangGraph-style StateGraph:
//
//   * workflows are typed graphs with an entry node, directed edges, and
//     optionally conditional router predicates,
//   * state is a structured object { messages, data, output } passed between
//     nodes; nodes can read/write named fields,
//   * parallel branches via `parallel` nodes that fan out and `merge` nodes
//     that join completed branches,
//   * a run walks the graph, emitting a live event log
//     (graph/start, graph/node-start, graph/node-end, graph/route, graph/merge,
//     graph/end) that the browser half polls and replays as animation,
//   * every node records what it executed (input / output / duration / status)
//     so clicking a node in the client shows the detail,
//   * workflows are persisted as JSON files under ~/.dsh/graph-monitor/workflows
//     so users can customize their own GRAPH workflows,
//   * runs can optionally append `graph/run` / `graph/end` session events,
//     which the client conversationEvents fold turns into an embedded
//     graph-monitor card in the chat (the trajectory-style surface).
//
// The HTTP API lives under the loopback web server at /graph-monitor/* — the
// same origin as the web app and the Electron desktop shell, so the browser
// half talks to it with plain fetch().

import { readdir, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { BlockAssembler, createUserMessage } from "@deepseek-ai/dsh-llm";
import { registerConversationIntegration } from "./chat.js";

// dsh-home-paths resolves inside the DSH Desktop runtime; fall back to a plain
// ~/.dsh path when the module is not available (e.g. standalone unit tests).
let dshHomePath;
try {
  ({ dshHomePath } = await import("@deepseek-ai/dsh-home-paths"));
} catch {
  dshHomePath = (...parts) => join(homedir(), ".dsh", ...parts);
}

const name = "graph-monitor";
const inject = ["sessions", "webServer", "commands", "tools", "systemPrompt"];

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const START = "START";
const END = "END";

// Sentinel returned by Promise.race when a timeout node's budget elapses before
// its nested graph resolves. A fresh symbol (never equals a real final state).
const TIMED_OUT = Symbol("graph-monitor-timeout");

const NODE_KINDS = {
  llm: "llm",
  agent: "agent",
  tool: "tool",
  fn: "fn",
  echo: "echo",
  sleep: "sleep",
  parallel: "parallel",
  merge: "merge",
  gate: "gate",
  switch: "switch",
  subgraph: "subgraph",
  loop: "loop",
  retry: "retry",
  timeout: "timeout"
};

const KIND_DESCRIPTIONS = {
  llm: "simulated LLM reasoning step",
  agent: "simulated agent loop (reasons, plans, acts)",
  tool: "simulated tool call",
  fn: "runs a named handler function from the catalog",
  echo: "passes its input through unchanged",
  sleep: "pauses the run (used to pace the animation)",
  parallel: "fan out to multiple downstream branches in parallel",
  merge: "join parallel branches before continuing",
  gate: "condition gate — passes or blocks based on a predicate",
  switch: "multi-way branch — routes to exactly one case",
  subgraph: "composable sub-workflow (defines a new primitive from existing ones)",
  loop: "iterate a sub-workflow while a predicate holds",
  retry: "re-run a sub-workflow on error up to maxAttempts",
  timeout: "run a sub-workflow under a time budget (ms)"
};

// ---------------------------------------------------------------------------
// Model-structured orchestration (stage B): the single source of truth for the
// ops the model may emit. The prompt below tells an llm/agent node what to
// produce; `extractOpsFromText` turns its raw text back into an `ops` batch,
// and `applyMutations` (in the engine) enforces the same invariants when the
// batch actually arrives. No native `tool_choice`/`response_format` exists in
// the dsh-llm vocabulary, so the contract is spelled out in the prompt and the
// model's JSON is parsed defensively.
// ---------------------------------------------------------------------------

const OPS_CONTRACT = {
  addNode: { payload: "node", note: "add a node: { id, kind, label?, ...kind-specific fields }" },
  addEdge: { payload: "edge", note: "add an edge: { src, dst, label? }" },
  rewire: { payload: "edge", note: "repoint the edge out of src to dst: { src, dst }" },
  setEntry: { payload: "nodeId", note: "change the graph entry node" },
  skip: { payload: "nodeId", note: "stop scheduling that node (short-circuit it)" }
};

const OPS_PROMPT = [
  "You are orchestrating a workflow graph. Reply with a single JSON object and",
  "nothing else (no prose, no code fences, no surrounding text) of the form:",
  "",
  '{"ops": [ ... ]}',
  "",
  "Each element of `ops` is one of the following graph-mutation ops:",
  ...Object.entries(OPS_CONTRACT).map(([op, c]) => `- ${op} (${c.payload}): ${c.note}`),
  `Allowed node kinds: ${Object.keys(NODE_KINDS).join(", ")}.`,
  'If no change is needed, reply with {"ops": []}. The JSON must be valid.',
  ""
].join("\n");

function tryParseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function opsFromValue(value) {
  const ops = value !== null && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.ops)
    ? value.ops
    : Array.isArray(value) ? value : void 0;
  if (Array.isArray(ops)) return { ok: true, ops };
  return { ok: false, error: "model output must contain an `ops` array" };
}

// Tolerantly recover an `ops` batch from raw model text: a bare JSON value, a
// fenced ```json block, or the first balanced {…}/[…] block in prose.
function extractOpsFromText(text) {
  const raw = String(text ?? "").trim();
  if (raw === "") return { ok: false, error: "empty model output" };
  const direct = tryParseJson(raw);
  if (direct.ok) return opsFromValue(direct.value);
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1] !== void 0) {
    const inner = tryParseJson(fenced[1].trim());
    if (inner.ok) return opsFromValue(inner.value);
  }
  const block = raw.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (block?.[0] !== void 0) {
    const found = tryParseJson(block[0]);
    if (found.ok) return opsFromValue(found.value);
  }
  return { ok: false, error: "model output is not valid JSON" };
}

const HANDLERS = {
  uppercase: { label: "Uppercase", run: (input) => String(input ?? "").toUpperCase() },
  lowercase: { label: "Lowercase", run: (input) => String(input ?? "").toLowerCase() },
  reverse: { label: "Reverse", run: (input) => [...String(input ?? "")].reverse().join("") },
  wordCount: { label: "Word count", run: (input) => `word count: ${String(input ?? "").trim() === "" ? 0 : String(input).trim().split(/\s+/).length}` },
  charCount: { label: "Char count", run: (input) => `char count: ${String(input ?? "").length}` },
  trim: { label: "Trim", run: (input) => String(input ?? "").trim() },
  slugify: { label: "Slugify", run: (input) => String(input ?? "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "empty" },
  titleCase: { label: "Title case", run: (input) => String(input ?? "").replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase()) },
  // ---- customer-service canned answers (used by the 售前/售后 workflows) ----
  productAnswer: { label: "售前话术（商品介绍）", run: () => "【售前】感谢您的咨询！为您介绍：本商品支持多种规格与颜色可选，核心参数、价格及当前优惠活动详见商品详情页；如需人工销售顾问，可直接回复「转人工」。" },
  returnAnswer: { label: "售后话术（退货退款）", run: () => "【售后·退货退款】根据售后政策：商品签收后 7 天内支持无理由退货，15 天内支持换货。请保留原包装与吊牌，回复「转人工」提交退货申请，人工客服将引导您完成退款。" },
  warrantyAnswer: { label: "售后话术（质保保修）", run: () => "【售后·质保保修】本商品享受官方质保（以保修卡为准）：质保期内非人为损坏免费维修。请准备好订单号与保修卡，回复「转人工」即可办理质保登记。" },
  repairAnswer: { label: "售后话术（维修）", run: () => "【售后·维修】已为您登记维修需求。请提供故障描述与订单号，回复「转人工」后维修网点将尽快联系您安排上门取件维修。" },
  orderAnswer: { label: "售前话术（下单引导）", run: () => "【售前·下单】感谢您的选购！请核对收货地址与联系方式，下单后 24 小时内发货（预售款除外）。支持在线支付与货到付款，可叠加店铺优惠券；如需人工协助下单，回复「转人工」。" },
  logisticsAnswer: { label: "售后话术（物流查询）", run: () => "【售后·物流】您的包裹正在运输中，可在「我的订单」中查看实时物流轨迹。若物流信息长时间未更新或运输异常，请提供订单号并回复「转人工」，人工客服将为您查询催件。" },
  handoff: { label: "转人工话术", run: () => "【转人工】已为您生成工单并转接人工客服，请稍候，人工客服将尽快为您服务。" },
  // ---- weather (高德天气 API：restapi.amap.com/v3/weather/weatherInfo) ----
  weatherCity: {
    label: "天气-解析城市",
    run: (input) => {
      const city = extractCity(input);
      return city === null
        ? "ERROR:未识别到城市，请说明要查询哪个城市，例如：北京天气 / 查一下上海的天气"
        : city;
    }
  },
  amapWeather: {
    label: "天气-高德API查询",
    run: async (input) => {
      const raw = String(input ?? "").trim();
      const city = extractCity(raw) ?? raw;
      if (city === "") return "ERROR:未识别到城市，请说明要查询哪个城市，例如：北京天气";
      const key = await amapApiKey();
      if (key === null) {
        return "ERROR_NO_KEY:未配置高德 Web服务 Key。请设置环境变量 AMAP_KEY，或将 Key 写入 " + amapKeyFile() + " 后重试。";
      }
      // 实时天气来自 extensions=base，预报来自 extensions=all —— 一次调用只返回其中一种，因此并发请求两次。
      let results;
      try {
        results = await Promise.all([
          amapWeatherRequest(key, city, "base"),
          amapWeatherRequest(key, city, "all")
        ]);
      } catch (error) {
        return "ERROR_API:调用高德天气接口失败：" + (error instanceof Error ? error.message : String(error));
      }
      const errors = results.filter((r) => r.error !== void 0).map((r) => r.error);
      if (errors.length === results.length) {
        return "ERROR_API:高德接口返回错误：" + errors[0];
      }
      const lines = [];
      const live = (results[0].json?.lives ?? [])[0];
      if (live !== void 0) {
        lines.push("【" + live.province + "·" + live.city + " 实时天气】" + live.weather + "，" + live.temperature + "℃，" + live.winddirection + "风 " + live.windpower + "级，湿度 " + live.humidity + "%，观测时间 " + live.reporttime);
      }
      const casts = (results[1].json?.forecasts ?? [])[0]?.casts ?? [];
      if (casts.length > 0) {
        lines.push("【未来预报】");
        for (const cast of casts) {
          lines.push("  " + cast.date + " " + (AMAP_WEEK[Number(cast.week)] ?? "周" + cast.week) + "：白天 " + cast.dayweather + " " + cast.daytemp + "℃ / 夜间 " + cast.nightweather + " " + cast.nighttemp + "℃（" + cast.daywind + "风 " + cast.daypower + "级）");
        }
      }
      if (lines.length === 0) return "ERROR_API:高德接口未返回天气数据" + (errors.length > 0 ? "（" + errors[0] + "）" : "");
      return lines.join("\n");
    }
  }
};

const ROUTERS = {
  always: { label: "Always", run: () => true },
  otherwise: { label: "Otherwise (default)", run: () => false, isDefault: true },
  nonEmpty: { label: "Output non-empty", run: (out) => out !== null && out !== void 0 && String(out).trim() !== "" },
  containsYes: { label: "Output contains yes/是/true", run: (out) => /yes|true|是|对|好的/i.test(String(out ?? "")) },
  containsNo: { label: "Output contains no/否/false", run: (out) => /no|false|否|不/i.test(String(out ?? "")) },
  isShort: { label: "Output ≤ 40 chars", run: (out) => String(out ?? "").length <= 40 },
  isLong: { label: "Output > 40 chars", run: (out) => String(out ?? "").length > 40 },
  mentionsCode: { label: "Output mentions code/代码", run: (out) => /code|代码|function|const|class/i.test(String(out ?? "")) },
  // ---- customer-service intent routers (keyword match on the node output,
  // which carries the customer message through llm/echo/fn nodes) ----
  human: { label: "要求人工客服（人工/转人工/专员）", run: (out) => /人工|转人工|转接|真人|专员|客服人员|找人工/i.test(String(out ?? "")) },
  presales: { label: "售前咨询（商品信息/参数/价格/购买）", run: (out) => /参数|配置|颜色|价格|多少钱|推荐|尺寸|规格|库存|材质|功能|介绍|信息|型号|版本|优惠|款式|详情|有没有|怎么样|想买|要买|想选购|买一个|帮我买|怎么买|购买|下单/i.test(String(out ?? "")) },
  aftersales: { label: "售后问题（退货/退款/质保/保修/维修/物流）", run: (out) => /退货|退款|质保|保修|维修|换货|退换|售后|坏了|损坏|故障|修理|三包|报废|召回|退货流程|物流|快递|发货|配送|签收|到货|不开机|黑屏|无法使用|失灵|异常/i.test(String(out ?? "")) },
  returnRequest: { label: "退货退款", run: (out) => /退货|退款|退换|不想要|拒收/i.test(String(out ?? "")) },
  warranty: { label: "质保/保修", run: (out) => /质保|保修|保质|三包|保修卡|质保期|保修期/i.test(String(out ?? "")) },
  repair: { label: "维修/故障", run: (out) => /维修|修理|坏了|损坏|故障|失灵|无法使用|不开机|黑屏|异常/i.test(String(out ?? "")) },
  order: { label: "下单/支付意图（下单/订单/支付/购物车）", run: (out) => /下单|订单|支付|付款|结算|加购|购物车|怎么买|如何购买|拍下|去下单|立即购买|提交订单/i.test(String(out ?? "")) },
  logistics: { label: "物流问题（物流/快递/发货/配送）", run: (out) => /物流|快递|发货|配送|运费|到货|派送|签收|查件|运输|催件/i.test(String(out ?? "")) },
  isError: { label: "Output is an error (ERROR prefix)", run: (out) => /^ERROR/i.test(String(out ?? "")) }
};

// ---------------------------------------------------------------------------
// Built-in workflows (seeded on first boot; users can add their own)
// ---------------------------------------------------------------------------

function researchWorkflow() {
  return {
    id: "research-triage",
    name: "Research triage",
    description: "Classify every request: trivial ones get a fast small-model answer, real tasks run the full agent loop with tools. Modeled on Waku's graph workflow.",
    builtin: true,
    entry: "triage",
    nodes: [
      { id: "triage", kind: NODE_KINDS.llm, label: "Triage", description: "Classify the request: trivial or full research?" },
      { id: "small", kind: NODE_KINDS.echo, label: "Small answer", description: "Fast path — answered by the small model alone." },
      { id: "plan", kind: NODE_KINDS.agent, label: "Plan & act", description: "The full agent loop: reason, plan, then act." },
      { id: "tools", kind: NODE_KINDS.tool, label: "Tools", description: "Executes the tools the plan needs." },
      { id: "summarize", kind: NODE_KINDS.llm, label: "Summarize", description: "Distills the findings into the final answer." }
    ],
    edges: [
      { src: START, dst: "triage", label: "start" },
      { src: "triage", dst: "small", conditional: true, router: "containsYes", label: "simple" },
      { src: "triage", dst: "plan", conditional: true, router: "otherwise", label: "complex" },
      { src: "small", dst: END, label: "done" },
      { src: "plan", dst: "tools", label: "act" },
      { src: "tools", dst: "summarize", label: "collect" },
      { src: "summarize", dst: END, label: "reply" }
    ]
  };
}

function pipelineWorkflow() {
  return {
    id: "text-pipeline",
    name: "Text pipeline",
    description: "A deterministic data pipeline: normalize → transform → measure → decide. Shows every node kind.",
    builtin: true,
    entry: "normalize",
    nodes: [
      { id: "normalize", kind: NODE_KINDS.fn, label: "Normalize", handler: "trim", description: "Trim surrounding whitespace (fn handler)." },
      { id: "transform", kind: NODE_KINDS.fn, label: "Transform", handler: "titleCase", description: "Convert to title case (fn handler)." },
      { id: "measure", kind: NODE_KINDS.fn, label: "Measure", handler: "wordCount", description: "Count words (fn handler)." },
      { id: "long", kind: NODE_KINDS.echo, label: "Long text", description: "Text was long — keep as-is." },
      { id: "short", kind: NODE_KINDS.fn, label: "Short text", handler: "uppercase", description: "Short text — shout it (fn handler)." }
    ],
    edges: [
      { src: START, dst: "normalize", label: "start" },
      { src: "normalize", dst: "transform", label: "clean" },
      { src: "transform", dst: "measure", label: "measure" },
      { src: "measure", dst: "long", conditional: true, router: "isLong", label: "long" },
      { src: "measure", dst: "short", conditional: true, router: "otherwise", label: "short" },
      { src: "long", dst: END, label: "done" },
      { src: "short", dst: END, label: "done" }
    ]
  };
}

function customerAgentWorkflow() {
  return {
    id: "customer-agent",
    name: "Customer agent",
    description: "Support bot: greet → understand → (known issue: answer directly | unknown: search tools) → close.",
    builtin: true,
    entry: "understand",
    nodes: [
      { id: "understand", kind: NODE_KINDS.llm, label: "Understand", description: "Parse the customer intent." },
      { id: "answer", kind: NODE_KINDS.llm, label: "Direct answer", description: "Known issue — answer from the playbook." },
      { id: "search", kind: NODE_KINDS.tool, label: "Search tools", description: "Look up the docs / issue tracker." },
      { id: "escalate", kind: NODE_KINDS.echo, label: "Escalate", description: "Hand the ticket to a human." }
    ],
    edges: [
      { src: START, dst: "understand", label: "start" },
      { src: "understand", dst: "answer", conditional: true, router: "containsYes", label: "known" },
      { src: "understand", dst: "search", conditional: true, router: "otherwise", label: "unknown" },
      { src: "answer", dst: END, label: "reply" },
      { src: "search", dst: "escalate", label: "no match" },
      { src: "escalate", dst: END, label: "handoff" }
    ]
  };
}

function parallelDemoWorkflow() {
  return {
    id: "parallel-demo",
    name: "Parallel demo",
    description: "Fan out to two analysis branches in parallel, then merge and summarize. Demonstrates structured state and parallel execution.",
    builtin: true,
    stateSchema: {
      messages: "string[]",
      data: { sentiment: "string", entities: "string[]", summary: "string" },
      output: "string"
    },
    entry: "prep",
    nodes: [
      { id: "prep", kind: NODE_KINDS.fn, label: "Prep", handler: "trim", writesTo: ["messages"], description: "Normalize input and seed messages." },
      { id: "fanout", kind: NODE_KINDS.parallel, label: "Fan out", description: "Run sentiment and entity extraction in parallel." },
      { id: "sentiment", kind: NODE_KINDS.llm, label: "Sentiment", writesTo: ["sentiment"], description: "Analyze sentiment." },
      { id: "entities", kind: NODE_KINDS.llm, label: "Entities", writesTo: ["entities"], description: "Extract entities." },
      { id: "join", kind: NODE_KINDS.merge, label: "Join", description: "Wait for both branches." },
      { id: "summarize", kind: NODE_KINDS.llm, label: "Summarize", reads: ["sentiment", "entities"], writesTo: ["summary"], description: "Combine results." }
    ],
    edges: [
      { src: START, dst: "prep", label: "start" },
      { src: "prep", dst: "fanout", label: "fan" },
      { src: "fanout", dst: "sentiment", label: "branch-a" },
      { src: "fanout", dst: "entities", label: "branch-b" },
      { src: "sentiment", dst: "join", label: "done" },
      { src: "entities", dst: "join", label: "done" },
      { src: "join", dst: "summarize", label: "merge" },
      { src: "summarize", dst: END, label: "reply" }
    ]
  };
}

function buildSeedWorkflows() {
  return [researchWorkflow(), pipelineWorkflow(), customerAgentWorkflow(), parallelDemoWorkflow()];
}

// ---------------------------------------------------------------------------
// Node executors — pluggable execution backends.
//
// `SimulatedNodeExecutor` reproduces the original simulated behavior (fixed
// delay + template output) and is the default. `RealNodeExecutor` binds each
// node kind to a real DSH capability when available, and otherwise falls back
// to the simulated executor, so a missing capability never breaks a run.
// ---------------------------------------------------------------------------

class SimulatedNodeExecutor {
  constructor(config = {}) {
    this.nodeDelayMs = config.nodeDelayMs ?? 750;
    this.llmDelayMs = config.llmDelayMs ?? 950;
  }

  async executeNode(node, input) {
    const kind = node.kind;
    if (kind === NODE_KINDS.parallel || kind === NODE_KINDS.merge) {
      await sleep(this.nodeDelayMs);
      return input;
    }
    const delay = kind === NODE_KINDS.llm || kind === NODE_KINDS.agent || kind === NODE_KINDS.tool ? this.llmDelayMs : this.nodeDelayMs;
    switch (kind) {
      case NODE_KINDS.llm: {
        await sleep(delay);
        const text = String(isStructured(input) ? input.output : input ?? "").trim();
        if (text === "") return { output: "[llm] (empty input)" };
        const hint = text.length > 60 ? `${text.slice(0, 60)}…` : text;
        return { output: `[llm] reasoned over "${hint}" — ${node.label ?? node.id} complete.` };
      }
      case NODE_KINDS.agent: {
        await sleep(delay);
        const text = String(isStructured(input) ? input.output : input ?? "").trim();
        return { output: `[agent] planned and executed ${1 + (text.length % 3)} steps for: ${text === "" ? "(empty input)" : truncate(text, 80)}` };
      }
      case NODE_KINDS.tool: {
        await sleep(delay);
        const text = String(isStructured(input) ? input.output : input ?? "").trim();
        return { output: `[tool] ${node.label ?? node.id} executed with ${text === "" ? "(empty input)" : truncate(text, 80)}` };
      }
      case NODE_KINDS.fn: {
        await sleep(delay);
        const handler = HANDLERS[node.handler];
        const raw = handler === void 0 ? (isStructured(input) ? input.output : input) : handler.run(isStructured(input) ? input.output : input);
        return { output: raw };
      }
      case NODE_KINDS.echo:
        await sleep(delay);
        return isStructured(input) ? { output: input.output } : { output: input };
      case NODE_KINDS.sleep:
        await sleep(this.nodeDelayMs * 2);
        return isStructured(input) ? { output: input.output } : { output: input };
      default:
        return isStructured(input) ? { output: input.output } : { output: input };
    }
  }
}

class RealNodeExecutor {
  constructor(deps) {
    this.simulated = deps.simulated;
    this.codeRuntime = deps.codeRuntime;
    this.tools = deps.tools;
    this.subagents = deps.subagents;
    this.llm = deps.llm;
    this.warn = deps.warn;
  }

  async executeNode(node, input, run) {
    const simulated = () => this.simulated.executeNode(node, input);
    const exec = run && run.execContext ? run.execContext : {};
    switch (node.kind) {
      case NODE_KINDS.fn:
        if (typeof node.code === "string" && node.code.trim() !== "" && this.codeRuntime?.run) {
          try {
            return await this.runFnCode(node, input, run);
          } catch (error) {
            this.warn?.(`graph-monitor: fn code failed, falling back to simulated: ${String(error)}`);
          }
        }
        return simulated();
      case NODE_KINDS.tool:
        if (typeof node.tool === "string" && node.tool.trim() !== "" && this.tools?.execute) {
          try {
            return await this.runTool(node, input, run);
          } catch (error) {
            this.warn?.(`graph-monitor: tool execution failed, falling back to simulated: ${String(error)}`);
          }
        }
        return simulated();
      case NODE_KINDS.agent:
        // Real agent delegation needs a parent Agent + a subagent provider,
        // which only arrive via a run execContext (the graph engine has none).
        if (exec.agent && this.subagents?.start) {
          try {
            return await this.runAgent(node, input, run, exec);
          } catch (error) {
            this.warn?.(`graph-monitor: agent delegation failed, falling back to simulated: ${String(error)}`);
          }
        }
        return simulated();
      case NODE_KINDS.llm:
        // Real LLM: use the run's agent model route + ctx.llm stream when
        // available; otherwise a caller-supplied llmCall; otherwise simulated.
        if (exec.agent && this.llm?.stream) {
          try {
            return await this.runLlm(node, input, exec);
          } catch (error) {
            this.warn?.(`graph-monitor: llm call failed, falling back to simulated: ${String(error)}`);
          }
        }
        if (typeof exec.llmCall === "function") {
          try {
            const text = await exec.llmCall(isStructured(input) ? input.output : input);
            return { output: text === void 0 ? "" : text };
          } catch (error) {
            this.warn?.(`graph-monitor: llm call failed, falling back to simulated: ${String(error)}`);
          }
        }
        return simulated();
      default:
        return simulated();
    }
  }

  async runFnCode(node, input, run) {
    const rawInput = isStructured(input) ? input.output : input;
    const state = run && run.state;
    const bindings = [{
      global: "graph",
      functions: {
        input: async () => rawInput,
        stateGet: async (key) => {
          if (!isStructured(state)) return void 0;
          if (key === "messages") return (state.messages || []).slice();
          if (key === "output") return state.output;
          return (state.data || {})[key];
        },
        stateSet: async (key, value) => {
          if (isStructured(state)) {
            if (key === "messages" && Array.isArray(value)) state.messages = value.slice();
            else if (key === "output") state.output = value;
            else state.data = Object.assign({}, state.data, { [key]: value });
          }
          return true;
        }
      }
    }];
    const result = await this.codeRuntime.run({ program: node.code, bindings });
    if (result && result.error !== void 0) {
      const message = result.error && result.error.message ? result.error.message : String(result.error);
      return { output: "ERROR: " + truncate(message, 400) };
    }
    const value = result && result.value !== undefined ? result.value : void 0;
    if (value !== void 0) {
      // A fn whose code returns `{ ops: [...] }` emits graph-mutation ops:
      // pass the input through unchanged and attach the ops for the engine.
      if (value !== null && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.ops)) {
        return { output: rawInput, ops: value.ops };
      }
      return { output: value };
    }
    const logs = result && Array.isArray(result.logs) ? result.logs.join("\n") : "";
    return { output: logs };
  }

  async runTool(node, input, run) {
    const text = isStructured(input) ? input.output : input;
    const args = node.arguments !== void 0 && node.arguments !== null && typeof node.arguments === "object" && !Array.isArray(node.arguments)
      ? node.arguments
      : { input: text };
    const exec = run && run.execContext ? run.execContext : {};
    const result = await this.tools.execute({
      callId: `graph-${run.runId}-${node.id}-${Date.now()}`,
      name: node.tool,
      arguments: args,
      signal: exec.signal instanceof AbortSignal ? exec.signal : new AbortController().signal,
      ...(exec.agent ? { agent: exec.agent } : {})
    });
    if (result === null || result === void 0) return { output: "" };
    if (result.isError === true) {
      const message = result.error && result.error.message ? result.error.message : "tool failed";
      return { output: "ERROR: " + truncate(message, 400) };
    }
    if (result.value !== void 0) return { output: result.value };
    return { output: result.content ?? "" };
  }

  async runAgent(node, input, run, exec) {
    const text = isStructured(input) ? input.output : input;
    const provider = typeof exec.subagentProvider === "string" && exec.subagentProvider !== ""
      ? exec.subagentProvider
      : (this.subagents.list ? this.subagents.list()[0] : void 0);
    if (typeof provider !== "string" || provider === "") return this.simulated.executeNode(node, input);
    const request = exec.subagentRequest !== void 0 && exec.subagentRequest !== null && typeof exec.subagentRequest === "object"
      ? { ...exec.subagentRequest }
      : {
          label: node.label ?? node.id,
          prompt: text,
          parent: exec.agent,
          signal: exec.signal instanceof AbortSignal ? exec.signal : new AbortController().signal
        };
    if (node.emitOps === true && typeof request.prompt === "string") {
      request.prompt = `${OPS_PROMPT}\n\nTask / input:\n${request.prompt}`;
    }
    const subrun = await this.subagents.start(provider, request);
    try {
      const result = await subrun.result;
      const output = result && result.structured !== undefined ? result.structured : (result && result.output);
      if (node.emitOps === true) {
        const textOut = typeof output === "string"
          ? output
          : (output === void 0 || output === null ? "" : (typeof output === "object" ? JSON.stringify(output) : String(output)));
        if (textOut !== "") {
          const parsed = extractOpsFromText(textOut);
          if (parsed.ok) return { output: textOut, ops: parsed.ops };
          this.warn?.(`graph-monitor: agent ops parse failed for node "${node.id}": ${parsed.error}`);
          return { output: textOut, opsError: parsed.error };
        }
      }
      return { output: output ?? `[agent] delegated "${truncate(text, 60)}" (no output)` };
    } finally {
      if (subrun && typeof subrun.dispose === "function") subrun.dispose();
    }
  }

  async runLlm(node, input, exec) {
    const options = exec.agent && exec.agent.options ? exec.agent.options : {};
    if (typeof options.provider !== "string" || options.provider === "" || typeof options.model !== "string" || options.model === "") {
      return this.simulated.executeNode(node, input);
    }
    const text = isStructured(input) ? input.output : input;
    const wantsOps = node.emitOps === true;
    const prompt = wantsOps ? `${OPS_PROMPT}\n\nTask / input:\n${String(text ?? "")}` : String(text ?? "");
    const messages = [createUserMessage({
      content: [{ type: "text", text: prompt }],
      source: { kind: "plugin", plugin: "graph-monitor" }
    })];
    const assembler = new BlockAssembler();
    const generate = {
      provider: options.provider,
      model: options.model,
      messages,
      ...(options.maxTokens !== void 0 ? { maxTokens: options.maxTokens } : {})
    };
    for await (const chunk of this.llm.stream(generate)) {
      assembler.push(chunk);
    }
    const output = assembler.blocks().filter((b) => b.type === "text").map((b) => b.text).join("");
    if (wantsOps && output !== "") {
      const parsed = extractOpsFromText(output);
      if (parsed.ok) return { output, ops: parsed.ops };
      this.warn?.(`graph-monitor: llm ops parse failed for node "${node.id}": ${parsed.error}`);
      return { output, opsError: parsed.error };
    }
    return { output: output === "" ? "[llm] (empty response)" : output };
  }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

class GraphMonitorEngine {
  constructor(ctx, config = {}) {
    this.ctx = ctx;
    this.nodeDelayMs = config.nodeDelayMs ?? 750;
    this.llmDelayMs = config.llmDelayMs ?? 950;
    this.keepRuns = config.keepRuns ?? 20;
    this.workflows = new Map();
    this.runs = new Map();
    this.runOrder = [];
    this.stateLog = [];
    this.cursor = 0;
    this.logBase = 0;
    this.seeded = false;
    this.executor = this.buildExecutor(config);
  }

  buildExecutor(config) {
    const simulated = new SimulatedNodeExecutor({ nodeDelayMs: this.nodeDelayMs, llmDelayMs: this.llmDelayMs });
    if (config.nodeExecutor !== "real") return simulated;
    const get = (name) => (typeof this.ctx.get === "function" ? this.ctx.get(name) : this.ctx[name]);
    const warn = (msg) => { if (this.ctx.logger && typeof this.ctx.logger.warn === "function") this.ctx.logger.warn(msg); };
    // Keep a handle on the code runtime so gate/switch inline predicates can run
    // user code without going through a node executor.
    this.codeRuntime = get("codeRuntime");
    return new RealNodeExecutor({
      simulated,
      codeRuntime: this.codeRuntime,
      tools: this.ctx.tools,
      subagents: get("subagents"),
      llm: get("llm"),
      warn
    });
  }

  async seed() {
    if (this.seeded) return;
    this.seeded = true;
    for (const workflow of buildSeedWorkflows()) this.workflows.set(workflow.id, workflow);
    await this.loadPersisted();
  }

  listWorkflows() {
    return [...this.workflows.values()].map((w) => this.publicWorkflow(w));
  }

  getWorkflow(id) {
    const workflow = this.workflows.get(id);
    return workflow === void 0 ? void 0 : this.publicWorkflow(workflow);
  }

  publicWorkflow(workflow) {
    return {
      id: workflow.id,
      name: workflow.name,
      description: workflow.description ?? "",
      builtin: workflow.builtin === true,
      stateSchema: workflow.stateSchema ?? null,
      entry: workflow.entry,
      nodes: workflow.nodes.map((n) => ({ ...n })),
      edges: workflow.edges.map((e) => ({ ...e }))
    };
  }

  validateWorkflow(input) {
    const errors = [];
    const id = typeof input?.id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(input.id) ? input.id : null;
    if (id === null) errors.push("id must be a string of letters/digits/hyphens (1-64 chars)");
    if (typeof input?.name !== "string" || input.name.trim() === "") errors.push("name is required");
    const nodes = Array.isArray(input?.nodes) ? input.nodes : [];
    const edges = Array.isArray(input?.edges) ? input.edges : [];
    const nodeIds = new Set();
    for (const node of nodes) {
      if (typeof node?.id !== "string" || node.id === "" || node.id === START || node.id === END) {
        errors.push(`node id must be a non-empty string and cannot be "${START}" or "${END}"`);
        continue;
      }
      if (nodeIds.has(node.id)) errors.push(`duplicate node id "${node.id}"`);
      nodeIds.add(node.id);
      if (typeof node?.kind !== "string" || !Object.hasOwn(NODE_KINDS, node.kind)) {
        errors.push(`node "${node.id}" has unknown kind ${JSON.stringify(node?.kind)}`);
      }
      if (node.kind === NODE_KINDS.fn) {
        const hasCode = typeof node.code === "string" && node.code.trim() !== "";
        if (!hasCode && (typeof node.handler !== "string" || !Object.hasOwn(HANDLERS, node.handler))) {
          errors.push(`fn node "${node.id}" needs a handler from the catalog or a "code" string (e.g. ${Object.keys(HANDLERS).slice(0, 3).join(", ")}, …)`);
        }
        if (node.code !== void 0 && typeof node.code !== "string") {
          errors.push(`fn node "${node.id}" "code" must be a string`);
        }
      }
      if (node.kind === NODE_KINDS.tool && node.tool !== void 0 && typeof node.tool !== "string") {
        errors.push(`tool node "${node.id}" "tool" must be a string when present`);
      }
      if ((node.kind === NODE_KINDS.llm || node.kind === NODE_KINDS.agent) && node.emitOps !== void 0 && typeof node.emitOps !== "boolean") {
        errors.push(`node "${node.id}" "emitOps" must be a boolean`);
      }
      if (node.kind === NODE_KINDS.merge) {
        const inEdges = edges.filter((e) => e.dst === node.id);
        if (inEdges.length < 2) errors.push(`merge node "${node.id}" needs at least 2 incoming edges`);
      }
      if (node.kind === NODE_KINDS.gate) {
        if (!isValidCondition(node.condition)) {
          errors.push(`gate node "${node.id}" needs condition.source:"router" (valid name) or "code" (non-empty code string)`);
        }
        if (node.pass !== void 0 && node.pass !== null && typeof node.pass !== "string") errors.push(`gate node "${node.id}" "pass" must be a node id`);
        if (node.fail !== void 0 && node.fail !== null && typeof node.fail !== "string") errors.push(`gate node "${node.id}" "fail" must be a node id`);
      }
      if (node.kind === NODE_KINDS.switch) {
        if (typeof node.default !== "string" || node.default === "") {
          errors.push(`switch node "${node.id}" needs a "default" target`);
        }
        if (!Array.isArray(node.cases)) {
          errors.push(`switch node "${node.id}" needs a "cases" array`);
        } else {
          for (const c of node.cases) {
            if (c === null || typeof c !== "object" || typeof c.to !== "string" || c.to === "" || !isValidCondition(c.when)) {
              errors.push(`switch node "${node.id}" has an invalid case (needs when.source:"router"/"code" + a "to" target)`);
            }
          }
        }
      }
      if (node.kind === NODE_KINDS.subgraph) {
        const g = node.graph;
        if (g === void 0 || g === null || typeof g.entry !== "string" || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
          errors.push(`subgraph node "${node.id}" needs a graph with entry/nodes/edges`);
        }
      }
      if (node.kind === NODE_KINDS.loop || node.kind === NODE_KINDS.retry || node.kind === NODE_KINDS.timeout) {
        const g = node.graph;
        if (g === void 0 || g === null || typeof g.entry !== "string" || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
          errors.push(`${node.kind} node "${node.id}" needs a graph with entry/nodes/edges`);
        }
      }
      if (node.kind === NODE_KINDS.loop) {
        if (!isValidCondition(node.while)) errors.push(`loop node "${node.id}" needs a "while" predicate (source:"router" or "code")`);
        if (node.maxIterations !== void 0 && (typeof node.maxIterations !== "number" || node.maxIterations <= 0)) {
          errors.push(`loop node "${node.id}" "maxIterations" must be a positive number`);
        }
      }
      if (node.kind === NODE_KINDS.retry && node.maxAttempts !== void 0 && (typeof node.maxAttempts !== "number" || node.maxAttempts <= 0)) {
        errors.push(`retry node "${node.id}" "maxAttempts" must be a positive number`);
      }
      if (node.kind === NODE_KINDS.timeout && node.ms !== void 0 && (typeof node.ms !== "number" || node.ms <= 0)) {
        errors.push(`timeout node "${node.id}" "ms" must be a positive number`);
      }
      if ((node.reads !== void 0 && !Array.isArray(node.reads)) || (node.writesTo !== void 0 && !Array.isArray(node.writesTo))) {
        errors.push(`node "${node.id}" reads/writesTo must be arrays of field names`);
      }
    }
    if (nodes.length === 0) errors.push("a workflow needs at least one node");
    const entry = typeof input?.entry === "string" && nodeIds.has(input.entry) ? input.entry : null;
    if (entry === null) errors.push("entry must name one of the nodes");
    for (const edge of edges) {
      if (!Object.hasOwn(edge ?? {}, "src") || !Object.hasOwn(edge ?? {}, "dst")) {
        errors.push("every edge needs src and dst");
        continue;
      }
      const src = edge.src === START ? START : edge.src;
      const dst = edge.dst === END ? END : edge.dst;
      if (src !== START && !nodeIds.has(src)) errors.push(`edge from unknown node "${edge.src}"`);
      if (dst !== END && !nodeIds.has(dst)) errors.push(`edge to unknown node "${edge.dst}"`);
      if (edge.conditional === true && typeof edge.router !== "string") {
        errors.push(`conditional edge ${edge.src}→${edge.dst} needs a router`);
      }
      if (typeof edge.router === "string" && !Object.hasOwn(ROUTERS, edge.router)) {
        errors.push(`edge ${edge.src}→${edge.dst} uses unknown router "${edge.router}"`);
      }
    }
    if (errors.length > 0) return { ok: false, errors };
    return {
      ok: true,
      workflow: {
        id,
        name: String(input.name).trim(),
        description: typeof input.description === "string" ? input.description : "",
        builtin: false,
        stateSchema: typeof input.stateSchema === "object" && input.stateSchema !== null ? input.stateSchema : void 0,
        entry,
        nodes: nodes.map((n) => ({
          id: n.id,
          kind: n.kind,
          label: typeof n.label === "string" && n.label !== "" ? n.label : n.id,
          description: typeof n.description === "string" ? n.description : "",
          reads: Array.isArray(n.reads) ? n.reads.slice() : void 0,
          writesTo: Array.isArray(n.writesTo) ? n.writesTo.slice() : void 0,
          ...n.kind === NODE_KINDS.fn ? { handler: n.handler } : {},
          ...n.kind === NODE_KINDS.fn && typeof n.code === "string" && n.code !== "" ? { code: n.code } : {},
          ...n.kind === NODE_KINDS.tool && typeof n.tool === "string" && n.tool !== "" ? { tool: n.tool } : {},
          ...n.kind === NODE_KINDS.tool && n.arguments !== void 0 && n.arguments !== null && typeof n.arguments === "object" && !Array.isArray(n.arguments) ? { arguments: n.arguments } : {},
          ...(n.kind === NODE_KINDS.llm || n.kind === NODE_KINDS.agent) && n.emitOps === true ? { emitOps: true } : {},
          ...n.kind === NODE_KINDS.gate ? { condition: n.condition, ...(n.pass !== void 0 && n.pass !== null ? { pass: n.pass } : {}), ...(n.fail !== void 0 && n.fail !== null ? { fail: n.fail } : {}) } : {},
          ...n.kind === NODE_KINDS.switch ? { cases: Array.isArray(n.cases) ? n.cases.map((c) => ({ ...c })) : [], default: n.default } : {},
          ...(n.kind === NODE_KINDS.subgraph || n.kind === NODE_KINDS.loop || n.kind === NODE_KINDS.retry || n.kind === NODE_KINDS.timeout) && n.graph !== void 0 ? { graph: sanitizeGraph(n.graph) } : {},
          ...n.kind === NODE_KINDS.loop ? { while: n.while, ...(typeof n.maxIterations === "number" ? { maxIterations: n.maxIterations } : {}) } : {},
          ...n.kind === NODE_KINDS.retry && typeof n.maxAttempts === "number" ? { maxAttempts: n.maxAttempts } : {},
          ...n.kind === NODE_KINDS.timeout && typeof n.ms === "number" ? { ms: n.ms } : {}
        })),
        edges: edges.map((e) => ({
          src: e.src,
          dst: e.dst,
          ...typeof e.label === "string" && e.label !== "" ? { label: e.label } : {},
          ...e.conditional === true ? { conditional: true, router: e.router } : {}
        }))
      }
    };
  }

  async saveWorkflow(input) {
    const result = this.validateWorkflow(input);
    if (!result.ok) return result;
    const workflow = result.workflow;
    this.workflows.set(workflow.id, workflow);
    await this.persistWorkflow(workflow);
    this.emitGlobal({ type: "workflow/changed", change: "saved", workflowId: workflow.id, workflowName: workflow.name });
    return { ok: true, workflow: this.publicWorkflow(workflow) };
  }

  async deleteWorkflow(id) {
    const workflow = this.workflows.get(id);
    if (workflow === void 0) return { ok: false, error: "not-found" };
    if (workflow.builtin === true) return { ok: false, error: "builtin workflows cannot be deleted" };
    this.workflows.delete(id);
    await this.removePersisted(id);
    this.emitGlobal({ type: "workflow/changed", change: "deleted", workflowId: id });
    return { ok: true };
  }

  workflowsDir() {
    return dshHomePath("graph-monitor", "workflows");
  }

  async loadPersisted() {
    const dir = this.workflowsDir();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true, encoding: "utf8" });
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const raw = await readFile(join(dir, entry.name), "utf8");
        const parsed = JSON.parse(raw);
        const result = this.validateWorkflow(parsed);
        if (!result.ok) {
          this.ctx.logger.warn(`graph-monitor: skipped ${entry.name}: ${result.errors.join("; ")}`);
          continue;
        }
        this.workflows.set(result.workflow.id, result.workflow);
      } catch (error) {
        this.ctx.logger.warn(`graph-monitor: failed to load ${entry.name}: ${String(error)}`);
      }
    }
  }

  async persistWorkflow(workflow) {
    const dir = this.workflowsDir();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${workflow.id}.json`), JSON.stringify(workflow, null, 2), "utf8");
  }

  async removePersisted(id) {
    try {
      await rm(join(this.workflowsDir(), `${id}.json`), { force: true });
    } catch (error) {
      this.ctx.logger.warn(`graph-monitor: failed to remove ${id}: ${String(error)}`);
    }
  }

  // ---- structured state ----------------------------------------------------

  makeInitialState(stateSchema, rawInput) {
    if (stateSchema !== void 0) {
      return {
        messages: typeof rawInput === "string" && rawInput !== "" ? [rawInput] : [],
        data: {},
        output: ""
      };
    }
    return typeof rawInput === "string" ? rawInput : "";
  }

  stateInputForNode(state, node) {
    if (!isStructured(state)) return state;
    if (Array.isArray(node.reads) && node.reads.length > 0) {
      const picked = {};
      for (const key of node.reads) {
        if (key === "messages") picked.messages = state.messages.slice();
        else picked[key] = state.data[key];
      }
      return picked;
    }
    return { messages: state.messages.slice(), data: { ...state.data }, output: state.output };
  }

  applyNodeOutput(state, node, output) {
    if (!isStructured(state)) {
      // Non-structured workflows pass scalar state. If a node still returns the
      // structured envelope, unwrap it for backwards compatibility.
      if (output !== null && typeof output === "object" && !Array.isArray(output) && "output" in output) {
        return output.output;
      }
      return output;
    }
    const next = {
      messages: state.messages.slice(),
      data: { ...state.data },
      output: ""
    };
    if (output !== null && typeof output === "object") {
      for (const key of Object.keys(output)) {
        if (key === "messages" && Array.isArray(output[key])) {
          next.messages = output[key].slice();
        } else if (key === "output") {
          next.output = output[key];
        } else {
          next.data[key] = output[key];
        }
      }
    } else {
      next.output = output === void 0 ? "" : output;
    }
    // Structured envelope: also write output to any declared fields so nodes
    // like llm/agent/tool with writesTo: ["sentiment"] persist their result.
    if (Array.isArray(node.writesTo) && node.writesTo.length > 0) {
      for (const key of node.writesTo) {
        if (key === "messages") {
          if (next.output !== "") next.messages.push(`[${node.label ?? node.id}] ${String(next.output)}`);
        } else if (next.data[key] === void 0) {
          next.data[key] = next.output;
        }
      }
    }
    return next;
  }

  // ---- run engine ----------------------------------------------------------

  startRun(workflowId, input, sessionId, execContext) {
    const workflow = this.workflows.get(workflowId);
    if (workflow === void 0) return { ok: false, error: "workflow-not-found" };
    const runId = `run-${randomUUID()}`;
    const run = {
      runId,
      workflowId,
      workflowName: workflow.name,
      input: typeof input === "string" ? input : "",
      sessionId: typeof sessionId === "string" ? sessionId : void 0,
      execContext: execContext !== void 0 && execContext !== null ? execContext : null,
      status: "running",
      startedAt: Date.now(),
      endedAt: void 0,
      state: void 0,
      graph: cloneGraph(workflow),
      stateSchema: workflow.stateSchema,
      blockedAt: void 0,
      nodes: new Map(),
      order: [],
      events: []
    };
    this.runs.set(runId, run);
    this.runOrder.push(runId);
    queueMicrotask(() => {
      this.walk(run).catch((error) => {
        this.ctx.logger.warn(`graph-monitor: run ${runId} crashed: ${String(error)}`);
        this.finishRun(run, "failed", error instanceof Error ? error.message : String(error));
      });
    });
    return { ok: true, runId };
  }

  async walk(run) {
    const session = run.sessionId === void 0 ? void 0 : this.ctx.sessions.get(run.sessionId);
    const initialState = this.makeInitialState(run.stateSchema, run.input);
    run.state = initialState;
    this.emit(run, { type: "graph/start", runId: run.runId, workflowId: run.workflowId, workflowName: run.workflowName, input: run.input, state: cloneForEvent(initialState) });
    if (session !== void 0) {
      try {
        session.append("graph/run", { runId: run.runId, workflowId: run.workflowId, workflowName: run.workflowName, input: truncate(run.input, 2000) });
      } catch (error) {
        this.ctx.logger.warn(`graph-monitor: session event append failed: ${String(error)}`);
      }
    }
    const finalState = await this.runGraphLoop(run.graph, initialState, run, "root", null);
    run.state = finalState;
    this.finishRun(run, run.blockedAt !== void 0 ? "blocked" : "completed", finalState);
  }

  // Runs one graph (the top-level run graph, or a nested subgraph) to
  // completion and returns its final state. The graph is read live each
  // scheduling step, so mutations applied mid-run take effect immediately.
  async runGraphLoop(graph, initialState, run, branchId, parentBranchId) {
    const ready = [];
    ready.push({ nodeId: graph.entry, state: initialState, branchId: branchId ?? "root", parentBranchId: parentBranchId ?? null });
    const pending = new Map(); // joinKey -> { nodeId, states, remaining, parentBranchId }
    let guard = 0;
    let finalState = initialState;

    while (ready.length > 0 && guard++ < 500) {
      const batch = ready.splice(0, ready.length);
      await Promise.all(
        batch.map((task) => {
          if (task.nodeId === END) {
            finalState = task.state;
            return Promise.resolve();
          }
          return this.executeNode(task, graph, run, {
            onComplete: async (t, output) => {
              finalState = output;
              await this.scheduleNext(t, output, graph, run, ready, pending);
            }
          });
        })
      );
    }
    return finalState;
  }

  async scheduleNext(task, output, graph, run, ready, pending) {
    const node = graph.nodes.find((n) => n.id === task.nodeId);
    const value = isStructured(output) ? output.output : output;

    // gate: evaluate a router/code predicate and pass through / block.
    if (node?.kind === NODE_KINDS.gate) {
      const passed = await this.evaluateGate(node, value, run);
      this.emit(run, { type: "graph/gate", runId: run.runId, node: task.nodeId, nodeLabel: node.label, passed, blocked: !passed, branchId: task.branchId, parentBranchId: task.parentBranchId });
      const target = passed ? node.pass : node.fail;
      if (target === void 0 || target === null || target === "") {
        this.emit(run, { type: "graph/route", runId: run.runId, router: task.nodeId, target: END, branchId: task.branchId, parentBranchId: task.parentBranchId, blocked: true });
        if (task.branchId === "root") {
          // 主路径被 gate 拦停：run 以 "blocked" 结束，不再向前推进。
          if (run.blockedAt === void 0) run.blockedAt = node.id;
          return;
        }
        // 并行子分支 / 子图内部：该分支终止汇入 END，不影响 run 整体状态。
        ready.push({ nodeId: END, state: output, branchId: task.branchId, parentBranchId: task.parentBranchId });
        return;
      }
      this.emit(run, { type: "graph/route", runId: run.runId, router: task.nodeId, target, branchId: task.branchId, parentBranchId: task.parentBranchId, conditional: true });
      this.enqueue(graph, run, ready, pending, target, output, task);
      return;
    }

    // switch: route to exactly one case (or the mandatory default).
    if (node?.kind === NODE_KINDS.switch) {
      const target = await this.evaluateSwitch(node, value, run);
      this.emit(run, { type: "graph/route", runId: run.runId, router: task.nodeId, target, branchId: task.branchId, parentBranchId: task.parentBranchId, conditional: true });
      this.enqueue(graph, run, ready, pending, target, output, task);
      return;
    }

    const outgoing = graph.edges.filter((e) => e.src === task.nodeId);
    if (outgoing.length === 0) {
      ready.push({ nodeId: END, state: output, branchId: task.branchId, parentBranchId: task.parentBranchId });
      return;
    }

    if (node?.kind === NODE_KINDS.parallel) {
      const targets = outgoing.map((e) => e.dst);
      for (const target of targets) {
        const branchId = `branch-${randomUUID().slice(0, 8)}`;
        this.emit(run, { type: "graph/route", runId: run.runId, router: task.nodeId, target, branchId, parentBranchId: task.branchId, parallel: true });
        ready.push({ nodeId: target, state: output, branchId, parentBranchId: task.branchId });
      }
      return;
    }

    const next = pickNext(graph, task.nodeId, value);
    if (next === END) {
      this.emit(run, { type: "graph/route", runId: run.runId, router: task.nodeId, target: END, branchId: task.branchId, parentBranchId: task.parentBranchId, conditional: hasConditionalOut(graph, task.nodeId) });
      ready.push({ nodeId: END, state: output, branchId: task.branchId, parentBranchId: task.parentBranchId });
      return;
    }
    this.emit(run, { type: "graph/route", runId: run.runId, router: task.nodeId, target: next, branchId: task.branchId, parentBranchId: task.parentBranchId, conditional: hasConditionalOut(graph, task.nodeId) });
    this.enqueue(graph, run, ready, pending, next, output, task);
  }

  // Dispatches a target node into ready (or into a merge join), shared by
  // normal edge routing and by gate/switch node routing.
  enqueue(graph, run, ready, pending, target, output, task) {
    const targetNode = graph.nodes.find((n) => n.id === target);
    if (targetNode?.kind === NODE_KINDS.merge) {
      const inEdges = graph.edges.filter((e) => e.dst === target);
      const joinKey = `${target}:${task.parentBranchId || task.branchId}`;
      let join = pending.get(joinKey);
      if (join === void 0) {
        join = { nodeId: target, states: [], remaining: inEdges.length, parentBranchId: task.parentBranchId || task.branchId };
        pending.set(joinKey, join);
      }
      join.states.push({ state: output, from: task.nodeId, branchId: task.branchId });
      join.remaining -= 1;
      if (join.remaining <= 0) {
        pending.delete(joinKey);
        const merged = this.mergeStates(join.states.map((s) => s.state));
        this.emit(run, { type: "graph/merge", runId: run.runId, node: target, branchId: join.parentBranchId, parentBranchId: task.parentBranchId || null, inputs: join.states.map((s) => ({ from: s.from, branchId: s.branchId, state: cloneForEvent(s.state) })) });
        ready.push({ nodeId: target, state: merged, branchId: join.parentBranchId, parentBranchId: task.parentBranchId || null });
      }
      return;
    }
    ready.push({ nodeId: target, state: output, branchId: task.branchId, parentBranchId: task.parentBranchId });
  }

  mergeStates(states) {
    if (states.length === 0) return "";
    const first = states[0];
    if (!isStructured(first)) return states.map(String).join("\n---\n");
    const merged = {
      messages: first.messages.slice(),
      data: { ...first.data },
      output: ""
    };
    for (let i = 1; i < states.length; i++) {
      const s = states[i];
      if (Array.isArray(s.messages)) {
        for (const m of s.messages) {
          if (!merged.messages.includes(m)) merged.messages.push(m);
        }
      }
      Object.assign(merged.data, s.data);
    }
    merged.output = states.map((s) => s.output).filter(Boolean).join("\n---\n");
    return merged;
  }

  async executeNode(task, graph, run, callbacks) {
    const node = graph.nodes.find((n) => n.id === task.nodeId);
    if (node === void 0) {
      this.finishRun(run, "failed", `node "${task.nodeId}" is not defined`);
      throw new Error(`node "${task.nodeId}" is not defined`);
    }
    this.emit(run, { type: "graph/node-start", runId: run.runId, node: node.id, nodeLabel: node.label, kind: node.kind, branchId: task.branchId, parentBranchId: task.parentBranchId });
    const key = task.branchId === "root" ? node.id : `${node.id}:${task.branchId}`;
    const entry = { status: "running", startedAt: Date.now(), input: truncate(JSON.stringify(this.stateInputForNode(task.state, node)), 4000), branchId: task.branchId };
    run.nodes.set(key, entry);
    if (!run.order.includes(key)) run.order.push(key);

    let output;
    let error;
    const nodeInput = this.stateInputForNode(task.state, node);
    if (node.skip === true) {
      this.emit(run, { type: "graph/skip", runId: run.runId, node: node.id, nodeLabel: node.label, branchId: task.branchId, parentBranchId: task.parentBranchId });
      output = isStructured(nodeInput) ? { output: nodeInput.output } : { output: nodeInput };
    } else {
      try {
        if (node.kind === NODE_KINDS.subgraph) {
          output = await this.executeSubgraph(node, nodeInput, task, run);
        } else if (node.kind === NODE_KINDS.loop) {
          output = await this.executeLoop(node, nodeInput, task, run);
        } else if (node.kind === NODE_KINDS.retry) {
          output = await this.executeRetry(node, nodeInput, task, run);
        } else if (node.kind === NODE_KINDS.timeout) {
          output = await this.executeTimeout(node, nodeInput, task, run);
        } else {
          output = await this.executor.executeNode(node, nodeInput, run);
        }
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
    }

    // Extract and apply graph-mutation ops produced by the node (the
    // agent-driven incremental edit channel). Ops are applied atomically only
    // after the whole batch passes validation. A `opsError` signals that an
    // llm/agent node tried to emit ops but its output could not be parsed.
    const ops = error === void 0 && output !== null && typeof output === "object" && Array.isArray(output.ops) ? output.ops : null;
    const opsError = error === void 0 && output !== null && typeof output === "object" && typeof output.opsError === "string" && output.opsError !== "" ? output.opsError : null;
    if (ops !== null || opsError !== null) {
      const clean = Object.assign({}, output);
      delete clean.ops;
      delete clean.opsError;
      output = clean;
      const mutation = ops !== null ? this.applyMutations(ops, run) : { ok: false, errors: [opsError] };
      this.emit(run, {
        type: "graph/mutate",
        runId: run.runId,
        node: node.id,
        nodeLabel: node.label,
        ops: mutation.ok ? ops : [],
        ok: mutation.ok,
        ...(mutation.ok ? {} : { errors: mutation.errors }),
        branchId: task.branchId,
        parentBranchId: task.parentBranchId,
        graph: cloneGraph(run.graph)
      });
    }

    const endedAt = Date.now();
    entry.status = error === void 0 ? "completed" : "failed";
    entry.endedAt = endedAt;
    entry.durationMs = endedAt - entry.startedAt;
    const resultState = error === void 0 ? this.applyNodeOutput(task.state, node, output) : task.state;
    const resultText = typeof resultState === "object" ? JSON.stringify(resultState) : resultState;
    if (error !== void 0) entry.error = truncate(error, 2000);
    else entry.output = truncate(resultText, 4000);

    this.emit(run, {
      type: "graph/node-end",
      runId: run.runId,
      node: node.id,
      nodeLabel: node.label,
      kind: node.kind,
      status: entry.status,
      durationMs: entry.durationMs,
      branchId: task.branchId,
      parentBranchId: task.parentBranchId,
      outputType: typeof output,
      ...(error === void 0
        ? { output: truncate(resultText, 2000), state: cloneForEvent(resultState) }
        : { error: entry.error })
    });
    if (error !== void 0) {
      this.finishRun(run, "failed", error);
      return;
    }
    await callbacks.onComplete(task, resultState);
  }

  // Executes a subgraph node by running its nested graph to completion and
  // returning the subgraph's final output. The nested nodes emit their own
  // node-start/node-end events, so they light up inside the subgraph's card.
  async executeSubgraph(node, nodeInput, task, run) {
    const finalState = await this.runNestedGraph(node, nodeInput, task, run, "sub");
    if (finalState === null) return { output: "ERROR: subgraph node is missing a valid graph" };
    return { output: isStructured(finalState) ? finalState.output : finalState };
  }

  // Runs a nested graph (shared by subgraph / loop / retry / timeout). Returns
  // the nested final state, or null when the node carries no valid graph.
  async runNestedGraph(node, nodeInput, task, run, prefix) {
    const graph = node.graph;
    if (graph === void 0 || graph === null || typeof graph.entry !== "string" || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return null;
    }
    return this.runGraphLoop(graph, nodeInput, run, `${prefix}-${task.branchId}`, task.parentBranchId);
  }

  // loop: iterate a nested graph while `while` holds (capped by maxIterations).
  async executeLoop(node, nodeInput, task, run) {
    const maxIterations = typeof node.maxIterations === "number" && node.maxIterations > 0 ? node.maxIterations : 10;
    let state = nodeInput;
    let out = "";
    let iterations = 0;
    while (iterations < maxIterations) {
      const finalState = await this.runNestedGraph(node, state, task, run, "loop");
      if (finalState === null) return { output: "ERROR: loop node is missing a valid graph" };
      out = isStructured(finalState) ? finalState.output : finalState;
      iterations += 1;
      const keepGoing = await this.evaluateCondition(node.while, out, run);
      if (!keepGoing) break;
      state = finalState;
    }
    this.emit(run, { type: "graph/loop", runId: run.runId, node: node.id, nodeLabel: node.label, iterations, maxIterations, branchId: task.branchId, parentBranchId: task.parentBranchId });
    return { output: out };
  }

  // retry: re-run a nested graph from the same input until it no longer emits
  // an error prefix, or maxAttempts is exhausted.
  async executeRetry(node, nodeInput, task, run) {
    const maxAttempts = typeof node.maxAttempts === "number" && node.maxAttempts > 0 ? node.maxAttempts : 3;
    let out = "";
    let attempts = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const finalState = await this.runNestedGraph(node, nodeInput, task, run, `retry-${attempt}`);
      if (finalState === null) return { output: "ERROR: retry node is missing a valid graph" };
      out = isStructured(finalState) ? finalState.output : finalState;
      attempts = attempt;
      if (!isErrorOutput(out)) break;
    }
    const exhausted = isErrorOutput(out);
    this.emit(run, { type: "graph/retry", runId: run.runId, node: node.id, nodeLabel: node.label, attempts, maxAttempts, exhausted, branchId: task.branchId, parentBranchId: task.parentBranchId });
    return { output: out };
  }

  // timeout: run a nested graph under a time budget; on expiry, emit an error
  // output and continue (the orphaned nested loop is best-effort abandoned —
  // it may still append events, but no longer steers the run).
  async executeTimeout(node, nodeInput, task, run) {
    const budget = typeof node.ms === "number" && node.ms > 0 ? node.ms : 5000;
    const raced = await Promise.race([this.runNestedGraph(node, nodeInput, task, run, "timeout"), sleep(budget).then(() => TIMED_OUT)]);
    if (raced === TIMED_OUT) {
      this.emit(run, { type: "graph/timeout", runId: run.runId, node: node.id, nodeLabel: node.label, ms: budget, timedOut: true, branchId: task.branchId, parentBranchId: task.parentBranchId });
      return { output: `ERROR: timeout after ${budget}ms` };
    }
    if (raced === null) return { output: "ERROR: timeout node is missing a valid graph" };
    this.emit(run, { type: "graph/timeout", runId: run.runId, node: node.id, nodeLabel: node.label, ms: budget, timedOut: false, branchId: task.branchId, parentBranchId: task.parentBranchId });
    return { output: isStructured(raced) ? raced.output : raced };
  }

  // Evaluates a predicate (named router or inline code) to a boolean. Inline
  // code runs inside the DSH code runtime with graph.input()/graph.stateGet();
  // any error or a missing code runtime is treated as "block".
  async evaluateCondition(cond, value, run) {
    if (cond === void 0 || cond === null) return false;
    if (cond.source === "router") {
      const router = ROUTERS[cond.name];
      if (router === void 0 || router.isDefault) return false;
      return safeRouter(router, value);
    }
    if (cond.source === "code") {
      return this.runPredicate(typeof cond.code === "string" ? cond.code : "", value, run);
    }
    return false;
  }

  async evaluateGate(node, value, run) {
    return this.evaluateCondition(node.condition, value, run);
  }

  async evaluateSwitch(node, value, run) {
    const cases = Array.isArray(node.cases) ? node.cases : [];
    for (const c of cases) {
      if (c === null || typeof c !== "object") continue;
      const hit = await this.evaluateCondition(c.when, value, run);
      if (hit && typeof c.to === "string" && c.to !== "") return c.to;
    }
    return node.default;
  }

  async runPredicate(code, value, run) {
    const codeRuntime = this.codeRuntime;
    if (codeRuntime === void 0 || typeof codeRuntime.run !== "function") return false;
    if (typeof code !== "string" || code.trim() === "") return false;
    const state = run && run.state;
    const bindings = [{
      global: "graph",
      functions: {
        input: async () => value,
        stateGet: async (key) => {
          if (!isStructured(state)) return void 0;
          if (key === "messages") return (state.messages || []).slice();
          if (key === "output") return state.output;
          return (state.data || {})[key];
        }
      }
    }];
    try {
      const result = await codeRuntime.run({ program: code, bindings });
      if (result && result.error !== void 0) return false;
      return result && result.value !== undefined && result.value !== void 0 ? Boolean(result.value) : false;
    } catch {
      return false;
    }
  }

  // Validates and atomically applies a batch of graph-mutation ops.
  applyMutations(ops, run) {
    const errors = [];
    if (!Array.isArray(ops)) return { ok: false, errors: ["ops must be an array"] };
    const graph = run.graph;
    const nodeIds = new Set(graph.nodes.map((n) => n.id));
    // Pass 1: validate the whole batch; any error rejects the entire batch.
    for (const op of ops) {
      if (op === null || typeof op !== "object" || typeof op.op !== "string") {
        errors.push("invalid op: missing op name");
        continue;
      }
      switch (op.op) {
        case "addNode": {
          const n = op.node;
          if (n === null || typeof n !== "object" || typeof n.id !== "string" || n.id === "" || n.id === START || n.id === END) {
            errors.push("addNode needs a valid node id (non-empty, not START/END)");
          } else if (nodeIds.has(n.id)) {
            errors.push(`addNode: duplicate node id "${n.id}"`);
          } else if (typeof n.kind !== "string" || !Object.hasOwn(NODE_KINDS, n.kind)) {
            errors.push(`addNode: unknown kind "${n.kind}" for node "${n.id}"`);
          } else {
            nodeIds.add(n.id);
          }
          break;
        }
        case "addEdge": {
          const e = op.edge;
          if (e === null || typeof e !== "object" || typeof e.src !== "string" || typeof e.dst !== "string") {
            errors.push("addEdge needs src and dst");
          } else if ((e.src !== START && !nodeIds.has(e.src)) || (e.dst !== END && !nodeIds.has(e.dst))) {
            errors.push(`addEdge references unknown node (${e.src}->${e.dst})`);
          }
          break;
        }
        case "rewire": {
          const e = op.edge;
          if (e === null || typeof e !== "object" || typeof e.src !== "string" || typeof e.dst !== "string") {
            errors.push("rewire needs src and dst");
          } else if ((e.src !== START && !nodeIds.has(e.src)) || (e.dst !== END && !nodeIds.has(e.dst))) {
            errors.push(`rewire references unknown node (${e.src}->${e.dst})`);
          }
          break;
        }
        case "setEntry": {
          if (typeof op.nodeId !== "string" || (op.nodeId !== START && !nodeIds.has(op.nodeId))) {
            errors.push("setEntry needs an existing nodeId");
          }
          break;
        }
        case "skip": {
          if (typeof op.nodeId !== "string" || !nodeIds.has(op.nodeId)) {
            errors.push("skip needs an existing nodeId");
          }
          break;
        }
        default:
          errors.push(`unknown op "${op.op}"`);
      }
    }
    if (errors.length > 0) return { ok: false, errors };
    // Pass 2: apply atomically.
    for (const op of ops) this.applyOp(op, graph);
    return { ok: true, errors: [] };
  }

  applyOp(op, graph) {
    switch (op.op) {
      case "addNode":
        graph.nodes.push({ ...op.node });
        break;
      case "addEdge":
        graph.edges.push({ ...op.edge });
        break;
      case "rewire": {
        const idx = graph.edges.findIndex((e) => e.src === op.edge.src);
        if (idx >= 0) graph.edges[idx] = { ...graph.edges[idx], dst: op.edge.dst };
        else graph.edges.push({ ...op.edge });
        break;
      }
      case "setEntry":
        graph.entry = op.nodeId;
        break;
      case "skip": {
        const idx = graph.nodes.findIndex((n) => n.id === op.nodeId);
        if (idx >= 0) graph.nodes[idx] = { ...graph.nodes[idx], skip: true };
        break;
      }
      default:
        break;
    }
  }

  finishRun(run, status, output) {
    if (run.status !== "running") return;
    run.status = status;
    run.endedAt = Date.now();
    if (output !== void 0) run.finalOutput = isStructured(output) ? output.output : truncate(output, 4000);
    this.emit(run, { type: "graph/end", runId: run.runId, status, ...(output === void 0 ? {} : { output: isStructured(output) ? output.output : truncate(output, 2000), state: cloneForEvent(output) }) });
    const session = run.sessionId === void 0 ? void 0 : this.ctx.sessions.get(run.sessionId);
    if (session !== void 0) {
      try {
        session.append("graph/run-end", { runId: run.runId, workflowId: run.workflowId, status });
      } catch (error) {
        this.ctx.logger.warn(`graph-monitor: session event append failed: ${String(error)}`);
      }
    }
    while (this.runOrder.length > this.keepRuns) {
      const oldest = this.runOrder.shift();
      this.runs.delete(oldest);
    }
  }

  pushLog(record) {
    this.stateLog.push(record);
    if (this.stateLog.length > 2000) {
      const drop = this.stateLog.length - 2000;
      this.stateLog.splice(0, drop);
      this.logBase += drop;
    }
  }

  emit(run, event) {
    const record = { seq: this.cursor++, time: Date.now(), ...event };
    run.events.push(record);
    if (run.events.length > 500) run.events.splice(0, run.events.length - 500);
    this.pushLog(record);
    try {
      for (const callback of this.ctx.events.dispatch("emit", ["graph/event", { ...record }])) {
        Promise.resolve(callback({ ...record })).catch(() => {});
      }
    } catch {
      /* listeners are best-effort */
    }
  }

  emitGlobal(event) {
    const record = { seq: this.cursor++, time: Date.now(), ...event };
    this.pushLog(record);
  }

  pollState(cursor) {
    const wanted = typeof cursor === "number" && Number.isFinite(cursor) && cursor >= 0 ? cursor : 0;
    const from = Math.max(0, wanted - this.logBase);
    return {
      cursor: this.logBase + this.stateLog.length,
      events: this.stateLog.slice(from)
    };
  }

  getRun(runId) {
    const run = this.runs.get(runId);
    if (run === void 0) return void 0;
    const nodes = {};
    for (const [id, record] of run.nodes) nodes[id] = { ...record };
    return {
      runId: run.runId,
      workflowId: run.workflowId,
      workflowName: run.workflowName,
      input: run.input,
      status: run.status,
      blockedAt: run.blockedAt,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      finalOutput: run.finalOutput,
      state: cloneForEvent(run.state),
      graph: cloneGraph(run.graph),
      order: [...run.order],
      nodes,
      events: run.events.map((e) => ({ ...e }))
    };
  }

  catalog() {
    return {
      kinds: Object.fromEntries(Object.entries(KIND_DESCRIPTIONS)),
      handlers: Object.fromEntries(Object.entries(HANDLERS).map(([key, h]) => [key, h.label])),
      routers: Object.fromEntries(Object.entries(ROUTERS).map(([key, r]) => [key, r.label]))
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Weather helpers (高德天气 API)
// ---------------------------------------------------------------------------

/** Words stripped before extracting the city name from free-form input. */
const WEATHER_NOISE = [
  "查询", "查一下", "查查", "帮我查", "帮我", "麻烦", "我想", "我要", "看看", "看下", "看一下",
  "今天", "明天", "后天", "昨天", "大后天", "天气", "预报", "情况", "怎么样", "怎样", "如何",
  "气温", "温度", "多少度", "实时", "最新", "一下", "呢", "吗", "啊", "呀", "吧", "的", "在",
  "是", "什么", "啥", "请问", "知道", "告诉", "下", "了"
];

/**
 * Extract a city name (or 6-digit adcode) from free-form user input like
 * "北京天气", "查一下上海的天气", "广州今天温度". Returns null when none is found.
 */
function extractCity(input) {
  const text = String(input ?? "").replace(/\s+/g, "").trim();
  if (text === "") return null;
  if (/^\d{6}$/.test(text)) return text; // AMap adcode
  let cleaned = text;
  for (const word of WEATHER_NOISE) cleaned = cleaned.split(word).join("");
  cleaned = cleaned.replace(/(特别行政区|自治区|自治州|自治县)/g, "").replace(/[省市区县盟]/g, "").replace(/[^\u4e00-\u9fff]/g, "");
  const runs = cleaned.match(/[\u4e00-\u9fff]+/g) ?? [];
  if (runs.length === 0) return null;
  // Typical city names are 2-4 CJK chars (北京/上海/呼和浩特/乌鲁木齐); prefer
  // such a run, otherwise fall back to the first run.
  const city = runs.find((r) => r.length >= 2 && r.length <= 4) ?? runs[0];
  return city.length >= 2 ? city : null;
}

/** Where the AMap Web service key can be stored (fallback when AMAP_KEY is unset). */
function amapKeyFile() {
  return dshHomePath("graph-monitor", "amap-key.txt");
}

/** Resolve the AMap key: env AMAP_KEY first, then ~/.dsh/graph-monitor/amap-key.txt. */
async function amapApiKey() {
  const fromEnv = process.env.AMAP_KEY;
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv.trim();
  try {
    const raw = await readFile(amapKeyFile(), "utf8");
    const key = raw.split(/\r?\n/)[0].trim();
    return key === "" ? null : key;
  } catch {
    return null;
  }
}

/** Call the AMap weather API once for the given extension mode (base=实时 / all=预报). */
async function amapWeatherRequest(key, city, extensions) {
  const url = "https://restapi.amap.com/v3/weather/weatherInfo?key=" + encodeURIComponent(key) + "&city=" + encodeURIComponent(city) + "&extensions=" + extensions;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  const json = await res.json();
  if (json === null || json.status !== "1") {
    return { error: (json && json.info ? json.info : "未知错误") + (json && json.infocode ? "（" + json.infocode + "）" : "") };
  }
  return { json };
}

/** AMap week numbers 1-7 → 周一..周日. */
const AMAP_WEEK = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function truncate(value, max) {
  const text = value === null || value === void 0 ? "" : String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function isStructured(state) {
  return state !== null && typeof state === "object" && !Array.isArray(state) && ("messages" in state || "data" in state || "output" in state);
}

function cloneForEvent(state) {
  if (state === void 0) return void 0;
  if (!isStructured(state)) return truncate(state, 2000);
  return {
    messages: (state.messages || []).slice(-20),
    data: JSON.parse(JSON.stringify(state.data ?? {})),
    output: truncate(state.output, 2000)
  };
}

function hasConditionalOut(workflow, nodeId) {
  return workflow.edges.some((e) => e.src === nodeId && e.conditional === true);
}

function pickNext(workflow, nodeId, output) {
  const outgoing = workflow.edges.filter((e) => e.src === nodeId);
  if (outgoing.length === 0) return END;
  if (outgoing.length === 1) return outgoing[0].dst === END ? END : outgoing[0].dst;
  const matched = outgoing.find((e) => e.conditional === true && e.router !== void 0 && ROUTERS[e.router] !== void 0 && !ROUTERS[e.router].isDefault && safeRouter(ROUTERS[e.router], output));
  if (matched !== void 0) return matched.dst === END ? END : matched.dst;
  const fallback = outgoing.find((e) => e.conditional === true && e.router !== void 0 && ROUTERS[e.router]?.isDefault === true)
    ?? outgoing.find((e) => e.conditional !== true);
  if (fallback !== void 0) return fallback.dst === END ? END : fallback.dst;
  return END;
}

function safeRouter(router, output) {
  try {
    return router.run(output) === true;
  } catch {
    return false;
  }
}

function cloneGraph(graph) {
  return {
    entry: graph.entry,
    nodes: graph.nodes.map((n) => JSON.parse(JSON.stringify(n))),
    edges: graph.edges.map((e) => JSON.parse(JSON.stringify(e)))
  };
}

// Deep-copy a nested graph (subgraph / loop / retry / timeout) for persistence.
function sanitizeGraph(g) {
  return Object.assign({}, g, { nodes: (g.nodes || []).map((x) => ({ ...x })), edges: (g.edges || []).map((x) => ({ ...x })) });
}

// A predicate is either a named router or an inline code block.
function isValidCondition(cond) {
  if (cond === void 0 || cond === null) return false;
  if (cond.source === "router") return typeof cond.name === "string" && Object.hasOwn(ROUTERS, cond.name);
  if (cond.source === "code") return typeof cond.code === "string" && cond.code.trim() !== "";
  return false;
}

// Whether a nested-graph final output signals a node-level error (the ERROR:
// prefix emitted by the fn/tool/agent/llm real executors).
function isErrorOutput(value) {
  return typeof value === "string" && /^ERROR/i.test(value);
}

// ---------------------------------------------------------------------------
// HTTP API under /graph-monitor/*
// ---------------------------------------------------------------------------

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-cache"
  });
  res.end(payload);
}

function registerRoutes(ctx, engine) {
  return ctx.webServer.register({
    kind: "prefixes",
    path: "/graph-monitor",
    handler: async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const path = url.pathname;
      try {
        if (req.method === "GET" && path === "/graph-monitor/workflows") {
          sendJson(res, 200, { workflows: engine.listWorkflows(), catalog: engine.catalog() });
          return;
        }
        if (req.method === "POST" && path === "/graph-monitor/validate") {
          const body = await readJsonBody(req);
          if (body === null) {
            sendJson(res, 400, { ok: false, error: "invalid-json" });
            return;
          }
          const result = engine.validateWorkflow(body.workflow ?? body);
          sendJson(res, result.ok ? 200 : 400, result);
          return;
        }
        if (req.method === "PUT" && path === "/graph-monitor/workflows") {
          const body = await readJsonBody(req);
          if (body === null) {
            sendJson(res, 400, { ok: false, error: "invalid-json" });
            return;
          }
          const result = await engine.saveWorkflow(body.workflow ?? body);
          sendJson(res, result.ok ? 200 : 400, result);
          return;
        }
        if (req.method === "DELETE" && /^\/graph-monitor\/workflows\/([^/]+)$/.test(path)) {
          const id = decodeURIComponent(path.split("/").pop());
          const result = await engine.deleteWorkflow(id);
          sendJson(res, result.ok ? 200 : 404, result);
          return;
        }
        if (req.method === "POST" && /^\/graph-monitor\/workflows\/([^/]+)\/run$/.test(path)) {
          const id = decodeURIComponent(path.split("/").slice(-2)[0]);
          const body = await readJsonBody(req);
          if (body === null) {
            sendJson(res, 400, { ok: false, error: "invalid-json" });
            return;
          }
          const result = engine.startRun(id, body.input, body.sessionId);
          sendJson(res, result.ok ? 200 : 404, result);
          return;
        }
        if (req.method === "GET" && path === "/graph-monitor/state") {
          const cursor = Number(url.searchParams.get("cursor"));
          sendJson(res, 200, engine.pollState(cursor));
          return;
        }
        if (req.method === "GET" && /^\/graph-monitor\/runs\/([^/]+)$/.test(path)) {
          const runId = decodeURIComponent(path.split("/").pop());
          const run = engine.getRun(runId);
          if (run === void 0) {
            sendJson(res, 404, { ok: false, error: "run-not-found" });
            return;
          }
          sendJson(res, 200, { ok: true, run });
          return;
        }
        if (req.method === "GET" && path === "/graph-monitor/catalog") {
          sendJson(res, 200, engine.catalog());
          return;
        }
        sendJson(res, 404, { ok: false, error: "not-found" });
      } catch (error) {
        ctx.logger.warn(`graph-monitor: ${req.method} ${path} failed: ${String(error)}`);
        sendJson(res, 500, { ok: false, error: "internal", message: String(error) });
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

function apply(ctx, config = {}) {
  const engine = new GraphMonitorEngine(ctx, config);
  void engine.seed().catch((error) => {
    ctx.logger.warn(`graph-monitor: seed failed: ${String(error)}`);
  });
  ctx.provide("graphMonitor", {
    listWorkflows: () => engine.listWorkflows(),
    getWorkflow: (id) => engine.getWorkflow(id),
    validateWorkflow: (input) => engine.validateWorkflow(input),
    saveWorkflow: (input) => engine.saveWorkflow(input),
    deleteWorkflow: (id) => engine.deleteWorkflow(id),
    startRun: (workflowId, input, sessionId, execContext) => engine.startRun(workflowId, input, sessionId, execContext),
    getRun: (runId) => engine.getRun(runId),
    pollState: (cursor) => engine.pollState(cursor),
    catalog: () => engine.catalog()
  });
  try {
    registerConversationIntegration(ctx, engine);
  } catch (error) {
    ctx.logger.warn("graph-monitor: conversation integration failed: " + String(error));
  }
  ctx.effect(() => registerRoutes(ctx, engine), "graph-monitor: /graph-monitor routes");
}

export { GraphMonitorEngine, HANDLERS, NODE_KINDS, ROUTERS, apply, inject, name };
