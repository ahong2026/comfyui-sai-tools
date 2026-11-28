import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI 图片墙：节点内铺缩略图网格，滚轮翻页，点击看原图

const widgetOf = (node, name) => (node.widgets || []).find((w) => w.name === name);

const PAD = 6;
const GAP = 5;
const LABEL_H = 14;
const THUMB_MAX = 512;
const CELL_RATIO = 1.5;   // 兜底比例；实际会按当前图片的宽高比自动算

function wallOf(node) {
  if (!node.__wall) node.__wall = { items: [], thumbs: {}, page: 0, layout: null };
  return node.__wall;
}

function toast(msg) {
  let el = document.getElementById("sai-wall-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "sai-wall-toast";
    el.style.cssText =
      "position:fixed;left:50%;bottom:80px;transform:translateX(-50%);" +
      "background:#2a2a32;border:1px solid #3d3d48;color:#e6e6ea;padding:8px 16px;" +
      "border-radius:8px;font-size:13px;z-index:99999;opacity:0;transition:opacity .2s;" +
      "pointer-events:none;white-space:nowrap;";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = "1";
  clearTimeout(el.__t);
  el.__t = setTimeout(() => { el.style.opacity = "0"; }, 1600);
}

function cellSize(node) {
  const w = widgetOf(node, "thumb_size");
  return Math.max(48, Number((w && w.value) || 160));
}

function alignOf(node) {
  const w = widgetOf(node, "align");
  return w ? String(w.value || "左对齐") : "左对齐";
}

function keepOf(node) {
  const w = widgetOf(node, "keep");
  return !!(w && w.value);
}

function viewUrl(it, maxSize) {
  const q = new URLSearchParams({
    filename: it.filename || "",
    subfolder: it.subfolder || "",
    type: it.type || "temp",
    preview: "webp",
    max_size: String(maxSize || THUMB_MAX),
  });
  return "/view?" + q.toString();
}

// 原图直出：不带 preview/max_size，否则 ComfyUI 会压成 webp，右键另存就不是原文件了
function rawViewUrl(it) {
  const q = new URLSearchParams({
    filename: it.filename || "",
    subfolder: it.subfolder || "",
    type: it.type || "temp",
  });
  return "/view?" + q.toString();
}

function thumbKey(it) {
  return `${it.type}|${it.subfolder}|${it.filename}`;
}

function loadThumb(node, it) {
  const w = wallOf(node);
  const key = thumbKey(it);
  if (w.thumbs[key] !== undefined) return;
  const img = new Image();
  img.onload = () => node.setDirtyCanvas(true, true);
  img.onerror = () => { w.thumbs[key] = null; };
  img.src = viewUrl(it, THUMB_MAX);
  w.thumbs[key] = img;
}

// 按当前这批图的中位宽高比来定格子高度，竖图批次就几乎没有黑边
function detectRatio(node) {
  const w = wallOf(node);
  const vals = [];
  for (const it of w.items) {
    const img = w.thumbs[thumbKey(it)];
    if (img && img.naturalWidth > 0) vals.push(img.naturalHeight / img.naturalWidth);
  }
  if (!vals.length) return CELL_RATIO;
  vals.sort((a, b) => a - b);
  const med = vals[Math.floor(vals.length / 2)];
  return Math.min(2.4, Math.max(0.75, med));
}

function geom(node) {
  const base = node.computeSize()[1];
  const top = base + 4;
  const availW = node.size[0] - PAD * 2;
  const availH = node.size[1] - top - PAD - 28;   // 底部留 28 给翻页条
  let cell = cellSize(node);

  const cw = widgetOf(node, "columns");
  const wantCols = Math.max(0, Number((cw && cw.value) || 0));
  let cols;
  if (wantCols > 0) {
    cols = wantCols;
    // 列数固定时，格子自动缩到放得下
    const fit = Math.floor((availW - (cols - 1) * GAP) / cols);
    cell = Math.max(40, Math.min(cell, fit));
  } else {
    cols = Math.max(1, Math.floor((availW + GAP) / (cell + GAP)));
  }

  const cellH = Math.round(cell * detectRatio(node));
  const rows = Math.max(1, Math.floor((availH + GAP) / (cellH + LABEL_H + GAP)));
  return {
    top, availW, availH,
    cell,                        // 宽度
    cellH,
    cols, rows,
    perPage: cols * rows,
  };
}

function inRect(p, r) {
  return p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h;
}

function drawWall(node, ctx) {
  if (node.flags && node.flags.collapsed) return;
  const w = wallOf(node);
  const g = geom(node);
  if (g.availH < 40) return;

  if (!w.items.length) {
    w.rects = [];
    w.nav = null;
    ctx.save();
    ctx.fillStyle = "rgba(255,255,255,0.30)";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("接上 IMAGE 后，这里铺缩略图", node.size[0] / 2, g.top + g.availH / 2);
    ctx.restore();
    return;
  }

  const total = w.items.length;
  const totalPages = Math.max(1, Math.ceil(total / g.perPage));
  if (typeof w.page !== "number" || !isFinite(w.page)) w.page = 0;
  w.page = Math.max(0, Math.min(totalPages - 1, w.page));
  const start = w.page * g.perPage;
  const slice = w.items.slice(start, start + g.perPage);
  w.layout = { ...g, slice, totalPages, start };

  const cw = g.cell;
  const ch = g.cellH;
  const rowH = ch + LABEL_H;
  const center = alignOf(node) === "居中";
  w.rects = [];

  for (let i = 0; i < slice.length; i++) {
    const it = slice[i];
    const c = i % g.cols;
    const r = Math.floor(i / g.cols);
    // 居中时按这一行实际有几张来算偏移，最后一行不满也会居中
    const rowCount = Math.min(g.cols, slice.length - r * g.cols);
    const rowW = rowCount * cw + (rowCount - 1) * GAP;
    const off = center ? Math.max(0, (g.availW - rowW) / 2) : 0;
    const x = PAD + off + c * (cw + GAP);
    const y = g.top + r * (rowH + GAP);
    w.rects.push({ x, y, w: cw, h: ch, idx: i });

    // ---- 图片区：统一竖屏框，contain 完整显示，横图上下留黑边 ----
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, cw, ch);
    ctx.clip();
    ctx.fillStyle = "#0b0b0f";
    ctx.fillRect(x, y, cw, ch);

    const img = w.thumbs[thumbKey(it)];
    if (img && img.complete && img.naturalWidth) {
      const s = Math.min(cw / img.naturalWidth, ch / img.naturalHeight);
      const dw = img.naturalWidth * s;
      const dh = img.naturalHeight * s;
      ctx.drawImage(img, x + (cw - dw) / 2, y + (ch - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = "rgba(255,255,255,.16)";
      ctx.font = "10px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("载入中", x + cw / 2, y + ch / 2);
    }
    ctx.restore();

    // ---- 边框 + 文件名 ----
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,.07)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);

    ctx.fillStyle = "rgba(255,255,255,.62)";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const maxChars = Math.max(6, Math.floor(cw / 6.2));
    const nm = it.filename.length > maxChars
      ? it.filename.slice(0, maxChars - 1) + "…"
      : it.filename;
    ctx.fillText(nm, x, y + ch + 3);
    ctx.restore();
  }

  // ---- 底部翻页条 ----
  const barY = node.size[1] - 26;
  const btnW = 94;
  const btnH = 20;
  const canPrev = w.page > 0;
  const canNext = w.page < totalPages - 1;
  const from = start + 1;
  const to = Math.min(total, start + g.perPage);
  w.nav = null;

  const drawBtn = (bx, label, enabled) => {
    ctx.save();
    ctx.globalAlpha = enabled ? 1 : 0.32;
    ctx.fillStyle = "rgba(255,255,255,.07)";
    ctx.strokeStyle = "rgba(255,255,255,.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(bx + 0.5, barY + 0.5, btnW - 1, btnH - 1);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.82)";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + btnW / 2, barY + btnH / 2 + 0.5);
    ctx.restore();
  };

  if (totalPages > 1) {
    drawBtn(PAD, "◀ 上一页", canPrev);
    drawBtn(node.size[0] - PAD - btnW, "下一页 ▶", canNext);
    w.nav = {
      prev: { x: PAD, y: barY, w: btnW, h: btnH, on: canPrev },
      next: { x: node.size[0] - PAD - btnW, y: barY, w: btnW, h: btnH, on: canNext },
    };
  }

  ctx.save();
  ctx.fillStyle = "rgba(255,255,255,.45)";
  ctx.font = "11px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`第 ${w.page + 1}/${totalPages} 页 · ${from}-${to} / ${total}`, node.size[0] / 2, barY + btnH / 2);
  ctx.restore();
}

