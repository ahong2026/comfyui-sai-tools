import { app } from "../../scripts/app.js";

// SAI 图像转 GIF：节点内的动图预览。
// ComfyUI 自带的输出预览会把 gif 当静态图（只显示第一帧），
// 所以这里自己放一个 <img>，直接从 /sai-gif/raw 读原文件 —— 浏览器原生播放，会动。
console.log("[SAI] gifprev.js v2026-11-30-0305 已加载");

// 量出「面板顶部相对节点顶部」的真实偏移（逻辑像素）。
// 用真实渲染位置，不依赖 widget.computeSize 的返回值，也不依赖 style.top（那个有滞后会自激）。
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
// 不用 widget.computeSize() 的返回值：新版前端它明显偏大（实测 6 行参数占 210px，
// 它却算到 480+），直接导致面板偏小、底部空一大条。用实测行高更准。
// 槽每行 20px；普通控件每行 35px；多行文本（picked 那种）才去问它的真实高度。
function otherWidgetsHeight(node, domWidget) {
  let other = 0;
  try {
    const rows = Math.max((node.inputs || []).length, (node.outputs || []).length);
    other += rows * 20;
  } catch (e) { /* 忽略 */ }
  for (const it of node.widgets || []) {
    if (it === domWidget) continue;
    let h = 35;
    const t = String(it.type || "");
    if (t === "customtext" || t === "multiline") {
      try {
        const s = it.computeSize ? it.computeSize(node.size[0]) : null;
        if (s && s[1] > 0) h = s[1] + 4;
      } catch (e) { /* 忽略 */ }
    }
    other += h;
  }
  return other;
}

app.registerExtension({
  name: "comfy.sai.gifprev",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIImagesToGif") return;

    const oc = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = oc ? oc.apply(this, arguments) : undefined;
      const node = this;

      if (typeof node.addDOMWidget === "function") {
        const box = document.createElement("div");
        box.style.cssText =
          "display:flex;align-items:center;justify-content:center;width:100%;height:100%;" +
          "background:#0c0c0f;border:1px solid #2a2a32;border-radius:5px;" +
          "overflow:hidden;box-sizing:border-box;";

        const img = document.createElement("img");
        // 用 100%×100% + contain：图比容器小时会被**放大**填满（等比、不裁切）；
        // 只写 max-width/max-height 的话小图永远不会变大。
        img.style.cssText =
          "width:100%;height:100%;object-fit:contain;display:none;";
        img.alt = "";

        const hint = document.createElement("div");
        hint.textContent = "运行后在这里显示 GIF 动图";
        hint.style.cssText = "color:#6b7280;font-size:12px;";

        box.append(img, hint);

        const w = node.addDOMWidget("sai_gif_prev", "div", box, { serialize: false });
        if (w) {
          w.__ck = "";
          w.__co = 0;
          w.__h = 0;
          w.__top = 0;
          // 优先用实测高度（fitH 量出来的），拿不到才退回估算。
          // 实测值一旦有了就固定返回，避免每帧重算导致的抖动/自激。
          w.computeSize = function (width) {
            // 固定高度：动态跟随在该前端环境里会自激（节点自己变形），这里保稳
            return [Math.max(160, width || node.size[0]), w.__h || 420];
          };
        }

        // 按实测位置把面板高度钉到"节点底部 - 面板顶部"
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

        // 宽度钉到节点宽度；高度用实测值重算
        let lastW = node.size[0];
        let lastH = node.size[1];
        const sync = () => {
          try { box.style.width = Math.max(80, node.size[0] - 26) + "px"; } catch (e) { /* 忽略 */ }
          fitH();
          try { node.setDirtyCanvas(true, true); } catch (e) { /* 忽略 */ }
        };

        const ors = node.onResize;
        node.onResize = function () {
          const rr = ors ? ors.apply(this, arguments) : undefined;
          sync();
          return rr;
        };

        // 兜底：有些前端版本 onResize 不触发，定期比对节点尺寸；
        // 另外 w.__h 还没测出来时也要重试
        node.__saiTimer = setInterval(() => {
          try {
            if (node.size[0] !== lastW || node.size[1] !== lastH || (w && !w.__h)) {
              lastW = node.size[0];
              lastH = node.size[1];
              sync();
            }
          } catch (e) { /* 忽略 */ }
        }, 300);

        const orm = node.onRemoved;
        node.onRemoved = function () {
          try { clearInterval(node.__saiTimer); } catch (e) { /* 忽略 */ }
          const rr = orm ? orm.apply(this, arguments) : undefined;
          return rr;
        };

        setTimeout(sync, 0);
        setTimeout(sync, 240);
        setTimeout(sync, 600);

        node.__saiPrev = { img: img, hint: hint, box: box };
      }
      return r;
    };

    // 后端把生成的 gif 绝对路径放在 ui.sai_gif_path 里
    const oe = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const rr = oe ? oe.apply(this, arguments) : undefined;
      try {
        const st = this.__saiPrev;
        const p = message && message.sai_gif_path ? message.sai_gif_path[0] : "";
        if (st && p) {
          // 加时间戳，避免同名文件被浏览器缓存成上一版
          st.img.src = "/sai-gif/raw?path=" + encodeURIComponent(String(p)) + "&t=" + Date.now();
          st.img.style.display = "block";
          st.hint.style.display = "none";
        }
      } catch (e) { /* 忽略 */ }
      return rr;
    };
  },
});
