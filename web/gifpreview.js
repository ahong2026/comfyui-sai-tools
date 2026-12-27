import { app } from "../../scripts/app.js";

// SAI GIF 预览：节点里直接看动图（<img> 加载原 gif，浏览器原生播放）。
// 后端同时输出第一帧 / GIF 信息 / GIF 路径。
console.log("[SAI] gifpreview.js v2026-11-30-1935 已加载");

const PANEL_H = 420;

function widgetOf(node, name) {
  return (node.widgets || []).find((w) => w.name === name);
}
function widgetVal(node, name) {
  const w = widgetOf(node, name);
  return w ? w.value : "";
}

// 量出面板顶部相对节点顶部的偏移。只用画布坐标，不用 offsetTop（那个参照物会飘，会自激）。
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

function updateImg(node) {
  const st = node.__saiGp;
  if (!st) return;
  const raw = String(widgetVal(node, "gif") || "").trim();
  let p = raw;
  if (p.indexOf("\n") >= 0) {
    p = "";
    for (const ln of raw.split("\n")) {
      const t = ln.trim().replace(/^"|"$/g, "");
      if (t.toLowerCase().endsWith(".gif")) { p = t; break; }
    }
  }
  p = p.replace(/^"|"$/g, "");

  if (!p) {
    // gif 现在是 forceInput（没有 widget）：路径由后端 onExecuted 提供，
    // 这里读不到值是正常的，**不要**把已经显示出来的图清掉。
    if (!st.fromExec) {
      st.img.style.display = "none";
      st.hint.style.display = "";
      st.foot.textContent = "把 GIF 路径接到 gif 上，运行后在这里播放";
    }
    return;
  }
  st.fromExec = false;
  st.img.src = "/sai-gif/raw?path=" + encodeURIComponent(p) + "&t=" + Date.now();
  st.img.style.display = "block";
  st.hint.style.display = "none";
  st.foot.textContent = p;
}

function buildUI(node) {
  const box = document.createElement("div");
  box.style.cssText =
    "display:flex;flex-direction:column;width:100%;height:100%;min-height:140px;" +
    "box-sizing:border-box;overflow:hidden;gap:4px;" +
    "font:12px/1.45 'Segoe UI','Microsoft YaHei',sans-serif;";

  const wrap = document.createElement("div");
  wrap.style.cssText =
    "flex:1;display:flex;align-items:center;justify-content:center;min-height:100px;" +
    "background:#0a0a0d;border:1px solid #2a2a32;border-radius:5px;overflow:hidden;";

  const img = document.createElement("img");
  img.style.cssText = "width:100%;height:100%;object-fit:contain;display:none;";
  img.alt = "";

  const hint = document.createElement("div");
  hint.textContent = "把 GIF 路径接到 gif 上就会在这里播放";
  hint.style.cssText = "color:#6b7280;font-size:12px;padding:0 10px;text-align:center;";

  wrap.append(img, hint);

  const foot = document.createElement("div");
  foot.style.cssText =
    "flex:0 0 auto;color:#8f97a6;font-size:11px;white-space:nowrap;" +
    "overflow:hidden;text-overflow:ellipsis;";

  box.append(wrap, foot);
  node.__saiGp = { img: img, hint: hint, foot: foot, box: box };
  return box;
}

app.registerExtension({
  name: "comfy.sai.gifpreview",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIGifPreview") return;

    const oc = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = oc ? oc.apply(this, arguments) : undefined;
      const node = this;

      if (typeof node.addDOMWidget === "function") {
        const box = buildUI(node);
        const w = node.addDOMWidget("sai_gif_prev_view", "div", box, { serialize: false });
        if (w) {
          w.__h = 0;
          // 只读缓存值，绝不在这里测量（在 computeSize 里测量会自激）
          w.computeSize = function (width) {
            return [Math.max(160, width || node.size[0]), w.__h || PANEL_H];
          };

          const fitH = () => {
            const wrap = box.parentElement;
            if (!wrap) return;
            const t = measureTop(node, wrap);
            if (t <= 10 || t > node.size[1] - 140) return;
            const h = Math.max(120, Math.floor(node.size[1] - t - 8));
            if (Math.abs(h - w.__h) > 6) {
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
            fitH();
            return rr;
          };

          let lastW = node.size[0];
          let lastH = node.size[1];
          node.__saiTimer = setInterval(() => {
            try {
              if (node.size[0] !== lastW) {
                lastW = node.size[0];
                syncW();
              }
              if (node.size[1] !== lastH || !w.__h) {
                lastH = node.size[1];
                fitH();
              }
            } catch (e) { /* 忽略 */ }
          }, 300);

          const orm = node.onRemoved;
          node.onRemoved = function () {
            try { clearInterval(node.__saiTimer); } catch (e) { /* 忽略 */ }
            const rr = orm ? orm.apply(this, arguments) : undefined;
            return rr;
          };

          // gif 路径变了就换图
          const gw = widgetOf(node, "gif");
          if (gw) {
            const prev = gw.callback;
            gw.callback = function () {
              if (prev) prev.apply(this, arguments);
              setTimeout(() => { try { updateImg(node); } catch (e) { /* 忽略 */ } }, 0);
            };
          }

          // 兜底：工作流恢复时不触发 callback，定期比对路径
          node.__saiGpPath = null;
          const t2 = setInterval(() => {
            try {
              const p = String(widgetVal(node, "gif") || "");
              if (p !== node.__saiGpPath) {
                node.__saiGpPath = p;
                updateImg(node);
              }
            } catch (e) { /* 忽略 */ }
          }, 400);
          const orm2 = node.onRemoved;
          node.onRemoved = function () {
            try { clearInterval(t2); } catch (e) { /* 忽略 */ }
            const rr = orm2 ? orm2.apply(this, arguments) : undefined;
            return rr;
          };

          setTimeout(() => { try { syncW(); updateImg(node); } catch (e) { /* 忽略 */ } }, 180);
          setTimeout(syncW, 700);
        }
      }
      return r;
    };

    // 后端把实际读取的 gif 路径放在 ui.sai_gif_path 里（gif 是 forceInput，前端拿不到值）
    const oe = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const rr = oe ? oe.apply(this, arguments) : undefined;
      try {
        const p = message && message.sai_gif_path ? message.sai_gif_path[0] : "";
        const st = this.__saiGp;
        if (st && p) {
          st.img.src = "/sai-gif/raw?path=" + encodeURIComponent(String(p)) + "&t=" + Date.now();
          st.img.style.display = "block";
          st.hint.style.display = "none";
          st.foot.textContent = String(p);
          st.fromExec = true;
        }
      } catch (e) { /* 忽略 */ }
      return rr;
    };

    const ocfg = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      const r = ocfg ? ocfg.apply(this, arguments) : undefined;
      const node = this;
      setTimeout(() => { try { updateImg(node); } catch (e) { /* 忽略 */ } }, 220);
      return r;
    };
  },
});
