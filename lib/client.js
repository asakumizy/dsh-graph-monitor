window.__ModuleLoader__.load({
  id: "graph-monitor",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var React = require("react");

    // ------------------------------------------------------------------
    // Styles — clean monitor surfaces that adapt to light/dark themes via
    // CSS variables, with the Waku-style live node/edge flash animation.
    // ------------------------------------------------------------------
    var css = [
      ".gmRoot{display:flex;flex-direction:column;gap:12px;min-width:0;min-height:0;font-family:var(--ds-font-family,Inter,-apple-system,system-ui,'Segoe UI',Helvetica,Arial,sans-serif);color:var(--dsw-alias-label-primary,#37352f)}",
      ".gmToolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}",
      ".gmSelect{flex:1 1 160px;min-width:0;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:8px;background:var(--dsw-alias-bg-module-platform,#fff);color:var(--dsw-alias-label-primary,#37352f);font:inherit;font-size:13px}",
      ".gmInput{flex:2 1 220px;min-width:0;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:8px;background:var(--dsw-alias-bg-module-platform,#fff);color:var(--dsw-alias-label-primary,#37352f);font:inherit;font-size:13px}",
      ".gmRun{flex:none;display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 14px;border:none;border-radius:8px;background:var(--dsw-alias-state-business-primary,#5645d4);color:#fff;font:inherit;font-size:13px;font-weight:600;cursor:pointer}",
      ".gmRun:disabled{opacity:.45;cursor:default}",
      ".gmStatus{display:inline-flex;align-items:center;gap:3px;height:16px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(0,0,0,.04));color:var(--dsw-alias-label-secondary,#5d5b54);font-size:10px;white-space:nowrap;max-width:100%}",
      ".gmStatusText{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}",
      ".gmLiveDot{width:6px;height:6px;border-radius:50%;background:#1aae39;flex:none}",
      ".gmLiveDot.running{background:#5645d4;animation:gmPulse 1.1s ease-in-out infinite}",
      ".gmLiveDot.failed{background:#e03131}",
      "@keyframes gmPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.8)}}",
      ".gmCanvas{flex:1 1 0;min-width:0;height:300px;min-height:300px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:12px;background:var(--dsw-alias-bg-module-platform,#fff);padding:10px;cursor:grab;user-select:none}",
      ".gmCanvas.gmGrabbing{cursor:grabbing}",
      ".gmSvg{display:block;margin:0 auto}",
      ".gmNodeRect{fill:var(--dsw-alias-bg-module-platform,#fff);stroke:var(--dsw-alias-border-l3,#c8c4be);stroke-width:1.2;transition:stroke .25s,fill .25s,filter .25s}",
      ".gmNodeText{fill:var(--dsw-alias-label-primary,#37352f);font-size:13px;font-weight:600}",
      ".gmNodeSub{fill:var(--dsw-alias-label-tertiary,#787671);font-size:11px}",
      ".gmStartEnd{stroke:var(--dsw-alias-state-business-primary,#5645d4);stroke-width:1.5}",
      ".gmStartEndText{fill:var(--dsw-alias-state-business-primary,#5645d4);font-size:12px;font-weight:700}",
      ".gmEdge{stroke:var(--dsw-alias-border-l3,#c8c4be);stroke-width:1.5;fill:none;transition:stroke .25s}",
      ".gmEdgeDash{stroke-dasharray:5 4}",
      ".gmEdgeLabel{fill:var(--dsw-alias-label-tertiary,#787671);font-size:10px}",
      ".gmArrow{fill:var(--dsw-alias-border-l3,#c8c4be)}",
      ".gmNodeWrap{cursor:pointer}",
      ".gmNodeSel .gmNodeRect{stroke:var(--dsw-alias-state-business-primary,#5645d4) !important;stroke-width:2.4;fill:#ece7f8}",
      ".gmNodeWrap:hover .gmNodeRect{stroke:var(--dsw-alias-state-business-primary,#5645d4)}",
      ".gmNode[data-kind=llm] .gmNodeRect{stroke:#7b3ff2}",
      ".gmNode[data-kind=agent] .gmNodeRect{stroke:#0075de}",
      ".gmNode[data-kind=tool] .gmNodeRect{stroke:#1aae39}",
      ".gmNode[data-kind=fn] .gmNodeRect{stroke:#dd5b00}",
      ".gmNode[data-kind=echo] .gmNodeRect{stroke:#787671}",
      ".gmNode[data-kind=sleep] .gmNodeRect{stroke:#2a9d99}",
      ".gmNode[data-kind=parallel] .gmNodeRect{stroke:#9333ea;fill:#f3e8ff}",
      ".gmNode[data-kind=merge] .gmNodeRect{stroke:#db2777;fill:#fce7f3}",
      ".gmNode[data-kind=gate] .gmNodeRect{stroke:#f59e0b;fill:#fef3c7}",
      ".gmNode[data-kind=switch] .gmNodeRect{stroke:#0ea5e9;fill:#e0f2fe}",
      ".gmNode[data-kind=subgraph] .gmNodeRect{stroke:#10b981;fill:#d1fae5}",
      ".gmNode[data-kind=loop] .gmNodeRect{stroke:#6366f1;fill:#e0e7ff}",
      ".gmNode[data-kind=retry] .gmNodeRect{stroke:#ec4899;fill:#fce7f3}",
      ".gmNode[data-kind=timeout] .gmNodeRect{stroke:#f97316;fill:#ffedd5}",
      ".gmNode[data-status=running] .gmNodeRect{stroke:#5645d4;stroke-width:2.2;fill:#e6e0f5}",
      ".gmNode[data-status=completed] .gmNodeRect{stroke:#1aae39;stroke-width:1.8;fill:#d9f3e1}",
      ".gmNode[data-status=failed] .gmNodeRect{stroke:#e03131;stroke-width:2;fill:#fde0ec}",
      ".gmHot .gmNodeRect{stroke:#ffb020 !important;stroke-width:2.6;filter:drop-shadow(0 0 6px rgba(255,176,32,.8))}",
      ".gmLive{stroke:#ffb020 !important;stroke-width:2.6;filter:drop-shadow(0 0 5px rgba(255,176,32,.9))}",
      ".gmNode.hot .gmNodeRect{stroke:#ffb020 !important;stroke-width:2.6;filter:drop-shadow(0 0 6px rgba(255,176,32,.8))}",
      ".gmEdge.live{stroke:#ffb020 !important;stroke-width:2.6;filter:drop-shadow(0 0 5px rgba(255,176,32,.9))}",
      ".gmBody{min-width:0;position:relative;overflow:hidden;min-height:300px;display:flex;flex-direction:column;flex:1 1 auto}",
      ".gmZoomBar{display:flex;align-items:center;gap:2px;background:var(--dsw-alias-bg-module-platform,#fff);border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:8px;padding:2px 4px;box-shadow:0 1px 4px rgba(0,0,0,.08)}",
      ".gmTopRight{position:absolute;top:8px;right:8px;display:flex;flex-direction:column;align-items:flex-end;gap:4px;z-index:5;max-width:60%}",
      ".gmZoomBtn{width:28px;height:28px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,#37352f);font:inherit;font-size:16px;font-weight:600;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}",
      ".gmZoomBtn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}",
      ".gmZoomLabel{min-width:38px;text-align:center;font-size:11px;color:var(--dsw-alias-label-tertiary,#787671);font-variant-numeric:tabular-nums;user-select:none}",
      ".gmDetail{border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:12px;background:var(--dsw-alias-bg-module-platform,#fff);padding:12px;font-size:12px;display:flex;flex-direction:column;gap:8px;overflow:hidden}",
      ".gmHint{color:var(--dsw-alias-label-tertiary,#787671);font-size:12.5px;line-height:1.5;padding:2px 2px 0}",
      ".gmDetailTitle{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#37352f)}",
      ".gmDetailRow{display:flex;gap:8px;min-width:0}",
      ".gmDetailKey{flex:none;width:64px;color:var(--dsw-alias-label-tertiary,#787671)}",
      ".gmDetailVal{flex:1;min-width:0;word-break:break-word;color:var(--dsw-alias-label-primary,#37352f);white-space:pre-wrap}",
      ".gmCode{background:var(--dsw-alias-markdown-code-block,rgba(0,0,0,.05));border-radius:8px;padding:8px;font-family:var(--ds-font-family-code,monospace);font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto}",
      ".gmHistory{display:flex;flex-direction:column;gap:6px}",
      ".gmHistoryTitle{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#5d5b54)}",
      ".gmHistoryRow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;cursor:pointer;font-size:12px;color:var(--dsw-alias-label-primary,#37352f)}",
      ".gmHistoryRow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}",
      ".gmHistoryRow.active{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}",
      ".gmDot{width:8px;height:8px;border-radius:50%;flex:none;background:#bbb8b1}",
      ".gmDot.running{background:#5645d4;animation:gmPulse 1.1s ease-in-out infinite}",
      ".gmDot.completed{background:#1aae39}",
      ".gmDot.failed{background:#e03131}",
      ".gmDot.blocked{background:#f59e0b}",
      ".gmRunCard{border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:12px;background:var(--dsw-alias-bg-module-platform,#fff);padding:10px;display:flex;flex-direction:column;gap:8px;min-width:0;width:100%;font-family:var(--ds-font-family,Inter,-apple-system,system-ui,'Segoe UI',Helvetica,Arial,sans-serif);color:var(--dsw-alias-label-primary,#37352f)}",
      ".gmRunHead{display:flex;align-items:center;gap:8px;min-width:0}",
      ".gmRunName{flex:1;min-width:0;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".gmRunStatus{flex:none;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(0,0,0,.04));color:var(--dsw-alias-label-secondary,#5d5b54)}",
      ".gmRunStatus.running{color:#5645d4;background:#e6e0f5}",
      ".gmRunStatus.completed{color:#1aae39;background:#d9f3e1}",
      ".gmRunStatus.failed{color:#e03131;background:#fde0ec}",
      ".gmEmpty{color:var(--dsw-alias-label-tertiary,#787671);font-size:13px;padding:20px 8px;text-align:center}",
      ".gmSettings{display:flex;flex-direction:column;gap:16px;padding:8px 4px 32px;font-family:var(--ds-font-family,Inter,-apple-system,system-ui,'Segoe UI',Helvetica,Arial,sans-serif);color:var(--dsw-alias-label-primary,#37352f)}",
      ".gmCard{background:var(--dsw-alias-bg-module-platform,#fff);border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:8px}",
      ".gmCardTitle{font-size:15px;font-weight:600}",
      ".gmCardDesc{font-size:12px;color:var(--dsw-alias-label-secondary,#5d5b54)}",
      ".gmCardRow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
      ".gmBtn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3,#c8c4be);background:transparent;color:var(--dsw-alias-label-primary,#37352f);font:inherit;font-size:12px;font-weight:500;cursor:pointer}",
      ".gmBtn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}",
      ".gmBtnPrimary{border:none;background:var(--dsw-alias-state-business-primary,#5645d4);color:#fff}",
      ".gmBtnDanger{border-color:#e03131;color:#e03131}",
      ".gmBtnSmall{height:24px;padding:0 8px;font-size:11px;border-radius:6px}",
      ".gmBadge{flex:none;font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:#e6e0f5;color:#391c57}",
      ".gmBadgeBuiltin{background:#dcecfa;color:#005bab}",
      ".gmBadgeCustom{background:#d9f3e1;color:#0a7d23}",
      ".gmTextarea{width:100%;min-height:180px;box-sizing:border-box;padding:10px;border:1px solid var(--dsw-alias-border-l2,#e5e3df);border-radius:8px;background:var(--dsw-alias-bg-module-platform,#fff);color:var(--dsw-alias-label-primary,#37352f);font-family:var(--ds-font-family-code,monospace);font-size:12px;line-height:1.5;resize:vertical}",
      ".gmError{color:#e03131;font-size:12px;white-space:pre-wrap}",
      ".gmHint{color:var(--dsw-alias-label-tertiary,#787671);font-size:12px;line-height:1.5}",
      ".gmChip{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(0,0,0,.04));font-size:11px;color:var(--dsw-alias-label-secondary,#5d5b54)}",
      ".gmEditorBox{margin-top:6px;padding-top:10px;border-top:1px dashed var(--dsw-alias-border-l2,#e5e3df);display:flex;flex-direction:column;gap:8px}",
      ".gmBranchTabs{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 8px}",
      ".gmBranchTab{padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l3,#c8c4be);background:transparent;font-size:11px;cursor:pointer}",
      ".gmBranchTab.active{background:var(--dsw-alias-state-business-primary,#5645d4);color:#fff;border-color:#5645d4}",
      ".gmStateTable{width:100%;border-collapse:collapse;font-size:11px}",
      ".gmStateTable th,.gmStateTable td{padding:4px 6px;border:1px solid var(--dsw-alias-border-l2,#e5e3df);text-align:left;vertical-align:top}",
      ".gmStateTable th{background:var(--dsw-alias-bg-module-platform,rgba(0,0,0,.04));color:var(--dsw-alias-label-secondary,#5d5b54);font-weight:600;width:80px}"
    ].join("");
    var tagId = "graph-monitor/client.css";
    if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
      var tag = document.createElement("style");
      tag.dataset.plugin = "graph-monitor";
      tag.dataset.pluginCss = tagId;
      tag.textContent = css;
      document.head.appendChild(tag);
    }

    // ------------------------------------------------------------------
    // Locale
    // ------------------------------------------------------------------
    var NS = "graphMonitor";
    var zh = {
      "nav": "Graph Monitor",
      "view.title": "Graph Monitor",
      "view.hint": "选择 workflow 并运行，节点会随执行过程逐个点亮。点击任意节点查看它执行了什么。拖动平移画布，Ctrl+滚轮缩放。",
      "run.placeholder": "输入内容并运行…",
      "run": "运行",
      "run.started": "graph workflow starts",
      "run.emptyInput": "（空输入）",
      "status.running": "运行中",
      "status.completed": "已完成",
      "status.failed": "失败",
      "status.blocked": "已拦截",
      "status.pending": "等待",
      "status.idle": "空闲",
      "status.text": "graph · {node}",
      "route.text": "route → {target}",
      "graph.ended": "graph workflow ends",
      "detail.node": "节点执行详情",
      "detail.input": "输入",
      "detail.output": "输出",
      "detail.duration": "耗时",
      "detail.status": "状态",
      "detail.error": "错误",
      "detail.runInput": "运行输入",
      "detail.finalOutput": "最终输出",
      "detail.notExecuted": "该节点尚未执行。",
      "detail.loading": "加载中…",
      "detail.branch": "分支",
      "detail.state": "State",
      "detail.messages": "messages",
      "detail.data": "data",
      "history.title": "运行历史",
      "history.empty": "还没有运行记录。",
      "noWorkflow": "没有可用 workflow。",
      "settings.title": "Graph Monitor",
      "settings.desc": "定义你自己的 GRAPH workflows（LangGraph 风格：节点 + 边 + 条件路由 + 并行分支 + 结构化 State），运行并实时可视化每一步。",
      "settings.new": "新建 workflow",
      "settings.edit": "编辑",
      "settings.delete": "删除",
      "settings.save": "保存",
      "settings.cancel": "取消",
      "settings.validate": "校验",
      "settings.run": "运行",
      "settings.valid": "校验通过 ✓",
      "settings.saved": "已保存 ✓",
      "settings.deleted": "已删除",
      "settings.invalid": "校验失败：",
      "settings.jsonHint": "JSON 格式：{ id, name, description, entry, stateSchema?, nodes: [{id, kind, label, description, reads?, writesTo?, handler?, code?（fn 自定义代码）, tool?, arguments?（tool 节点）}], edges: [{src, dst, label?, conditional?, router?}] }",
      "settings.catalog.title": "节点类型 / 处理器 / 路由",
      "settings.template": "模板",
      "settings.builtin": "内置",
      "settings.custom": "自定义",
      "settings.openMonitor": "打开监视器",
      "settings.detail": "点击「编辑」修改 JSON；保存后立即生效并持久化到 ~/.dsh/graph-monitor/workflows。",
      "zoom.in": "放大",
      "zoom.out": "缩小",
      "zoom.reset": "重置缩放",
    };
    var en = {
      "nav": "Graph Monitor",
      "view.title": "Graph Monitor",
      "view.hint": "Pick a workflow and run it — nodes light up as execution flows through. Click any node to see what it executed. Drag to pan, Ctrl+wheel to zoom.",
      "run.placeholder": "Input to run…",
      "run": "Run",
      "run.started": "graph workflow starts",
      "run.emptyInput": "(empty input)",
      "status.running": "running",
      "status.completed": "completed",
      "status.failed": "failed",
      "status.blocked": "blocked",
      "status.pending": "pending",
      "status.idle": "idle",
      "status.text": "graph · {node}",
      "route.text": "route → {target}",
      "graph.ended": "graph workflow ends",
      "detail.node": "Node execution detail",
      "detail.input": "Input",
      "detail.output": "Output",
      "detail.duration": "Duration",
      "detail.status": "Status",
      "detail.error": "Error",
      "detail.runInput": "Run input",
      "detail.finalOutput": "Final output",
      "detail.notExecuted": "This node has not executed yet.",
      "detail.loading": "Loading…",
      "detail.branch": "branch",
      "detail.state": "State",
      "detail.messages": "messages",
      "detail.data": "data",
      "history.title": "Run history",
      "history.empty": "No runs yet.",
      "noWorkflow": "No workflows available.",
      "settings.title": "Graph Monitor",
      "settings.desc": "Define your own GRAPH workflows (LangGraph-style nodes + edges + conditional routing + parallel branches + structured State), run them, and watch every step execute live.",
      "settings.new": "New workflow",
      "settings.edit": "Edit",
      "settings.delete": "Delete",
      "settings.save": "Save",
      "settings.cancel": "Cancel",
      "settings.validate": "Validate",
      "settings.run": "Run",
      "settings.valid": "Valid ✓",
      "settings.saved": "Saved ✓",
      "settings.deleted": "Deleted",
      "settings.invalid": "Invalid:",
      "settings.jsonHint": "JSON shape: { id, name, description, entry, stateSchema?, nodes: [{id, kind, label, description, reads?, writesTo?, handler?, code? (fn custom code), tool?, arguments? (tool node)}], edges: [{src, dst, label?, conditional?, router?}] }",
      "settings.catalog.title": "Node kinds / handlers / routers",
      "settings.template": "Template",
      "settings.builtin": "builtin",
      "settings.custom": "custom",
      "settings.openMonitor": "Open monitor",
      "settings.detail": "Edit the JSON, save, and it takes effect immediately, persisted to ~/.dsh/graph-monitor/workflows.",
      "zoom.in": "Zoom in",
      "zoom.out": "Zoom out",
      "zoom.reset": "Reset zoom",
    };

    // ------------------------------------------------------------------
    // Shared helpers
    // ------------------------------------------------------------------
    function gmFetch(path, init) {
      return fetch(path, init).then(function (r) {
        return r.json().catch(function () { return {}; });
      });
    }

    var wfCache = null;
    function getWorkflows() {
      if (wfCache !== null) return Promise.resolve(wfCache);
      return gmFetch("/graph-monitor/workflows").then(function (resp) {
        wfCache = (resp.workflows || []).slice();
        return wfCache;
      }).catch(function () { return []; });
    }

    function flash(selector, cls, ms) {
      document.querySelectorAll(selector).forEach(function (el) {
        el.classList.add(cls);
        setTimeout(function () { el.classList.remove(cls); }, ms);
      });
    }

    function statusText(t, run, statusLine) {
      if (run === null) return t("status.idle");
      if (statusLine !== null && statusLine !== "") return statusLine;
      if (run.status === "running") return t("status.running");
      if (run.status === "failed") return t("status.failed");
      if (run.status === "blocked") return t("status.blocked");
      return t("status.completed");
    }

    // Build a status summary for a node across all branches.
    // Returns { status, branches: [{branchId, status, record}] }
    function nodeStatusOf(run, nodeId) {
      if (run === null || run === void 0) return { status: "pending", branches: [] };
      var branches = [];
      for (var key in run.nodes) {
        var idx = key.indexOf(":");
        var id = idx >= 0 ? key.slice(0, idx) : key;
        var branchId = idx >= 0 ? key.slice(idx + 1) : "root";
        if (id === nodeId) {
          var rec = run.nodes[key];
          var st = typeof rec === "string" ? rec : rec.status;
          branches.push({ branchId: branchId, status: st, record: rec });
        }
      }
      if (branches.length === 0) return { status: "pending", branches: [] };
      var status = branches.some(function (b) { return b.status === "running"; }) ? "running"
        : branches.some(function (b) { return b.status === "failed"; }) ? "failed"
        : branches.every(function (b) { return b.status === "completed"; }) ? "completed"
        : "pending";
      return { status: status, branches: branches };
    }

    // Layered layout — works for sequential and parallel topologies.
    function graphLayout(workflow) {
      var names = ["START"].concat(workflow.nodes.map(function (n) { return n.id; }), ["END"]);
      var layer = { START: 0 };
      for (var pass = 0; pass < names.length; pass++) {
        workflow.edges.forEach(function (e) {
          var src = layer[e.src] != null ? layer[e.src] : 0;
          layer[e.dst] = Math.max(layer[e.dst] != null ? layer[e.dst] : 0, src + 1);
        });
      }
      var cols = [];
      names.forEach(function (n) {
        if (layer[n] == null) layer[n] = 0;
        (cols[layer[n]] = cols[layer[n]] || []).push(n);
      });
      return { layer: layer, cols: cols.filter(function (c) { return c && c.length; }) };
    }

    function GraphCanvas(props) {
      var workflow = props.workflow, run = props.run, onNode = props.onNode, selected = props.selected, compact = props.compact, zoom = props.zoom != null ? props.zoom : 1;
      var h = React.createElement;
      if (workflow === null || workflow === void 0) return h("div", { className: "gmEmpty" }, "—");
      var layout = graphLayout(workflow);
      var W = compact ? 118 : 212, H = compact ? 40 : 66, GX = compact ? 46 : 96, GY = compact ? 16 : 26, PAD = compact ? 10 : 18;
      var height = Math.max.apply(Math, layout.cols.map(function (c) { return c.length * (H + GY) - GY; })) + PAD * 2;
      var width = layout.cols.length * (W + GX) - GX + PAD * 2;
      var pos = {};
      layout.cols.forEach(function (col, ci) {
        var colH = col.length * (H + GY) - GY;
        col.forEach(function (n, ri) {
          pos[n] = { x: PAD + ci * (W + GX), y: PAD + (height - PAD * 2 - colH) / 2 + ri * (H + GY) };
        });
      });
      var kinds = {};
      workflow.nodes.forEach(function (n) { kinds[n.id] = n.kind; });

      var edgeEls = workflow.edges.map(function (e) {
        var a = pos[e.src], b = pos[e.dst];
        if (a === void 0 || b === void 0) return null;
        var x1 = a.x + (e.src === "START" ? W / 2 + (compact ? 20 : 34) : W), y1 = a.y + H / 2;
        var x2 = b.x + (e.dst === "END" ? W / 2 - (compact ? 20 : 34) : 0), y2 = b.y + H / 2;
        var mx = (x1 + x2) / 2;
        var dash = e.conditional === true ? " gmEdgeDash" : "";
        var label = e.label && e.label !== "" ? e.label : "";
        var mid = { x: (x1 + x2) / 2, y: Math.min(y1, y2) - 6 };
        return h("g", { key: "e-" + e.src + "-" + e.dst },
          h("path", {
            className: "gmEdge" + dash,
            "data-gm-edge": e.src + "-" + e.dst,
            d: "M" + x1 + " " + y1 + " C" + mx + " " + y1 + " " + mx + " " + y2 + " " + x2 + " " + y2,
            markerEnd: "url(#gmArr)"
          }),
          label !== "" ? h("text", { className: "gmEdgeLabel", x: mid.x, y: mid.y, textAnchor: "middle" }, label) : null
        );
      });

      var nodeEls = ["START"].concat(workflow.nodes.map(function (n) { return n.id; }), ["END"]).map(function (n) {
        var p = pos[n];
        if (p === void 0) return null;
        var summary = nodeStatusOf(run, n);
        var status = summary.status;
        var isTerminal = n === "START" || n === "END";
        var inner;
        if (isTerminal) {
          inner = [
            h("rect", { key: "r", className: "gmNodeRect gmStartEnd", x: p.x + W / 2 - 30, y: p.y + H / 2 - 14, width: 60, height: 28, rx: 14 }),
            h("text", { key: "t", className: "gmStartEndText", x: p.x + W / 2, y: p.y + H / 2 + 4.5, textAnchor: "middle" }, n)
          ];
        } else {
          var node = workflow.nodes.find(function (x) { return x.id === n; });
          var sub = kindSub(node.kind);
          inner = [
            h("rect", { key: "r", className: "gmNodeRect", x: p.x, y: p.y, width: W, height: H, rx: 10 }),
            h("text", { key: "t", className: "gmNodeText", x: p.x + 14, y: p.y + (sub !== "" ? 26 : H / 2 + 5) }, node.label || n),
            sub !== "" ? h("text", { key: "s", className: "gmNodeSub", x: p.x + 14, y: p.y + (compact ? 33 : 45) }, sub) : null
          ];
        }
        var attrs = { "data-gm-node": n };
        if (!isTerminal) attrs["data-kind"] = kinds[n];
        attrs["data-status"] = status;
        attrs.className = "gmNode" + (onNode ? " gmNodeWrap" : "") + (selected === n ? " gmNodeSel" : "");
        attrs.key = "n-" + n;
        if (onNode) attrs.onClick = function () { onNode(n); };
        return h("g", attrs, inner);
      });

      return h("div", { className: "gmCanvas" },
        h("div", { style: { width: (width * zoom) + "px", height: (height * zoom) + "px", position: "relative", overflow: "visible" } },
          h("svg", { className: "gmSvg", viewBox: "0 0 " + width + " " + height, width: width, height: height, style: { transform: "scale(" + zoom + ")", transformOrigin: "0 0", position: "absolute", top: 0, left: 0 }, role: "img" },
            h("defs", null,
              h("marker", { id: "gmArr", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" },
                h("path", { d: "M0 0 L10 5 L0 10 z", className: "gmArrow" }))
            ),
            edgeEls,
            nodeEls
          )
        )
      );
    }

    function kindSub(kind) {
      switch (kind) {
        case "llm": return "small model";
        case "agent": return "THE loop, as a node";
        case "tool": return "local read / write";
        case "fn": return "fn handler";
        case "echo": return "pass-through";
        case "sleep": return "pause";
        case "parallel": return "fan out";
        case "merge": return "join";
        case "gate": return "condition gate";
        case "switch": return "multi-way branch";
        case "subgraph": return "sub-workflow";
        case "loop": return "iterate";
        case "retry": return "recover";
        case "timeout": return "budget";
        default: return "";
      }
    }

    // ------------------------------------------------------------------
    // Conversation view — the main monitor
    // ------------------------------------------------------------------
    function GraphMonitorView(props) {
      var h = React.createElement;
      var t = props.t, sessionId = props.sessionId, sessions = props.sessions;
      var currentSession = function () {
        if (sessions && sessions.list && sessions.list.getSnapshot) return sessions.list.getSnapshot().current;
        return void 0;
      };
      var state = React.useState({ workflows: [], catalog: null, loaded: false });
      var workflows = state[0].workflows, catalog = state[0].catalog, loaded = state[0].loaded;
      var setState = state[1];
      var selectedRef = React.useState(null);
      var selectedId = selectedRef[0], setSelectedId = selectedRef[1];
      var selectedIdRef = React.useRef(selectedId);
      selectedIdRef.current = selectedId;
      var inputRef = React.useState("");
      var runInput = inputRef[0], setRunInput = inputRef[1];
      var runsLatest = React.useRef({});
      var runsState = React.useState({});
      var runs = runsState[0], setRuns = runsState[1];
      var cursorRef = React.useRef(0);
      var statusLineRef = React.useState(null);
      var statusLine = statusLineRef[0], setStatusLine = statusLineRef[1];
      var activeRef = React.useState(null);
      var activeId = activeRef[0], setActiveId = activeRef[1];
      var detailRef = React.useState(null);
      var detail = detailRef[0], setDetail = detailRef[1];
      var detailBranchRef = React.useState(null);
      var detailBranch = detailBranchRef[0], setDetailBranch = detailBranchRef[1];
      var busyRef = React.useState(false);
      var busy = busyRef[0], setBusy = busyRef[1];
      var flashQueue = React.useRef([]);
      var playing = React.useRef(false);
      var mounted = React.useRef(true);
      var detailPendingRef = React.useRef(0);
      var zoomState = React.useState(1);
      var zoom = zoomState[0], setZoom = zoomState[1];
      var wheelRef = React.useRef(null);
      var dragRef = React.useRef(null);
      var suppressClickRef = React.useRef(false);
      React.useEffect(function () {
        var el = wheelRef.current;
        if (el === null) return;
        var handler = function (e) {
          if (!e.ctrlKey) return;
          e.preventDefault();
          e.stopPropagation();
          var delta = e.deltaY > 0 ? -0.1 : 0.1;
          setZoom(function (z) { return Math.max(0.3, Math.min(3, +(z + delta).toFixed(2))); });
        };
        el.addEventListener("wheel", handler, { passive: false });
        var onDown = function (e) {
          if (e.button !== 0) return;
          suppressClickRef.current = false;
          if (e.target.closest && e.target.closest(".gmTopRight")) return;
          var canvas = el.querySelector(".gmCanvas");
          if (canvas === null) return;
          dragRef.current = { x: e.clientX, y: e.clientY, sl: canvas.scrollLeft, st: canvas.scrollTop, moved: false, el: canvas };
          canvas.classList.add("gmGrabbing");
          var onMove = function (ev) {
            var d = dragRef.current;
            if (d === null) return;
            var dx = ev.clientX - d.x, dy = ev.clientY - d.y;
            if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
            if (d.moved) {
              d.el.scrollLeft = d.sl - dx;
              d.el.scrollTop = d.st - dy;
              ev.preventDefault();
            }
          };
          var onUp = function () {
            var d = dragRef.current;
            dragRef.current = null;
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            if (d !== null) {
              d.el.classList.remove("gmGrabbing");
              if (d.moved) suppressClickRef.current = true;
            }
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        };
        el.addEventListener("mousedown", onDown);
        return function () {
          el.removeEventListener("wheel", handler);
          el.removeEventListener("mousedown", onDown);
        };
      }, []);

      // Auto-center the graph on first render and whenever the workflow or zoom changes.
      React.useEffect(function () {
        var root = wheelRef.current;
        if (root === null) return;
        var timer = setTimeout(function () {
          var canvas = root.querySelector(".gmCanvas");
          var svg = root.querySelector(".gmSvg");
          if (canvas === null || svg === null) return;
          var width = svg.width.baseVal ? svg.width.baseVal.value : svg.clientWidth;
          var height = svg.height.baseVal ? svg.height.baseVal.value : svg.clientHeight;
          var actualW = width * zoom;
          var actualH = height * zoom;
          var sl = Math.max(0, (actualW - canvas.clientWidth) / 2);
          var st = Math.max(0, (actualH - canvas.clientHeight) / 2);
          canvas.scrollLeft = sl;
          canvas.scrollTop = st;
        }, 60);
        return function () { clearTimeout(timer); };
      }, [workflow && workflow.id, zoom]);

      var reloadWorkflows = React.useCallback(function (preferId) {
        return gmFetch("/graph-monitor/workflows").then(function (resp) {
          if (!mounted.current) return;
          var list = resp.workflows || [];
          wfCache = list.slice();
          setState(function (prev) {
            return { workflows: list, catalog: resp.catalog || prev.catalog, loaded: true };
          });
          setSelectedId(function (prev) {
            if (preferId != null && list.some(function (w) { return w.id === preferId; })) return preferId;
            if (prev != null && list.some(function (w) { return w.id === prev; })) return prev;
            return list.length > 0 ? list[0].id : null;
          });
        }).catch(function () {
          if (!mounted.current) return;
          setState({ workflows: [], catalog: null, loaded: true });
        });
      }, []);

      React.useEffect(function () {
        mounted.current = true;
        reloadWorkflows();
        var onFocus = function () { reloadWorkflows(); };
        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onFocus);
        return function () {
          mounted.current = false;
          window.removeEventListener("focus", onFocus);
          document.removeEventListener("visibilitychange", onFocus);
        };
      }, [reloadWorkflows]);

      var playNext = React.useCallback(function () {
        var q = flashQueue.current;
        if (q.length === 0) { playing.current = false; return; }
        playing.current = true;
        var item = q.shift();
        if (item.sel) flash(item.sel, item.cls || "hot", 1000);
        if (item.text != null) setStatusLine(item.text);
        setTimeout(playNext, 380);
      }, []);

      var applyEvents = React.useCallback(function (events) {
        var current = runsLatest.current;
        var next = Object.assign({}, current);
        var lastRunId = null;
        events.forEach(function (ev) {
          var run = next[ev.runId];
          var replay = run !== void 0 && run.lastSeq !== void 0 && ev.seq <= run.lastSeq;
          if (run === void 0) {
            var existing = current[ev.runId];
            run = {
              runId: ev.runId,
              workflowId: ev.workflowId || (existing ? existing.workflowId : ev.runId),
              workflowName: ev.workflowName || (existing ? existing.workflowName : ev.runId),
              input: ev.input != null ? ev.input : (existing ? existing.input : ""),
              status: "pending",
              nodes: existing ? Object.assign({}, existing.nodes) : {},
              current: existing ? existing.current : null,
              lastRoute: existing ? existing.lastRoute : null,
              finalOutput: existing ? existing.finalOutput : void 0,
              state: existing ? existing.state : void 0,
              graph: existing ? existing.graph : void 0
            };
            next[ev.runId] = run;
          }
          run.lastSeq = ev.seq;
          switch (ev.type) {
            case "graph/start":
              run.status = "running";
              if (ev.input != null) run.input = ev.input;
              if (ev.state !== void 0) run.state = ev.state;
              if (!replay) flashQueue.current.push({ sel: '[data-gm-node="START"]', cls: "hot", text: t("run.started") });
              break;
            case "graph/node-start":
              run.current = ev.node;
              var startKey = ev.branchId != null && ev.branchId !== "root" ? ev.node + ":" + ev.branchId : ev.node;
              run.nodes[startKey] = "running";
              if (!replay) flashQueue.current.push({ sel: null, text: t("status.text", { node: ev.nodeLabel || ev.node }) });
              break;
            case "graph/node-end":
              var endKey = ev.branchId != null && ev.branchId !== "root" ? ev.node + ":" + ev.branchId : ev.node;
              run.nodes[endKey] = ev.status;
              if (ev.state !== void 0) run.state = ev.state;
              if (!replay) flashQueue.current.push({ sel: '[data-gm-node="' + ev.node + '"]', cls: "hot" });
              break;
            case "graph/route":
              run.lastRoute = { router: ev.router, target: ev.target, branchId: ev.branchId, parallel: ev.parallel };
              if (!replay) {
                flashQueue.current.push({ sel: '[data-gm-edge="' + ev.router + "-" + ev.target + '"]', cls: "live" });
                if (ev.target !== "END") flashQueue.current.push({ sel: '[data-gm-node="' + ev.target + '"]', cls: "hot" });
                flashQueue.current.push({ sel: null, text: t("route.text", { target: ev.target }) });
              }
              break;
            case "graph/merge":
              run.lastRoute = { node: ev.node, branchId: ev.branchId };
              if (!replay) {
                flashQueue.current.push({ sel: '[data-gm-node="' + ev.node + '"]', cls: "hot" });
                flashQueue.current.push({ sel: null, text: t("status.text", { node: ev.node }) });
              }
              break;
            case "graph/gate":
              run.lastRoute = { node: ev.node, passed: ev.passed };
              if (!replay) {
                flashQueue.current.push({ sel: '[data-gm-node="' + ev.node + '"]', cls: "hot" });
                flashQueue.current.push({ sel: null, text: t("status.text", { node: (ev.nodeLabel || ev.node) + (ev.passed ? " ✓" : " ⊘") }) });
              }
              break;
            case "graph/skip":
              if (!replay) {
                flashQueue.current.push({ sel: '[data-gm-node="' + ev.node + '"]', cls: "hot" });
                flashQueue.current.push({ sel: null, text: t("status.text", { node: ev.nodeLabel || ev.node }) });
              }
              break;
            case "graph/mutate":
              if (ev.graph !== void 0) run.graph = ev.graph;
              if (!replay) {
                flashQueue.current.push({ sel: null, text: (ev.ok ? "↳ graph mutated" : "↳ mutation rejected") + (ev.errors && ev.errors.length ? " (" + ev.errors.join("; ") + ")" : "") });
              }
              break;
            case "graph/end":
              run.status = ev.status;
              run.finalOutput = ev.output;
              if (ev.state !== void 0) run.state = ev.state;
              if (!replay) flashQueue.current.push({ sel: '[data-gm-node="END"]', cls: "hot", text: t("graph.ended") });
              break;
          }
          lastRunId = run.runId;
        });
        runsLatest.current = next;
        setRuns(next);
        if (lastRunId !== null && next[lastRunId] !== void 0 && next[lastRunId].workflowId === selectedIdRef.current) setActiveId(lastRunId);
        if (!playing.current) playNext();
      }, [t, playNext]);

      React.useEffect(function () {
        var timer = null;
        var poll = function () {
          gmFetch("/graph-monitor/state?cursor=" + cursorRef.current).then(function (resp) {
            if (!mounted.current) return;
            var events = resp.events || [];
            cursorRef.current = resp.cursor != null ? resp.cursor : cursorRef.current;
            var wfChange = null;
            var runEvents = [];
            events.forEach(function (ev) {
              if (ev.type === "workflow/changed") { wfChange = ev; return; }
              runEvents.push(ev);
            });
            try {
              if (runEvents.length > 0) applyEvents(runEvents);
            } catch (err) {}
            if (wfChange !== null) {
              wfCache = null;
              reloadWorkflows(wfChange.change === "saved" ? wfChange.workflowId : null);
            }
            var anyRunning = Object.keys(runsLatest.current).some(function (k) { return runsLatest.current[k].status === "running"; });
            schedule(anyRunning ? 420 : 1600);
          }).catch(function () {
            if (mounted.current) schedule(2000);
          });
        };
        var schedule = function (ms) {
          if (!mounted.current) return;
          timer = setTimeout(function () { timer = null; poll(); }, ms);
        };
        schedule(600);
        return function () {
          mounted.current = false;
          if (timer !== null) clearTimeout(timer);
        };
      }, [applyEvents, reloadWorkflows]);

      var fetchRun = React.useCallback(function (runId) {
        detailPendingRef.current = 0;
        gmFetch("/graph-monitor/runs/" + encodeURIComponent(runId)).then(function (resp) {
          if (!mounted.current || resp.run === void 0) return;
          setDetail(function (prev) {
            if (prev === null || prev.kind !== "node" || prev.runId !== runId) return prev;
            return Object.assign({}, prev, { run: resp.run });
          });
        });
      }, []);

      var startRun = React.useCallback(function () {
        if (selectedId === null || busy) return;
        setBusy(true);
        var sid = sessionId || currentSession();
        gmFetch("/graph-monitor/workflows/" + encodeURIComponent(selectedId) + "/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: runInput, sessionId: sid })
        }).then(function (resp) {
          if (resp.runId != null) {
            var seed = {
              runId: resp.runId,
              workflowId: selectedId,
              workflowName: (workflows.find(function (w) { return w.id === selectedId; }) || {}).name || selectedId,
              input: runInput,
              status: "running",
              nodes: {},
              current: null,
              lastRoute: null,
              lastSeq: -1
            };
            runsLatest.current = Object.assign({}, runsLatest.current);
            if (runsLatest.current[resp.runId] === void 0) runsLatest.current[resp.runId] = seed;
            setRuns(runsLatest.current);
            setActiveId(resp.runId);
          }
        }).finally(function () { setBusy(false); });
      }, [selectedId, runInput, busy, sessionId, workflows]);

      var selectNode = React.useCallback(function (nodeId) {
        if (suppressClickRef.current) { suppressClickRef.current = false; return; }
        var run = activeId !== null ? runsLatest.current[activeId] : null;
        detailPendingRef.current++;
        setDetail({ kind: "node", runId: activeId, node: nodeId, run: run });
        setDetailBranch(null);
        if (activeId === null) { detailPendingRef.current--; return; }
        gmFetch("/graph-monitor/runs/" + encodeURIComponent(activeId)).then(function (resp) {
          if (!mounted.current || resp.run === void 0) return;
          setDetail(function (prev) {
            if (prev === null || prev.kind !== "node" || prev.runId !== activeId) return prev;
            return Object.assign({}, prev, { run: resp.run });
          });
        }).finally(function () { detailPendingRef.current--; });
      }, [activeId]);

      var activeRun = activeId !== null ? runs[activeId] || null : null;
      if (activeRun !== null && activeRun.workflowId !== selectedId) activeRun = null;
      var workflow = workflows.find(function (w) { return w.id === selectedId; }) || null;
      // During a run, the graph may mutate (agent-driven incremental edits);
      // render the live run graph when available, otherwise the static workflow.
      var effectiveWorkflow = activeRun !== null && activeRun.graph !== void 0 ? activeRun.graph : workflow;

      var statusDotCls = activeRun === null ? "" : activeRun.status === "running" ? "running" : activeRun.status === "failed" ? "failed" : activeRun.status === "blocked" ? "blocked" : "";
      var statusLabel = statusText(t, activeRun, statusLine);

      function renderStateTable(state) {
        if (state === void 0 || state === null) return null;
        if (typeof state === "string") {
          return h("pre", { className: "gmCode" }, state);
        }
        var rows = [];
        if (Array.isArray(state.messages)) {
          rows.push(h("tr", { key: "messages" }, h("th", null, t("detail.messages")), h("td", null, h("pre", { className: "gmCode" }, JSON.stringify(state.messages, null, 2)))));
        }
        if (state.data !== void 0 && state.data !== null && Object.keys(state.data).length > 0) {
          rows.push(h("tr", { key: "data" }, h("th", null, t("detail.data")), h("td", null, h("pre", { className: "gmCode" }, JSON.stringify(state.data, null, 2)))));
        }
        if (state.output !== void 0) {
          rows.push(h("tr", { key: "output" }, h("th", null, t("detail.output")), h("td", null, h("pre", { className: "gmCode" }, String(state.output)))));
        }
        if (rows.length === 0) return null;
        return h("table", { className: "gmStateTable" }, h("tbody", null, rows));
      }

      var inspector;
      if (detail !== null && detail.kind === "node") {
        var nodeRun = detail.run || null;
        var summary = nodeRun !== null ? nodeStatusOf(nodeRun, detail.node) : { status: "pending", branches: [] };
        var nodeMeta = effectiveWorkflow !== null ? effectiveWorkflow.nodes.find(function (n) { return n.id === detail.node; }) : void 0;
        var pickedBranch = detailBranch;
        if (pickedBranch === null && summary.branches.length > 0) pickedBranch = summary.branches[0].branchId;
        var picked = summary.branches.find(function (b) { return b.branchId === pickedBranch; });
        var rec = picked ? (typeof picked.record === "string" ? { status: picked.record } : picked.record) : void 0;
        var branchTabs = summary.branches.length > 1 ? h("div", { className: "gmBranchTabs" }, summary.branches.map(function (b) {
          return h("button", {
            key: b.branchId,
            className: "gmBranchTab" + (b.branchId === pickedBranch ? " active" : ""),
            onClick: function () { setDetailBranch(b.branchId); }
          }, t("detail.branch") + " " + b.branchId);
        })) : null;
        inspector = h("div", { className: "gmDetail", "data-gm-detail": detail.node },
          h("div", { className: "gmDetailTitle" }, t("detail.node") + " — " + (nodeMeta ? nodeMeta.label : detail.node) + (nodeMeta ? " (" + nodeMeta.kind + ")" : "")),
          summary.status === "pending" && summary.branches.length === 0
            ? h("div", { className: "gmDetailVal" }, detailPendingRef.current > 0 ? t("detail.loading") : t("detail.notExecuted"))
            : [
                h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.status")), h("span", { className: "gmDetailVal" }, t("status." + summary.status) + (summary.branches.length > 1 ? " (" + summary.branches.length + " branches)" : ""))),
                branchTabs,
                rec !== void 0 && rec !== null
                  ? [
                      rec.durationMs !== void 0 ? h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.duration")), h("span", { className: "gmDetailVal" }, rec.durationMs + " ms")) : null,
                      rec.input !== void 0 ? h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.input")), h("div", { className: "gmDetailVal" }, h("pre", { className: "gmCode" }, String(rec.input)))) : null,
                      rec.output !== void 0 ? h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.output")), h("div", { className: "gmDetailVal" }, h("pre", { className: "gmCode" }, String(rec.output)))) : null,
                      rec.error !== void 0 ? h("div", { className: "gmError" }, t("detail.error") + ": " + rec.error) : null,
                      h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.state"))),
                      renderStateTable(rec.state)
                    ]
                  : null
              ]
        );
      } else if (activeRun !== null) {
        inspector = h("div", { className: "gmDetail" },
          h("div", { className: "gmDetailTitle" }, activeRun.workflowName),
          h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.status")), h("span", { className: "gmDetailVal" }, t("status." + activeRun.status))),
          h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.runInput")), h("div", { className: "gmDetailVal" }, h("pre", { className: "gmCode" }, String(activeRun.input || t("run.emptyInput"))))),
          activeRun.finalOutput !== void 0 ? h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.finalOutput")), h("div", { className: "gmDetailVal" }, h("pre", { className: "gmCode" }, String(activeRun.finalOutput)))) : null,
          activeRun.state !== void 0 ? [h("div", { className: "gmDetailRow" }, h("span", { className: "gmDetailKey" }, t("detail.state"))), renderStateTable(activeRun.state)] : null
        );
      } else {
        inspector = null;
      }

      var historyRows = Object.keys(runs).slice(-12).reverse().map(function (runId) {
        var r = runs[runId];
        return h("div", {
          key: runId,
          className: "gmHistoryRow" + (runId === activeId ? " active" : ""),
          onClick: function () {
            if (r.workflowId !== selectedId) setSelectedId(r.workflowId);
            setActiveId(runId);
            setDetail(null);
            setDetailBranch(null);
            setStatusLine(null);
            fetchRun(runId);
          }
        },
          h("span", { className: "gmDot " + (r.status === "running" ? "running" : r.status === "failed" ? "failed" : r.status === "blocked" ? "blocked" : "completed") }),
          h("span", { style: { flex: "1", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, r.workflowName),
          h("span", { style: { flex: "none", color: "var(--dsw-alias-label-tertiary,#787671)" } }, t("status." + r.status))
        );
      });

      return h("div", { className: "gmRoot", "data-graph-monitor-view": true },
        h("div", { className: "gmToolbar" },
          h("select", {
            className: "gmSelect",
            value: selectedId || "",
            disabled: busy,
            onChange: function (e) {
              var id = e.target.value;
              setSelectedId(id);
              var latest = null;
              var keys = Object.keys(runsLatest.current);
              for (var i = keys.length - 1; i >= 0; i--) {
                if (runsLatest.current[keys[i]].workflowId === id) { latest = keys[i]; break; }
              }
              setActiveId(latest);
              setDetail(null);
              setDetailBranch(null);
              setStatusLine(null);
            }
          }, workflows.map(function (w) { return h("option", { key: w.id, value: w.id }, w.name); })),
          h("input", {
            className: "gmInput",
            type: "text",
            value: runInput,
            placeholder: t("run.placeholder"),
            onChange: function (e) { setRunInput(e.target.value); },
            onKeyDown: function (e) { if (e.key === "Enter") startRun(); }
          }),
          h("button", { className: "gmRun", disabled: busy || selectedId === null, onClick: startRun },
            busy ? "…" : t("run"))
        ),
        h(RunStatusCard, { run: activeRun, workflow: workflow, t: t }),
        h("div", { className: "gmBody", ref: wheelRef },
          h("div", { className: "gmTopRight" },
            h("div", { className: "gmZoomBar" },
              h("button", { className: "gmZoomBtn", title: t("zoom.in"), onClick: function () { setZoom(function (z) { return Math.min(3, +(z + 0.2).toFixed(2)); }); } }, "+"),
              h("span", { className: "gmZoomLabel" }, Math.round(zoom * 100) + "%"),
              h("button", { className: "gmZoomBtn", title: t("zoom.out"), onClick: function () { setZoom(function (z) { return Math.max(0.3, +(z - 0.2).toFixed(2)); }); } }, "\u2212"),
              h("button", { className: "gmZoomBtn", title: t("zoom.reset"), onClick: function () { setZoom(1); } }, "\u21BA")
            ),
            h("span", { className: "gmStatus" },
              h("span", { className: "gmLiveDot " + statusDotCls }),
              h("span", { className: "gmStatusText" }, statusLabel))
          ),
          GraphCanvas({ workflow: effectiveWorkflow, run: activeRun, onNode: selectNode, selected: detail !== null && detail.kind === "node" ? detail.node : null, compact: false, zoom: zoom })
        ),
        inspector,
        h("div", { className: "gmHint" }, t("view.hint")),
        h("div", { className: "gmHistory" },
          h("div", { className: "gmHistoryTitle" }, t("history.title")),
          historyRows.length > 0 ? historyRows : h("div", { className: "gmDetailVal" }, t("history.empty"))
        )
      );
    }

    // ------------------------------------------------------------------
    // Run status card shown inside the Graph Monitor tab.
    // ------------------------------------------------------------------
    function RunStatusCard(props) {
      var h = React.createElement;
      var run = props.run, workflow = props.workflow, t = props.t;
      if (run === null || run === void 0) return null;
      var nodeRows = workflow === null || workflow === void 0 ? [] : workflow.nodes.map(function (n) {
        var st = "pending";
        Object.keys(run.nodes || {}).forEach(function (k) {
          if (k === n.id || k.startsWith(n.id + ":")) st = run.nodes[k].status;
        });
        var dot = st === "running" ? "running" : st === "failed" ? "failed" : "completed";
        return h("div", { key: n.id, style: { display: "flex", alignItems: "center", gap: "6px", padding: "1px 0" } },
          h("span", { className: "gmDot " + (st === "pending" ? "" : dot) }),
          h("span", { style: { flex: "1", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, n.label || n.id),
          h("span", { className: "gmRunStatus " + st }, t("status." + st))
        );
      });
      var finalOutput = run.finalOutput !== void 0 ? run.finalOutput : (run.state && run.state.output);
      return h("div", { className: "gmRunCard", "data-graph-monitor-view-run": true, "data-run-status": run.status },
        h("div", { className: "gmRunHead" },
          h("span", { className: "gmDot " + (run.status === "running" ? "running" : run.status === "failed" ? "failed" : run.status === "blocked" ? "blocked" : "completed") }),
          h("span", { className: "gmRunName" }, run.workflowName || run.workflowId),
          h("span", { className: "gmRunStatus " + run.status }, t("status." + run.status))
        ),
        nodeRows.length > 0 ? h("div", { style: { padding: "0 10px" } }, nodeRows) : null,
        finalOutput !== void 0 && finalOutput !== null
          ? h("div", { style: { padding: "0 10px 8px" } }, h("pre", { className: "gmCode" }, String(finalOutput)))
          : null
      );
    }

    // ------------------------------------------------------------------
    // Chat node — compact run card.
    // ------------------------------------------------------------------
    function GraphRunPanel(props) {
      var h = React.createElement;
      var node = props.node, t = props.t;
      var runId = node.data.runId;
      var recRef = React.useState(null);
      var rec = recRef[0], setRec = recRef[1];
      var wfRef = React.useState(null);
      var workflow = wfRef[0], setWorkflow = wfRef[1];
      var mounted = React.useRef(true);

      React.useEffect(function () {
        getWorkflows().then(function (list) {
          if (!mounted.current) return;
          setWorkflow(list.find(function (w) { return w.id === node.data.workflowId; }) || null);
        });
      }, [node.data.workflowId]);

      var load = React.useCallback(function () {
        gmFetch("/graph-monitor/runs/" + encodeURIComponent(runId)).then(function (resp) {
          if (!mounted.current) return;
          var run = resp.run;
          if (run === void 0) return;
          setRec(run);
          if (run.status === "running") {
            setTimeout(load, 450);
          }
        }).catch(function () {});
      }, [runId]);

      React.useEffect(function () {
        mounted.current = true;
        load();
        return function () { mounted.current = false; };
      }, [load]);

      var runState = rec === null
        ? { status: node.data.status, nodes: {} }
        : { status: rec.status, nodes: Object.keys(rec.nodes).reduce(function (acc, key) { var idx = key.indexOf(":"); var id = idx >= 0 ? key.slice(0, idx) : key; acc[id] = rec.nodes[key].status; return acc; }, {}) };

      var nodeRows = workflow === null ? [] : workflow.nodes.map(function (n) {
        var st = runState.nodes[n.id] || "pending";
        var dot = st === "running" ? "running" : st === "failed" ? "failed" : "completed";
        return h("div", { key: n.id, style: { display: "flex", alignItems: "center", gap: "6px", padding: "1px 0" } },
          h("span", { className: "gmDot " + (st === "pending" ? "" : dot) }),
          h("span", { style: { flex: "1", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, n.label || n.id),
          h("span", { className: "gmRunStatus " + st }, t("status." + st))
        );
      });

      return h("div", { className: "gmRunCard", "data-graph-monitor-run": true, "data-run-status": runState.status },
        h("div", { className: "gmRunHead" },
          h("span", { className: "gmDot " + (runState.status === "running" ? "running" : runState.status === "failed" ? "failed" : runState.status === "blocked" ? "blocked" : "completed") }),
          h("span", { className: "gmRunName" }, node.data.workflowName || runId),
          h("span", { className: "gmRunStatus " + runState.status }, t("status." + runState.status))
        ),
        nodeRows.length > 0 ? h("div", { style: { padding: "6px 10px" } }, nodeRows) : null,
        rec !== null && rec.finalOutput !== void 0
          ? h("div", { style: { padding: "0 10px 8px" } }, h("pre", { className: "gmCode" }, String(rec.finalOutput)))
          : null
      );
    }

    // ------------------------------------------------------------------
    // Chat node — workflow list card (bare /workflow query).
    // ------------------------------------------------------------------
    function GraphWorkflowListPanel(props) {
      var h = React.createElement;
      var node = props.node, t = props.t;
      var workflows = node.data.workflows || [];
      var rows = workflows.map(function (w) {
        return h("div", { key: w.id, style: { display: "flex", flexDirection: "column", gap: "2px", padding: "4px 0" } },
          h("div", { style: { display: "flex", alignItems: "center", gap: "6px", minWidth: 0 } },
            h("span", { style: { flex: "1", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: "600" } }, w.name || w.id),
            h("span", { className: "gmRunStatus completed" }, w.nodes + "/" + w.edges)
          ),
          h("span", { style: { color: "var(--dsw-alias-label-secondary,#5d5b54)", fontSize: "12px", wordBreak: "break-word" } }, w.id + (w.description ? " · " + w.description : ""))
        );
      });
      return h("div", { className: "gmRunCard", "data-graph-monitor-list": true },
        h("div", { className: "gmRunHead" },
          h("span", { className: "gmDot completed" }),
          h("span", { className: "gmRunName" }, "Graph Monitor workflows")
        ),
        workflows.length > 0
          ? h("div", { style: { padding: "6px 10px", display: "flex", flexDirection: "column" } }, rows)
          : h("div", { className: "gmEmpty" }, t("noWorkflow"))
      );
    }

    // ------------------------------------------------------------------
    // Settings section — customize GRAPH workflows
    // ------------------------------------------------------------------
    function GraphMonitorSettingsSection(props) {
      var h = React.createElement;
      var t = props.t, sessionId = props.sessionId, sessions = props.sessions;
      var currentSession = function () {
        if (sessions && sessions.list && sessions.list.getSnapshot) return sessions.list.getSnapshot().current;
        return void 0;
      };
      var state = React.useState({ workflows: [], catalog: null, loaded: false });
      var workflows = state[0].workflows, catalog = state[0].catalog, loaded = state[0].loaded;
      var setState = state[1];
      var editingRef = React.useState(null);
      var editing = editingRef[0], setEditing = editingRef[1];
      var draftRef = React.useState("");
      var draft = draftRef[0], setDraft = draftRef[1];
      var feedbackRef = React.useState(null);
      var feedback = feedbackRef[0], setFeedback = feedbackRef[1];
      var busyRef = React.useState(false);
      var busy = busyRef[0], setBusy = busyRef[1];
      var mounted = React.useRef(true);

      var load = React.useCallback(function () {
        gmFetch("/graph-monitor/workflows").then(function (resp) {
          if (!mounted.current) return;
          wfCache = (resp.workflows || []).slice();
          setState({ workflows: resp.workflows || [], catalog: resp.catalog || null, loaded: true });
        }).catch(function () {
          if (mounted.current) setState({ workflows: [], catalog: null, loaded: true });
        });
      }, []);

      React.useEffect(function () {
        mounted.current = true;
        load();
        return function () { mounted.current = false; };
      }, [load]);

      var openEditor = function (workflowId) {
        var target = workflowId === "__new__" ? null : workflows.find(function (w) { return w.id === workflowId; });
        if (target === null) {
          setDraft(JSON.stringify({
            id: "my-workflow",
            name: "My workflow",
            description: "Describe what this workflow does.",
            stateSchema: { messages: "string[]", data: {}, output: "string" },
            entry: "start-node",
            nodes: [
              { id: "start-node", kind: "llm", label: "Start node", description: "First step.", writesTo: ["messages"] },
              { id: "finish-node", kind: "echo", label: "Finish node", description: "Last step." }
            ],
            edges: [
              { src: "START", dst: "start-node", label: "start" },
              { src: "start-node", dst: "finish-node", label: "next" },
              { src: "finish-node", dst: "END", label: "done" }
            ]
          }, null, 2));
        } else {
          setDraft(JSON.stringify({
            id: target.id,
            name: target.name,
            description: target.description,
            stateSchema: target.stateSchema,
            entry: target.entry,
            nodes: target.nodes,
            edges: target.edges
          }, null, 2));
        }
        setEditing(workflowId);
        setFeedback(null);
      };

      var save = function () {
        var parsed;
        try {
          parsed = JSON.parse(draft);
        } catch (err) {
          setFeedback({ kind: "error", text: t("settings.invalid") + "\n" + String(err.message) });
          return;
        }
        setBusy(true);
        gmFetch("/graph-monitor/workflows", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workflow: parsed })
        }).then(function (resp) {
          if (resp.ok === true) {
            setFeedback({ kind: "ok", text: t("settings.saved") });
            setEditing(null);
            load();
          } else {
            var message = resp.errors ? resp.errors.join("\n") : (resp.error || "unknown error");
            setFeedback({ kind: "error", text: t("settings.invalid") + "\n" + message });
          }
        }).finally(function () { setBusy(false); });
      };

      var validate = function () {
        var parsed;
        try {
          parsed = JSON.parse(draft);
        } catch (err) {
          setFeedback({ kind: "error", text: t("settings.invalid") + "\n" + String(err.message) });
          return;
        }
        gmFetch("/graph-monitor/validate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workflow: parsed })
        }).then(function (resp) {
          if (resp.ok === true) {
            setFeedback({ kind: "ok", text: t("settings.valid") });
          } else {
            var message = resp.errors ? resp.errors.join("\n") : (resp.error || "unknown error");
            setFeedback({ kind: "error", text: t("settings.invalid") + "\n" + message });
          }
        });
      };

      var remove = function (id) {
        setBusy(true);
        gmFetch("/graph-monitor/workflows/" + encodeURIComponent(id), { method: "DELETE" }).then(function (resp) {
          if (resp.ok === true) setFeedback({ kind: "ok", text: t("settings.deleted") });
          load();
        }).finally(function () { setBusy(false); });
      };

      var run = function (id) {
        gmFetch("/graph-monitor/workflows/" + encodeURIComponent(id) + "/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: "run from settings", sessionId: sessionId || currentSession() })
        }).then(function (resp) {
          if (resp.runId != null) setFeedback({ kind: "ok", text: resp.runId });
        });
      };

      var editorBody = function () {
        return h("div", { className: "gmEditorBox" },
          h("textarea", {
            className: "gmTextarea",
            value: draft,
            spellCheck: false,
            onChange: function (e) { setDraft(e.target.value); }
          }),
          feedback !== null
            ? h("div", { className: feedback.kind === "ok" ? "gmHint" : "gmError" }, feedback.text)
            : null,
          h("div", { className: "gmCardRow" },
            h("button", { className: "gmBtn gmBtnPrimary", disabled: busy, onClick: save }, t("settings.save")),
            h("button", { className: "gmBtn", disabled: busy, onClick: validate }, t("settings.validate")),
            h("button", { className: "gmBtn", onClick: function () { setEditing(null); setFeedback(null); } }, t("settings.cancel"))
          ),
          h("div", { className: "gmHint" }, t("settings.detail"))
        );
      };

      var cards = workflows.map(function (w) {
        return h("div", { key: w.id, className: "gmCard" },
          h("div", { className: "gmCardRow" },
            h("span", { className: "gmCardTitle", style: { flex: "1" } }, w.name),
            h("span", { className: "gmBadge " + (w.builtin ? "gmBadgeBuiltin" : "gmBadgeCustom") }, w.builtin ? t("settings.builtin") : t("settings.custom"))
          ),
          h("div", { className: "gmCardDesc" }, w.description || "—"),
          h("div", { className: "gmCardRow" },
            h("span", { className: "gmChip" }, w.nodes.length + " nodes"),
            h("span", { className: "gmChip" }, w.edges.length + " edges"),
            h("span", { className: "gmChip" }, "entry: " + w.entry)
          ),
          h("div", { className: "gmCardRow" },
            h("button", { className: "gmBtn gmBtnPrimary gmBtnSmall", onClick: function () { run(w.id); } }, t("settings.run")),
            h("button", { className: "gmBtn gmBtnSmall", onClick: function () { openEditor(w.id); } }, t("settings.edit")),
            !w.builtin ? h("button", { className: "gmBtn gmBtnDanger gmBtnSmall", disabled: busy, onClick: function () { remove(w.id); } }, t("settings.delete")) : null
          ),
          editing === w.id
            ? h(React.Fragment, null,
                h("div", { className: "gmHint", style: { marginTop: "6px" } }, t("settings.jsonHint")),
                editorBody()
              )
            : null
        );
      });

      var editor = null;
      if (editing === "__new__") {
        editor = h("div", { className: "gmCard" },
          h("div", { className: "gmCardTitle" }, t("settings.new")),
          h("div", { className: "gmHint" }, t("settings.jsonHint")),
          editorBody()
        );
      }

      var catalogBody = null;
      if (catalog !== null) {
        var kindChips = Object.keys(catalog.kinds).map(function (k) { return h("span", { key: k, className: "gmChip" }, k + " — " + catalog.kinds[k]); });
        var handlerChips = Object.keys(catalog.handlers).map(function (k) { return h("span", { key: k, className: "gmChip" }, k); });
        var routerChips = Object.keys(catalog.routers).map(function (k) { return h("span", { key: k, className: "gmChip" }, k); });
        catalogBody = h("div", { className: "gmCard" },
          h("div", { className: "gmCardTitle" }, t("settings.catalog.title")),
          h("div", { className: "gmHint" }, "kinds"),
          h("div", { className: "gmCardRow" }, kindChips),
          h("div", { className: "gmHint" }, "handlers"),
          h("div", { className: "gmCardRow" }, handlerChips),
          h("div", { className: "gmHint" }, "routers"),
          h("div", { className: "gmCardRow" }, routerChips)
        );
      }

      return h("div", { className: "gmSettings" },
        h("div", { className: "gmCard" },
          h("div", { className: "gmCardTitle" }, t("settings.title")),
          h("div", { className: "gmCardDesc" }, t("settings.desc")),
          h("div", { className: "gmCardRow" },
            h("button", { className: "gmBtn gmBtnPrimary", onClick: function () { openEditor("__new__"); } }, t("settings.new")),
            h("button", { className: "gmBtn", onClick: load }, "↻")
          )
        ),
        loaded && workflows.length === 0 ? h("div", { className: "gmCard" }, h("div", { className: "gmEmpty" }, t("noWorkflow"))) : null,
        editor,
        cards,
        catalogBody
      );
    }

    // ------------------------------------------------------------------
    // conversationEvents definition
    // ------------------------------------------------------------------
    var graphRunDefinition = {
      kind: "graph-monitor",
      target: "chat",
      match: function (event) {
        if (event.type === "graph/run") return { id: String(event.data.runId), role: "start" };
        if (event.type === "graph/run-end") return { id: String(event.data.runId), role: "update" };
        return null;
      },
      start: function (_context, match) {
        if (match.event.type !== "graph/run") throw new Error("graph-monitor start requires graph/run");
        return {
          runId: String(match.event.data.runId),
          workflowId: match.event.data.workflowId,
          workflowName: match.event.data.workflowName,
          input: match.event.data.input,
          status: "running"
        };
      },
      update: function (context, match) {
        if (match.event.type !== "graph/run-end") return context.state;
        return { ...context.state, status: match.event.data.status };
      },
      buildViewNode: function (context) {
        if (context.start === void 0) return null;
        return {
          key: context.key,
          kind: "graph-monitor",
          id: context.id,
          target: "chat",
          anchorSeq: context.start.event.seq,
          location: context.start.location || { kind: "unresolved" },
          visibility: "visible",
          data: { ...(context.state || {}) }
        };
      }
    };

    var graphListDefinition = {
      kind: "graph-monitor-list",
      target: "chat",
      match: function (event) {
        if (event.type === "graph/workflow-list") return { id: String(event.data.listId), role: "start" };
        return null;
      },
      start: function (_context, match) {
        return { listId: String(match.event.data.listId), workflows: match.event.data.workflows || [] };
      },
      update: function (context) { return context.state; },
      buildViewNode: function (context) {
        if (context.start === void 0) return null;
        return {
          key: context.key,
          kind: "graph-monitor-list",
          id: context.id,
          target: "chat",
          anchorSeq: context.start.event.seq,
          location: context.start.location || { kind: "unresolved" },
          visibility: "visible",
          data: { ...(context.state || {}) }
        };
      }
    };

    // ------------------------------------------------------------------
    // Registration
    // ------------------------------------------------------------------
    var inject = ["slots", "locale", "connection", "sessions", "conversationEvents"];

    function apply(ctx) {
      ctx.conversationEvents.register(graphRunDefinition);
      ctx.conversationEvents.register(graphListDefinition);
      ctx.effect(function () { return ctx.locale.register(NS, { zh: zh, en: en }); }, "graph-monitor: dictionaries");
      var t = ctx.locale.bind(NS);
      var sessions = ctx.get("sessions");

      ctx.slots.inject("conversation.view", function () {
        return ctx.slots.register({
          name: "conversation.view",
          id: "graph-monitor",
          order: 30,
          label: function () { return t("view.title"); },
          locale: NS,
          inject: function (sessionId) {
            return { sessionId: sessionId, t: t, sessions: sessions };
          }
        }, GraphMonitorView);
      });

      ctx.slots.inject("conversation.chat.node", function () {
        return ctx.slots.register({
          name: "conversation.chat.node",
          key: "graph-monitor",
          locale: NS,
          inject: function () { return { t: t }; }
        }, GraphRunPanel);
      });

      ctx.slots.inject("conversation.chat.node", function () {
        return ctx.slots.register({
          name: "conversation.chat.node",
          key: "graph-monitor-list",
          locale: NS,
          inject: function () { return { t: t }; }
        }, GraphWorkflowListPanel);
      });

      ctx.slots.inject("settings.section", function () {
        return ctx.slots.register({
          name: "settings.section",
          id: "graph-monitor",
          order: 25,
          label: function () { return t("nav"); },
          locale: NS,
          inject: function (sessionId) {
            return { sessionId: sessionId, t: t, sessions: sessions };
          }
        }, GraphMonitorSettingsSection);
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  }
});
