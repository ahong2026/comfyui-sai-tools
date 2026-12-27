import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI GIF 图片墙：在节点里铺动图网格（<img> 直接加载 gif，所以会动）。
// 只预览，不保存文件；排版由 columns + align 控制。
// 面板高度固定（动态跟随在该前端环境会自激，节点会自己变形），宽度跟随节点。
console.log("[SAI] gifwall.js v2026-11-30-0430 已加载");

const PANEL_H = 420;

function widgetOf(node, name) {
  return (node.widgets || []).find((w) => w.name === name);
}

function widgetVal(node, name) {
  const w = widgetOf(node, name);
  return w ? w.value : "";
}

// 固定某个 widget 的高度（长文本框别把节点撑高）
function setWidgetHeight(node, name, h) {
  const w = widgetOf(node, name);
  if (!w) return;
  w.computeSize = function (width) { return [width, h]; };
}

// 量出面板顶部相对节点顶部的偏移（逻辑像素）。只在尺寸变化时调用。
function measureTop(node, wrap) {
  try {
    const ds = app.canvas && app.canvas.ds;
    if (!ds) return 0;
    const sc = ds.scale || 1;
    const off = ds.offset || [0, 0];
    const r = wrap.getBoundingClientRect();
    const ny = (node.pos[1] + off[1]) * sc;
    const t = (r.top - ny) / sc;
    return t > 10 ? t : 0;
  } catch (e) {
    return 0;
  }
}

function splitPaths(txt) {
  return String(txt || "")
    .split("\n")
    .map((s) => s.trim().replace(/^"|"$/g, ""))
    .filter((s) => s.toLowerCase().endsWith(".gif"));
}

function render(node) {
  const st = node.__saiGifWall;
  if (!st) return;
  const cols = Math.max(1, Math.min(12, Number(widgetVal(node, "columns")) || 3));
  const centered = String(widgetVal(node, "align") || "") === "居中";
  const gap = 6;
  // 百分比定格子：容器多宽格子就多大，不会差几像素折行
  const pct = 100 / cols;
  const gapPx = (gap * (cols - 1)) / cols;

  st.gridEl.style.display = "flex";
  st.gridEl.style.flexDirection = "row";
  st.gridEl.style.flexWrap = "wrap";
  st.gridEl.style.alignContent = "flex-start";
  st.gridEl.style.alignItems = "flex-start";
  st.gridEl.style.justifyContent = centered ? "center" : "flex-start";
  st.gridEl.style.gap = gap + "px";
  st.gridEl.innerHTML = "";

  const paths = st.paths || [];
  const frag = document.createDocumentFragment();
  for (const p of paths.slice(0, 200)) {
    const cell = document.createElement("div");
    cell.style.cssText =
      `position:relative;width:calc(${pct}% - ${gapPx}px);aspect-ratio:1/1;` +
      "overflow:hidden;border-radius:4px;box-sizing:border-box;flex:0 0 auto;" +
      "align-self:flex-start;background:#0c0c0f;outline:1px solid #2a2a32;outline-offset:-1px;";

    const img = document.createElement("img");
    img.src = "/sai-gif/raw?path=" + encodeURIComponent(p);
    img.loading = "lazy";
    img.style.cssText =
      "position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;display:block;";
    img.title = p;
    cell.appendChild(img);
    frag.appendChild(cell);
  }
  st.gridEl.appendChild(frag);

  if (!paths.length) {
    const empty = document.createElement("div");
    empty.textContent = st.hint || "没有 gif（填文件夹，或接「GIF 加载器」的 GIF 路径）";
    empty.style.cssText = "padding:10px 4px;color:#7d8492;font-size:12px;";
    st.gridEl.appendChild(empty);
  }

  st.footEl.textContent =
    `${paths.length} 张 · ${cols} 列 × ${Math.ceil(paths.length / cols) || 0} 行` +
    (paths.length > 200 ? "（只显示前 200 张）" : "");
}

async function refresh(node) {
  const st = node.__saiGifWall;
  if (!st) return;
  st.hint = "";

  // 1) gifs 手填 / 上游传来
  const raw = String(widgetVal(node, "gifs") || "").trim();
  if (raw) {
    st.paths = splitPaths(raw);
    render(node);
    return;
  }

  // 2) 否则扫文件夹
  const dir = String(widgetVal(node, "dir") || "").trim();
  if (!dir) {
    if (!st.paths || !st.paths.length) {
      st.paths = [];
      render(node);
    }
    st.footEl.textContent = "先填 gif 文件夹路径，或接「GIF 加载器」";
    return;
  }
  st.footEl.textContent = "读取中…";
  try {
    const qs = new URLSearchParams({
      dir,
      recursive: widgetVal(node, "recursive") ? "1" : "0",
      t: String(Date.now()),          // 防缓存
    });
    const r = await api.fetchApi("/sai-gif/list?" + qs.toString());
    const d = await r.json();
    st.paths = (d.files || []).map((x) => x.path);
    render(node);
    if (!d.ok) st.footEl.textContent = d.error || "读取失败";
  } catch (e) {
    st.paths = [];
    render(node);
    st.footEl.textContent = "读取失败：" + (e && e.message ? e.message : e);
  }
}

