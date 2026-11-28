import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI 预览：节点内显示单张，点击进全屏（滚轮缩放 / 拖拽 / 点空白关闭）

const PAD = 8;
const LABEL_H = 18;
// 绘制用内容区坐标，点击用节点坐标（含标题栏）
const TITLE_H = (typeof window !== "undefined" && window.LiteGraph && window.LiteGraph.NODE_TITLE_HEIGHT) || 30;

function pvUrl(it) {
  const q = new URLSearchParams({
    filename: it.filename || "",
    subfolder: it.subfolder || "",
    type: it.type || "temp",
  });
  return "/view?" + q.toString();
}

function pvGeom(node) {
  const base = node.computeSize()[1];
  const top = base + 6;
  const w = node.size[0] - PAD * 2;
  const h = node.size[1] - top - PAD - LABEL_H;
  if (w < 20 || h < 30) return null;
  return { x: PAD, y: top, w, h };
}

function drawPv(node, ctx) {
  if (node.flags && node.flags.collapsed) return;
  const g = pvGeom(node);
  if (!g) return;
  const pv = node.__pv;

  ctx.save();
  ctx.fillStyle = "#0b0b0f";
  ctx.fillRect(g.x, g.y, g.w, g.h);

  if (pv && pv.img && pv.img.complete && pv.img.naturalWidth) {
    const s = Math.min(g.w / pv.img.naturalWidth, g.h / pv.img.naturalHeight);
    const dw = pv.img.naturalWidth * s;
    const dh = pv.img.naturalHeight * s;
    ctx.drawImage(pv.img, g.x + (g.w - dw) / 2, g.y + (g.h - dh) / 2, dw, dh);

    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${pv.img.naturalWidth} × ${pv.img.naturalHeight}  ·  点击看大图`,
      g.x + g.w / 2, g.y + g.h + LABEL_H / 2);
  } else {
    ctx.fillStyle = "rgba(255,255,255,.28)";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("跑一次后这里显示图片", g.x + g.w / 2, g.y + g.h / 2);
  }
  ctx.restore();
}

/* ---------------- 全屏查看 ---------------- */

let bigEl = null;
let bigCleanup = null;
let vScale = 1, vTx = 0, vTy = 0;

function closeBig() {
  if (!bigEl) return;
  if (bigCleanup) { bigCleanup(); bigCleanup = null; }
  bigEl.remove();
  bigEl = null;
}

function openBig(it) {
  closeBig();
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.94);display:flex;" +
    "align-items:center;justify-content:center;overflow:hidden;";

  const img = document.createElement("img");
  img.src = pvUrl(it);
  img.style.cssText =
    "max-width:none;max-height:none;cursor:grab;user-select:none;" +
    "transform-origin:center center;box-shadow:0 10px 40px rgba(0,0,0,.6);";

  const hint = document.createElement("div");
  hint.style.cssText =
    "position:absolute;bottom:18px;left:50%;transform:translateX(-50%);color:#9aa1a9;" +
    "font-size:12px;background:rgba(0,0,0,.5);padding:4px 12px;border-radius:12px;pointer-events:none;";
  hint.textContent = "滚轮缩放 · 拖动平移 · 点空白关闭";

  box.append(img, hint);
  document.body.appendChild(box);
  bigEl = box;
  vScale = 1; vTx = 0; vTy = 0;

  const apply = () => {
    img.style.transform = `translate(${vTx}px, ${vTy}px) scale(${vScale})`;
  };

  img.onload = () => {
    const r = Math.min(
      (window.innerWidth * 0.94) / img.naturalWidth,
      (window.innerHeight * 0.90) / img.naturalHeight, 1);
    img.style.width = Math.round(img.naturalWidth * r) + "px";
    img.style.height = "auto";
    apply();
  };

  box.addEventListener("wheel", (e) => {
    e.preventDefault();
    const next = Math.min(8, Math.max(0.15, vScale * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
    if (next === vScale) return;
    const cx = e.clientX - window.innerWidth / 2 - vTx;
    const cy = e.clientY - window.innerHeight / 2 - vTy;
    const k = next / vScale;
    vTx -= cx * (k - 1);
    vTy -= cy * (k - 1);
    vScale = next;
    apply();
  }, { passive: false });

  let drag = null;
  const onMove = (e) => {
    if (!drag) return;
    vTx = e.clientX - drag.x;
    vTy = e.clientY - drag.y;
    apply();
  };
  const onUp = () => { drag = null; img.style.cursor = "grab"; };

  img.addEventListener("mousedown", (e) => {
    drag = { x: e.clientX - vTx, y: e.clientY - vTy };
    img.style.cursor = "grabbing";
    e.preventDefault();
  });

  box.onclick = (e) => { if (e.target === box) closeBig(); };

  const onKey = (e) => { if (e.key === "Escape") closeBig(); };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  document.addEventListener("keydown", onKey);
  bigCleanup = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    document.removeEventListener("keydown", onKey);
  };
}

/* ---------------- 注册 ---------------- */

app.registerExtension({
  name: "comfy.sai.preview",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIPreview") return;

    const oc = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = oc ? oc.apply(this, arguments) : undefined;
      const node = this;
      if (!node.__pv) node.__pv = { it: null, img: null };
      setTimeout(() => {
        if (node.size[1] < 500) node.setSize([Math.max(node.size[0], 420), 500]);
      }, 60);
      return r;
    };

    const od = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function (ctx) {
      if (od) od.apply(this, arguments);
      drawPv(this, ctx);
    };

    const omd = nodeType.prototype.onMouseDown;
    nodeType.prototype.onMouseDown = function (e, pos) {
      const g = pvGeom(this);
      const py = pos[1];
      if (g && pos[0] >= g.x && pos[0] <= g.x + g.w && py >= g.y && py <= g.y + g.h) {
        if (this.__pv && this.__pv.it) { openBig(this.__pv.it); return true; }
      }
      return omd ? omd.apply(this, arguments) : false;
    };
  },
});

api.addEventListener("executed", (e) => {
  const d = e && e.detail;
  if (!d) return;
  const nid = String(d.node != null ? d.node : d.display_node);
  const node = (app.graph?._nodes || []).find((n) => String(n.id) === nid);
  if (!node || node.type !== "SAIPreview") return;
  const imgs = (d.output && d.output.sai_preview) || [];
  if (!imgs.length) return;

  const it = imgs[0];
  node.__pv = { it, img: null };
  const img = new Image();
  img.onload = () => node.setDirtyCanvas(true, true);
  img.src = pvUrl(it);
  node.__pv.img = img;
  node.setDirtyCanvas(true, true);

  setTimeout(() => {
    try { node.imgs = null; node.images = null; node.imageRects = null; } catch (e) { /* 忽略 */ }
  }, 0);
});