function hitCell(node, pos) {
  const w = wallOf(node);
  if (!w.rects || !w.rects.length) return null;
  const L = w.layout;
  if (!L) return null;
  for (const r of w.rects) {
    if (pos[0] >= r.x && pos[0] <= r.x + r.w && pos[1] >= r.y && pos[1] <= r.y + r.h) {
      return L.slice[r.idx] || null;
    }
  }
  return null;
}

/* ---------------- 全屏查看器 ---------------- */

let viewerEl = null;
let viewerCleanup = null;
let bigList = null;
let bigIdx = 0;
let bigNode = null;
let vScale = 1;
let vTx = 0;
let vTy = 0;

// 从墙上移除当前这张（同步后端清单，拼图就不会再拼它）
function viewerDelete() {
  const node = bigNode;
  if (!node || !bigList) return;
  const it = bigList[bigIdx];
  if (!it) return;

  const w = wallOf(node);
  fetch("/sai-wall/remove", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      node: node.id,
      filename: it.filename,
      subfolder: it.subfolder || "",
    }),
  }).catch(() => { /* 后端没通也只影响拼图清单 */ });

  w.items = w.items.filter(
    (x) => !(x.filename === it.filename && (x.subfolder || "") === (it.subfolder || "")));
  if (w.thumbs) delete w.thumbs[thumbKey(it)];
  bigList = w.items;
  node.setDirtyCanvas(true, true);

  if (!w.items.length) { closeViewer(); return; }
  bigIdx = Math.min(bigIdx, w.items.length - 1);
  const next = w.items[bigIdx];
  closeViewer();
  openViewer(next, w.items, bigIdx, node);
}