function buildUI(node) {
  const box = document.createElement("div");
  box.style.cssText =
    "display:flex;flex-direction:column;width:100%;height:100%;min-height:120px;" +
    "box-sizing:border-box;overflow:hidden;" +
    "font:12px/1.45 'Segoe UI','Microsoft YaHei',sans-serif;color:#d8dbe2;";

  const grid = document.createElement("div");
  grid.style.cssText =
    "flex:1;width:100%;min-height:100px;overflow:auto;display:flex;flex-wrap:wrap;" +
    "gap:6px;align-content:flex-start;justify-content:flex-start;" +
    "background:#131317;border:1px solid #2a2a32;border-radius:5px;" +
    "padding:6px;box-sizing:border-box;";

  const foot = document.createElement("div");
  foot.style.cssText =
    "flex:0 0 auto;width:100%;box-sizing:border-box;" +
    "padding-top:4px;color:#8f97a6;font-size:11px;";

  box.append(grid, foot);
  node.__saiGifWall = { paths: [], hint: "", gridEl: grid, footEl: foot, boxEl: box };
  return box;
}

// 只在新建时给一次初始尺寸；工作流恢复的尺寸绝不再改
function initSize(node) {
  if (node.__saiConfigured) return;
  if (node.__saiSized) return;
  node.__saiSized = true;
  node.setSize([Math.max(520, node.size[0]), PANEL_H + 190]);
}

app.registerExtension({
  name: "comfy.sai.gifwall",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIGifWall") return;

    const oc = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = oc ? oc.apply(this, arguments) : undefined;
      const node = this;

      setWidgetHeight(node, "gifs", 30);

      if (typeof node.addDOMWidget === "function") {
        const box = buildUI(node);
        const w = node.addDOMWidget("sai_gif_wall", "div", box, { serialize: false });
        if (w) w.__h = 0;
        if (w) {
          // 固定高度：动态跟随会自激（节点自己变形），这里保稳
          w.computeSize = function (width) {
            return [Math.max(160, width || node.size[0]), w.__h || PANEL_H];
          };
        }

        // 宽度跟随节点
        // 面板高度 = 节点高 - 面板顶部 - 8。
        // 关键：**只在这里算**，computeSize 只读缓存值 —— 在 computeSize 里测量会自激。
        const fitH = () => {
          if (!w) return;
          const wrap = box.parentElement;
          if (!wrap) return;
          const t = measureTop(node, wrap);
          if (t <= 10 || t > node.size[1] - 140) return;
          const h = Math.max(160, Math.floor(node.size[1] - t - 8));
          if (Math.abs(h - (w.__h || 0)) > 6) {
            w.__h = h;
            try { node.setDirtyCanvas(true, true); } catch (e) { /* 忽略 */ }
          }
        };

        const syncW = () => {
          try { box.style.width = Math.max(80, node.size[0] - 26) + "px"; } catch (e) { /* 忽略 */ }
        };

        const ors = node.onResize;
        node.onResize = function () {
          const rr = ors ? ors.apply(this, arguments) : undefined;
          syncW();
          try { fitH(); } catch (e) { /* 忽略 */ }
          try { render(node); } catch (e) { /* 忽略 */ }
          return rr;
        };

        // 排版参数变了就重排（不用重扫盘）
        for (const nm of ["columns", "align"]) {
          const dw = widgetOf(node, nm);
          if (!dw) continue;
          const prev = dw.callback;
          dw.callback = function () {
            if (prev) prev.apply(this, arguments);
            try { render(node); } catch (e) { /* 忽略 */ }
          };
        }
        // 目录 / gifs 变了就重扫
        for (const nm of ["dir", "recursive", "gifs"]) {
          const dw = widgetOf(node, nm);
          if (!dw) continue;
          const prev = dw.callback;
          dw.callback = function () {
            if (prev) prev.apply(this, arguments);
            setTimeout(() => { try { refresh(node); } catch (e) { /* 忽略 */ } }, 50);
          };
        }

        // 兜底：工作流恢复 dir 时不触发 callback，定期比对
        const st = node.__saiGifWall;
        st.lastW = node.size[0];
        st.lastH = node.size[1];
        st.lastDir = null;   // null 保证第一次必定触发
        node.__saiTimer = setInterval(() => {
          try {
            if (node.size[0] !== st.lastW) {
              st.lastW = node.size[0];
              syncW();
              render(node);
            }
            if (node.size[1] !== st.lastH || !(w && w.__h)) {
              st.lastH = node.size[1];
              fitH();
            }
            const d = String(widgetVal(node, "dir") || "");
            if (d !== st.lastDir) {
              st.lastDir = d;
              refresh(node);
            }
          } catch (e) { /* 忽略 */ }
        }, 300);

        const orm = node.onRemoved;
        node.onRemoved = function () {
          try { clearInterval(node.__saiTimer); } catch (e) { /* 忽略 */ }
          const rr = orm ? orm.apply(this, arguments) : undefined;
          return rr;
        };

        setTimeout(() => { try { syncW(); refresh(node); } catch (e) { /* 忽略 */ } }, 180);
        setTimeout(syncW, 700);
      }

      setTimeout(() => { try { initSize(node); } catch (e) { /* 忽略 */ } }, 60);
      return r;
    };

    // 运行时后端回传本次真正用到的路径
    const oe = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const rr = oe ? oe.apply(this, arguments) : undefined;
      try {
        const txt = message && message.sai_gifs ? message.sai_gifs[0] : "";
        if (txt !== undefined && txt !== null) {
          this.__saiGifWall.paths = splitPaths(txt);
          render(this);
        }
      } catch (e) { /* 忽略 */ }
      return rr;
    };

    const ocfg = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      if (info && info.size) this.__saiConfigured = true;
      const r = ocfg ? ocfg.apply(this, arguments) : undefined;
      const node = this;
      setTimeout(() => { try { refresh(node); } catch (e) { /* 忽略 */ } }, 220);
      return r;
    };
  },
});