function closeViewer() {
  if (!viewerEl) return;
  if (viewerCleanup) { viewerCleanup(); viewerCleanup = null; }
  viewerEl.remove();
  viewerEl = null;
}

function openViewer(it, list, idx, node) {
  closeViewer();
  if (node) bigNode = node;
  if (list && list.length) { bigList = list; bigIdx = typeof idx === "number" ? idx : 0; }
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.94);display:flex;" +
    "align-items:center;justify-content:center;overflow:hidden;";

  const img = document.createElement("img");
  img.src = rawViewUrl(it);
  img.style.cssText =
    "max-width:none;max-height:none;cursor:grab;user-select:none;" +
    "transform-origin:center center;box-shadow:0 10px 40px rgba(0,0,0,.6);";

  const hint = document.createElement("div");
  hint.style.cssText =
    "position:absolute;bottom:18px;left:50%;transform:translateX(-50%);color:#9aa1a9;" +
    "font-size:12px;background:rgba(0,0,0,.5);padding:4px 12px;border-radius:12px;pointer-events:none;";
  hint.textContent = (it.filename || "") + "  ·  滚轮缩放 · 拖动平移 · 点空白关闭";

  box.append(img, hint);
  document.body.appendChild(box);
  viewerEl = box;
  vScale = 1; vTx = 0; vTy = 0;

  const apply = () => {
    img.style.transform = `translate(${vTx}px, ${vTy}px) scale(${vScale})`;
  };

  img.onload = () => {
    const r = Math.min(
      (window.innerWidth * 0.94) / img.naturalWidth,
      (window.innerHeight * 0.92) / img.naturalHeight,
      1
    );
    img.style.width = Math.round(img.naturalWidth * r) + "px";
    img.style.height = "auto";
    img.__fit = r || 1;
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
    drag.moved = true;
    apply();
  };
  const onUp = () => {
    if (!drag) return;
    drag = null;
    img.style.cursor = "grab";
  };

  img.addEventListener("mousedown", (e) => {
    drag = { x: e.clientX - vTx, y: e.clientY - vTy, moved: false };
    img.style.cursor = "grabbing";
    e.preventDefault();
  });

  // 单击不做事（避免拖拽结束误触发），双击在「适应」和「100%」之间切换
  img.ondblclick = (e) => {
    e.stopPropagation();
    if (vScale > 1.02) {
      vScale = 1;
      vTx = 0;
      vTy = 0;
    } else {
      vScale = 1 / (img.__fit || 1);
    }
    apply();
  };

  box.onclick = (e) => { if (e.target === box) closeViewer(); };

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeViewer();
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (!bigList || bigList.length < 2) return;
      e.preventDefault();
      e.stopPropagation();
      bigIdx = (bigIdx + (e.key === "ArrowRight" ? 1 : -1) + bigList.length) % bigList.length;
      const next = bigList[bigIdx];
      closeViewer();
      if (next) openViewer(next, bigList, bigIdx, bigNode);
      return;
    }
    // Delete 只从墙上移除这张图，绝不能让它冒泡到画布（否则会把节点删掉）
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      viewerDelete();
    }
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  // 捕获阶段拦：先于画布拿到按键，Delete 才不会删节点
  document.addEventListener("keydown", onKey, true);

  viewerCleanup = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    document.removeEventListener("keydown", onKey, true);
  };
}

/* ---------------- 注册 ---------------- */

app.registerExtension({
  name: "comfy.sai.wall",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIImageWall") return;

    // 阻止 ComfyUI 自带的预览把原图再铺一层到节点上（会和我们的网格打架）
    nodeType.prototype.onExecuted = function () {
      this.imgs = null;
      this.images = null;
      this.imageRects = null;
      // 不调用原实现，图片由 wall.js 自己画
    };

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated ? onCreated.apply(this, arguments) : undefined;
      const node = this;
      wallOf(node);

      // 这几个控件一改就重绘
      ["thumb_size", "columns", "align", "keep"].forEach((nm) => {
        const w = widgetOf(node, nm);
        if (!w) return;
        const oc = w.callback;
        w.callback = function () {
          const ret = oc ? oc.apply(this, arguments) : undefined;
          node.setDirtyCanvas(true, true);
          return ret;
        };
      });

      // 清除按钮：从前端和后端清单里一起剔掉前 N 张
      node.addWidget("button", "🗑 清除前 N 张", null, async () => {
        const cw = widgetOf(node, "clear_count");
        const n = Math.max(0, Number((cw && cw.value) || 0));
        const w = wallOf(node);
        if (n <= 0) { toast("清除数量要大于 0"); return; }
        if (!w.items.length) { toast("墙上已经没有图了"); return; }
        const cnt = Math.min(n, w.items.length);
        try {
          await fetch("/sai-wall/clear", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ node: node.id, count: cnt }),
          });
        } catch (e) { /* 后端没通也不影响前端显示 */ }
        w.items = w.items.slice(cnt);
        w.page = 0;
        w.thumbs = {};
        w.items.forEach((it) => loadThumb(node, it));
        node.setDirtyCanvas(true, true);
        toast(`已清除 ${cnt} 张，剩 ${w.items.length} 张`);
      });

      setTimeout(() => {
        if (node.size[1] < 460) {
          node.setSize([Math.max(node.size[0], 560), 460]);
        }
      }, 60);

      return r;
    };

    const od = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function (ctx) {
      if (od) od.apply(this, arguments);
      drawWall(this, ctx);
    };

    const omd = nodeType.prototype.onMouseDown;
    nodeType.prototype.onMouseDown = function (e, pos) {
      const w = wallOf(this);
      const L = w.layout;
      const tp = L ? (L.totalPages || 1) : 1;

      // 翻页按钮优先
      if (w.nav) {
        if (w.nav.prev.on && inRect(pos, w.nav.prev)) {
          w.page = Math.max(0, (w.page || 0) - 1);
          this.setDirtyCanvas(true, true);
          return true;
        }
        if (w.nav.next.on && inRect(pos, w.nav.next)) {
          w.page = Math.min(tp - 1, (w.page || 0) + 1);
          this.setDirtyCanvas(true, true);
          return true;
        }
      }

      const it = hitCell(this, pos);
      if (it) {
        openViewer(it, w.items, w.items.indexOf(it), this);
        return true;
      }
      return omd ? omd.apply(this, arguments) : false;
    };

    const omw = nodeType.prototype.onMouseWheel;
    nodeType.prototype.onMouseWheel = function (e, pos, delta) {
      const w = wallOf(this);
      const L = w.layout;
      if (!L || !w.items.length) return omw ? omw.apply(this, arguments) : false;
      if (pos[1] < L.top) return omw ? omw.apply(this, arguments) : false;
      const tp = L.totalPages || 1;
      if (tp <= 1) return true;
      w.page = Math.min(tp - 1, Math.max(0, (w.page || 0) + (delta > 0 ? 1 : -1)));
      this.setDirtyCanvas(true, true);
      return true;
    };
  },
});

// 执行完成后刷新节点里的图片墙
api.addEventListener("executed", (e) => {
  const d = e && e.detail;
  if (!d) return;
  const nid = String(d.node != null ? d.node : d.display_node);
  const node = (app.graph?._nodes || []).find((n) => String(n.id) === nid);
  if (!node || node.type !== "SAIImageWall") return;
  // 后端用的是自定义 key sai_images，避免 ComfyUI 自带预览抢着画
  const imgs = (d.output && (d.output.sai_images || d.output.images)) || [];
  if (!imgs.length) return;
  const w = wallOf(node);
  const seen = new Set();
  const items = [];
  for (const x of imgs) {
    const key = `${x.type || "temp"}|${x.subfolder || ""}|${x.filename}`;
    if (!x.filename || seen.has(key)) continue;
    seen.add(key);
    items.push({ filename: x.filename, subfolder: x.subfolder || "", type: x.type || "temp" });
  }
  if (!items.length) return;
  if (keepOf(node)) {
    // 保留历史：新图排前面，旧图接在后面，同名不重复
    const existed = new Set(w.items.map(thumbKey));
    const fresh = items.filter((it) => !existed.has(thumbKey(it)));
    w.items = fresh.concat(w.items);
    fresh.forEach((it) => loadThumb(node, it));
  } else {
    w.items = items;
    w.thumbs = {};
    w.items.forEach((it) => loadThumb(node, it));
  }
  w.page = 0;
  node.setDirtyCanvas(true, true);
  // ComfyUI 可能在同一个事件里又给节点塞了 imgs（自带预览），下一拍清掉
  setTimeout(() => {
    try {
      node.imgs = null;
      node.images = null;
      node.imageRects = null;
    } catch (e) { /* 忽略 */ }
  }, 0);
});

// 提交任务前，把拼图的 files 输入替换成图片墙「此刻」的真实清单。
// 删图之后图片墙会被 ComfyUI 缓存跳过，不重跑；这里直接改 prompt，
// 拼图就能立刻拿到删干净的清单。
if (app && app.graphToPrompt && !app.__saiWallPatched) {
  app.__saiWallPatched = true;
  const origGTP = app.graphToPrompt.bind(app);
  app.graphToPrompt = async function (...args) {
    const res = await origGTP(...args);
    try {
      const nodes = app.graph?._nodes || [];
      for (const n of nodes) {
        if (n.type !== "SAIImageGrid") continue;
        const inp = (n.inputs || []).find((i) => i.name === "files");
        if (!inp || inp.link == null) continue;
        const link = app.graph.links[inp.link];
        if (!link) continue;
        const src = app.graph.getNodeById(link.origin_id);
        if (!src || src.type !== "SAIImageWall") continue;
        const wall = src.__wall;
        if (!wall || !wall.items) continue;
        const list = wall.items.map((x) => ({
          filename: x.filename,
          subfolder: x.subfolder || "",
          type: x.type || "temp",
        }));
        const pn = res.output && res.output[n.id];
        if (pn && pn.inputs) pn.inputs.files = JSON.stringify(list);
      }
    } catch (e) { /* 任何异常都按原样提交 */ }
    return res;
  };
}
