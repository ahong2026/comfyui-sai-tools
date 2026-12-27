import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI 图像加载：图库按钮 + 预览 + 上一张/下一张 + Ctrl+C/Ctrl+V

const widgetOf = (node, name) => (node.widgets || []).find((w) => w.name === name);

const NAV_H = 26;          // 导航条占用高度
const NAV_PAD = 8;         // 导航条下方留白
const MAX_PREVIEW_H = 820;  // 预览最大高度（超出等比缩小，不变形）

// 纯控件区高度（不含我们额外加的导航条）
function baseH(node) {
  if (typeof node.__saiRawCompute === "function") {
    const s = node.__saiRawCompute();
    if (s && s[1]) return s[1];
  }
  return node.computeSize()[1];
}

function navGeom(node) {
  const base = node.__saiBase != null ? node.__saiBase : baseH(node);
  const pad = 8;
  const w = node.size[0] - pad * 2;
  const half = (w - 6) / 2;
  const h = 22;
  // 节点被压矮时，把导航条收回节点内部，绝不画到框外
  const idealY = base + 3;
  const maxY = node.size[1] - h - 6;
  const y = Math.max(0, Math.min(idealY, maxY));
  return {
    y,
    h,
    previewTop: y + h + pad,
    l: { x: pad, w: half },
    r: { x: pad + half + 6, w: half },
  };
}

// 用户手动拖过节点尺寸 → 之后一律不再自动撑高
function isUserSized(node) {
  return !!(node.properties && node.properties.__saiUserSized);
}

// 程序主动改尺寸：记下本次高度，供 onDrawForeground 判断是否为手动拖拽
function applySize(node, h, w) {
  node.setSize([w != null ? w : node.size[0], h]);
  node.__saiAutoH = node.size[1];
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawNav(node, ctx) {
  const g = navGeom(node);
  const btn = (x, w, label) => {
    ctx.save();
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    roundRect(ctx, x, g.y, w, g.h, 4);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.13)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.70)";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w / 2, g.y + g.h / 2);
    ctx.restore();
  };
  btn(g.l.x, g.l.w, "◀ 上一张");
  btn(g.r.x, g.r.w, "下一张 ▶");
}

function uploadFile(node) {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "image/png,image/jpeg,image/webp,image/bmp";
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append("image", f);
    fd.append("type", "input");
    fd.append("overwrite", "true");
    try {
      const d = await fetch("/upload/image", { method: "POST", body: fd }).then((r) => r.json());
      if (!d || !d.name) { toast("上传失败"); return; }
      const img = widgetOf(node, "image");
      const src = widgetOf(node, "source");
      if (img) img.value = d.subfolder ? `${d.subfolder}/${d.name}` : d.name;
      if (src) src.value = "input";
      node.__saiBase = baseH(node);
      refresh(node);
      toast("已上传：" + d.name);
    } catch (e) {
      toast("上传失败：" + (e.message || e));
    }
  };
  inp.click();
}

function toast(msg) {
  const el = document.createElement("div");
  el.textContent = msg;
  el.style.cssText =
    "position:fixed;left:50%;bottom:64px;transform:translateX(-50%);background:#2c2c34;" +
    "border:1px solid #4a4a55;color:#eee;padding:8px 16px;border-radius:8px;font-size:13px;" +
    "z-index:99999;font-family:system-ui,sans-serif;pointer-events:none;box-shadow:0 4px 16px rgba(0,0,0,.4)";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2000);
}

function openGallery(node) {
  const src = widgetOf(node, "source");
  const dir = widgetOf(node, "directory");
  const img = widgetOf(node, "image");
  const q = new URLSearchParams({
    node: String(node.id),
    source: src ? String(src.value) : "output",
    dir: dir ? String(dir.value) : "",
    sel: img ? String(img.value) : "",
  });
  const url = "/sai-img/gallery?" + q.toString();
  const sw = Math.max(1200, (screen.availWidth || 1520) - 4);
  const sh = Math.max(800, (screen.availHeight || 960) - 4);
  const feat = `width=${sw},height=${sh},left=0,top=0,menubar=no,toolbar=no,location=no,status=no`;
  const win = window.open(url, "sai_gallery", feat);
  if (!win) {
    window.open(url, "_blank");
  } else {
    // 浏览器不允许直接最大化，这里撑到整个可用屏幕
    try {
      win.moveTo(0, 0);
      win.resizeTo(sw, sh);
      win.focus();
    } catch (e) { /* 忽略 */ }
  }
}

function drawPlaceholder(node, ctx) {
  const pad = 8;
  const w = node.size[0] - pad * 2;
  const top = navGeom(node).previewTop;
  const h = node.size[1] - top - pad - 2;
  if (h < 24) return;
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(pad, top, w, h);
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(255,255,255,0.34)";
  ctx.font = "12px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(node.__saiInfo || "未选择图片 · 点上方按钮打开图库 / Ctrl+V 粘贴", node.size[0] / 2, top + h / 2);
  ctx.restore();
}

function setPreview(node, url, noResize) {
  if (node.__saiBase == null) node.__saiBase = baseH(node);
  node.__saiUrl = url;
  const auto = !noResize && !isUserSized(node);   // 用户定过尺寸 / 手动切换 → 一律不动高度
  if (!url) {
    node.__saiImg = null;
    const minH = node.__saiBase + NAV_H + 110;
    if (auto && node.size[1] < minH) applySize(node, minH);
    node.setDirtyCanvas(true, true);
    return;
  }
  const img = new Image();
  img.onload = () => {
    node.__saiImg = img;
    const pad = 8;
    const w = Math.max(node.size[0], 280) - pad * 2;
    const ratio = img.naturalHeight / img.naturalWidth;
    const base = node.__saiBase != null ? node.__saiBase : baseH(node);
    // 按比例缩放：宽度超出时缩宽，高度超上限时缩高，绝不变形
    const dh = Math.min(w * ratio, MAX_PREVIEW_H);
    const needH = base + NAV_H + dh + pad * 2 + 22;
    if (auto && node.size[1] < needH) {
      applySize(node, needH, Math.max(node.size[0], 280));
    }
    node.setDirtyCanvas(true, true);
  };
  img.onerror = () => { node.__saiImg = null; node.setDirtyCanvas(true, true); };
  img.src = url;
}

// allowResize=false：只刷新预览，绝不改节点尺寸（默认行为）
async function refresh(node, allowResize) {
  const noResize = !allowResize;
  // 每次刷新都重算控件高度，避免用旧值把预览画到节点外
  node.__saiBase = baseH(node);
  const rnd = widgetOf(node, "random");
  if (rnd && rnd.value) {
    try {
      const st = await fetch("/sai-img/state?node=" + encodeURIComponent(node.id)).then((r) => r.json());
      if (st.total) {
        node.__saiInfo = `🎲 第 ${st.round} 轮 · 剩余 ${st.left}/${st.total}`;
        node.__saiDims = st.dims || "";
        setPreview(node, st.last ? "/sai-img/thumb?w=640&p=" + encodeURIComponent(st.last) : "", noResize);
      } else {
        node.__saiInfo = "🎲 随机已开 · 跑一次后显示进度";
        node.__saiDims = "";
        setPreview(node, "", noResize);
      }
    } catch (e) {
      node.__saiInfo = "🎲 随机已开";
      node.__saiDims = "";
      setPreview(node, "", noResize);
    }
    return;
  }

  const img = widgetOf(node, "image");
  const src = widgetOf(node, "source");
  const dir = widgetOf(node, "directory");
  const v = String((img && img.value) || "").trim();
  if (!v) {
    node.__saiInfo = "";
    setPreview(node, "", noResize);
    return;
  }
  const qs = new URLSearchParams({
    image: v,
    source: src ? String(src.value) : "output",
    dir: dir ? String(dir.value) : "",
  });
  try {
    const d = await fetch("/sai-img/resolve?" + qs.toString()).then((r) => r.json());
    if (!d.ok) {
      node.__saiInfo = "找不到：" + v;
      node.__saiDims = "";
      setPreview(node, "", noResize);
      return;
    }
    node.__saiInfo = "";
    node.__saiDims = `${d.w} × ${d.h}`;
    setPreview(node, "/sai-img/thumb?w=640&p=" + encodeURIComponent(d.path), noResize);
  } catch (e) {
    node.__saiInfo = "预览失败";
    node.__saiDims = "";
    setPreview(node, "", noResize);
  }
}

// 上一张 / 下一张
async function step(node, delta) {
  const src = widgetOf(node, "source");
  const dir = widgetOf(node, "directory");
  const sortW = widgetOf(node, "sort");
  const recW = widgetOf(node, "recursive");
  const img = widgetOf(node, "image");
  if (!img) return;
  const qs = new URLSearchParams({
    source: src ? String(src.value) : "output",
    dir: dir ? String(dir.value) : "",
    sort: sortW ? String(sortW.value) : "自然排序",
    recursive: recW && recW.value ? "1" : "0",
  });
  try {
    const d = await fetch("/sai-img/list?" + qs.toString()).then((r) => r.json());
    const items = d.items || [];
    if (!items.length) { toast("这个目录没有图片"); return; }
    const cur = String(img.value || "").trim();
    let idx = items.findIndex((x) => x.path === cur || x.name === cur);
    if (idx < 0) idx = delta > 0 ? 0 : items.length - 1;
    else idx = (idx + delta + items.length) % items.length;
    const it = items[idx];
    img.value = it.path;
    node.__saiBase = baseH(node);
    refresh(node);   // 手动切换：绝不改节点尺寸
    toast(`${idx + 1} / ${items.length} · ${it.name}`);
  } catch (e) {
    toast("切换失败：" + e.message);
  }
}

function targetNode() {
  const hovered = window.__saiHover;
  if (hovered && hovered.type === "SAIImageLoader") return hovered;
  const sel = Object.values(app.canvas?.selected_nodes || {}).filter(
    (n) => n && n.type === "SAIImageLoader"
  );
  return sel.length === 1 ? sel[0] : null;
}

app.registerExtension({
  name: "comfy.sai.imageloader",
  setup() {
    const refreshAll = () => {
      setTimeout(() => {
        for (const n of app.graph?._nodes || []) {
          if (n.type === "SAIImageLoader") refresh(n);
        }
      }, 300);
    };
    api.addEventListener("executed", refreshAll);
    api.addEventListener("execution_success", refreshAll);
    api.addEventListener("execution_error", refreshAll);
  },

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIImageLoader") return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated ? onCreated.apply(this, arguments) : undefined;
      const node = this;

      node.addWidget("button", "📂 打开图库（搜索 / 缩放 / 删除）", null, () => openGallery(node));
      node.addWidget("button", "⬆ 上传图片", null, () => uploadFile(node));

      // 节点最小高度 = 控件区 + 导航条：压到最扁时「上一张/下一张」仍在框内可点
      if (!node.__saiRawCompute) {
        node.__saiRawCompute = node.computeSize.bind(node);
        node.computeSize = function (out) {
          const s = node.__saiRawCompute();
          const size = [s[0], s[1] + NAV_H + NAV_PAD + 2];
          if (out) { out[0] = size[0]; out[1] = size[1]; return out; }
          return size;
        };
      }

      // 控件变化自动刷新（防抖）
      ["image", "source", "directory", "random"].forEach((nm) => {
        const w = widgetOf(node, nm);
        if (!w) return;
        const oc = w.callback;
        w.callback = function () {
          const ret = oc ? oc.apply(this, arguments) : undefined;
          clearTimeout(node.__saiTimer);
          node.__saiTimer = setTimeout(() => refresh(node), 400);
          return ret;
        };
      });

      // 鼠标悬停标记，供 Ctrl+C / Ctrl+V / ←→ 判断目标
      const oe = node.onMouseEnter;
      node.onMouseEnter = function () {
        window.__saiHover = this;
        if (oe) oe.apply(this, arguments);
      };
      const ol = node.onMouseLeave;
      node.onMouseLeave = function () {
        if (window.__saiHover === this) window.__saiHover = null;
        if (ol) ol.apply(this, arguments);
      };

      const od = node.onMouseDown;
      node.onMouseDown = function (e, pos) {
        const g = navGeom(this);
        if (pos[1] >= g.y - 2 && pos[1] <= g.y + g.h + 2) {
          if (pos[0] >= g.l.x && pos[0] <= g.l.x + g.l.w) { step(this, -1); return true; }
          if (pos[0] >= g.r.x && pos[0] <= g.r.x + g.r.w) { step(this, 1); return true; }
        }
        return od ? od.apply(this, arguments) : false;
      };

      const origDraw = node.onDrawForeground;
      node.onDrawForeground = function (ctx) {
        if (origDraw) origDraw.apply(this, arguments);
        // 高度被人手动拖过 → 记住，之后换图不再自动撑高（存进 properties，随工作流保存）
        if (this.flags && this.flags.collapsed) {
          this.__saiSkipSize = true;
        } else if (this.__saiSkipSize) {
          this.__saiSkipSize = false;
          this.__saiAutoH = this.size[1];
        } else if (this.__saiAutoH != null && Math.abs(this.size[1] - this.__saiAutoH) > 2) {
          this.properties = this.properties || {};
          this.properties.__saiUserSized = true;
          this.__saiAutoH = this.size[1];
        }
        if (this.flags && this.flags.collapsed) return;
        drawNav(this, ctx);
        const img = this.__saiImg;
        if (!img || !img.complete || !img.naturalWidth) {
          drawPlaceholder(this, ctx);
          return;
        }
        const pad = 8;
        const iw = this.size[0] - pad * 2;
        const top = navGeom(this).previewTop;
        const availH = this.size[1] - top - pad - 18;
        if (availH < 24) return;   // 用户把节点压扁了：只留导航条，不画多余文字
        const ratio = img.naturalHeight / img.naturalWidth;
        let dw = iw, dh = iw * ratio;
        // 以「可用区域」为准：宽或高任一超出都等比缩，绝不变形、绝不越界
        if (dh > availH) { dh = availH; dw = dh / ratio; }
        if (dw > iw) { dw = iw; dh = dw * ratio; }
        const x = pad + (iw - dw) / 2;            // 等比缩放后居中
        // 先补一层节点底色，图片缩小后周围不会露出画布
        ctx.save();
        ctx.fillStyle = this.bgcolor || "#2a2a2e";
        ctx.fillRect(pad, top, iw, Math.max(availH, dh));
        ctx.restore();
        ctx.drawImage(img, x, top, dw, dh);
        if (this.__saiInfo || this.__saiDims) {
          ctx.save();
          ctx.fillStyle = "rgba(255,255,255,0.42)";
          ctx.font = "11px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          const hasDims = !!this.__saiDims;
          const yInfo = Math.min(top + dh + 4, this.size[1] - (hasDims ? 28 : 16));
          if (this.__saiInfo) ctx.fillText(this.__saiInfo, this.size[0] / 2, yInfo);
          if (hasDims) {
            ctx.fillStyle = "rgba(255,255,255,.66)";
            ctx.fillText(this.__saiDims, this.size[0] / 2, yInfo + 13);
          }
          ctx.restore();
        }
      };

      // 记下当前高度作为「程序设定值」基准，之后高度一变就说明是用户手动拖的
      if (node.__saiAutoH == null) node.__saiAutoH = node.size[1];

      setTimeout(() => {
        node.__saiBase = baseH(node);
        refresh(node, true);   // 新建节点：给一次默认高度
      }, 80);
      return r;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure ? onConfigure.apply(this, arguments) : undefined;
      const node = this;
      // 工作流里带出来的尺寸不算「用户手动拖拽」，先对齐基准再跳过一帧检测
      node.__saiAutoH = node.size[1];
      node.__saiSkipSize = true;
      setTimeout(() => {
        node.__saiAutoH = node.size[1];
        node.__saiBase = baseH(node);
        refresh(node, true);   // 载入工作流：用户没定过尺寸才自适应
      }, 200);
      return r;
    };
  },
});

// 图库回填
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.type !== "sai-pick") return;
  const node = (app.graph?._nodes || []).find((n) => String(n.id) === String(d.nodeId));
  if (!node) return;
  const img = widgetOf(node, "image");
  const src = widgetOf(node, "source");
  const dir = widgetOf(node, "directory");
  if (img) img.value = d.path;
  if (src && d.source) src.value = d.source;
  if (dir && d.dir) dir.value = d.dir;
  node.__saiBase = baseH(node);
  refresh(node);
  app.graph.setDirtyCanvas(true, true);
});

// ← / → 切换（鼠标悬停或单选该节点时）
window.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const t = e.target;
  if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
  const node = targetNode();
  if (!node) return;
  e.preventDefault();
  e.stopPropagation();
  step(node, e.key === "ArrowRight" ? 1 : -1);
}, true);

// Ctrl+C 复制图片
document.addEventListener("copy", async (e) => {
  const node = targetNode();
  if (!node) return;
  const img = widgetOf(node, "image");
  const v = String((img && img.value) || "").trim();
  if (!v) return;
  e.preventDefault();
  e.stopPropagation();
  try {
    const r = await fetch("/sai-img/raw?p=" + encodeURIComponent(v));
    if (!r.ok) throw new Error("读不到原图");
    const blob = await r.blob();
    const type = blob.type || "image/png";
    await navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);
    toast("已复制图片到剪贴板");
  } catch (err) {
    toast("复制失败：" + (err.message || err));
  }
}, true);

// Ctrl+V 粘贴图片
document.addEventListener("paste", async (e) => {
  const node = targetNode();
  if (!node) return;
  const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
  const hit = items.find((x) => x.type && x.type.startsWith("image/"));
  if (!hit) return;
  e.preventDefault();
  e.stopPropagation();

  const file = hit.getAsFile();
  if (!file) return;
  const dataUrl = await new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.readAsDataURL(file);
  });

  const src = widgetOf(node, "source");
  const dir = widgetOf(node, "directory");
  const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg");

  try {
    const d = await fetch("/sai-img/paste", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: dataUrl,
        ext,
        source: src ? String(src.value) : "input",
        dir: dir ? String(dir.value) : "",
      }),
    }).then((r) => r.json());
    if (!d.ok) { toast("粘贴失败：" + (d.error || "")); return; }
    const img = widgetOf(node, "image");
    if (img) img.value = d.path;
    node.__saiBase = baseH(node);
    refresh(node);
    toast("已粘贴：" + d.name);
  } catch (err) {
    toast("粘贴失败：" + (err.message || err));
  }
}, true);

// ---------------------------------------------------------------- 快捷参数节点

app.registerExtension({
  name: "comfy.sai.quick",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name === "SAISeed") {
      const onCreated = nodeType.prototype.onNodeCreated;
      nodeType.prototype.onNodeCreated = function () {
        const r = onCreated ? onCreated.apply(this, arguments) : undefined;
        const node = this;
        const seedW = () => widgetOf(node, "seed");
        const ctrlW = () => widgetOf(node, "control_after_generate");

        node.addWidget("button", "🎲 每次随机", null, () => {
          const w = seedW();
          if (w) w.value = -1;
          const c = ctrlW();
          if (c) c.value = "randomize";
          node.setDirtyCanvas(true, true);
          toast("随机模式：框里显示 -1，每次执行换种子");
        });

        node.addWidget("button", "🎲 新固定随机", null, () => {
          const w = seedW();
          if (w) w.value = Math.floor(Math.random() * 1e15);
          const c = ctrlW();
          if (c) c.value = "fixed";
          node.setDirtyCanvas(true, true);
          toast("已生成新种子并固定");
        });

        const lastBtn = node.addWidget("button", "♻️ 等待执行", null, () => {
          if (node.__saiLastSeed == null) {
            toast("还没有执行过，先跑一次");
            return;
          }
          const w = seedW();
          if (w) w.value = node.__saiLastSeed;
          const c = ctrlW();
          if (c) c.value = "fixed";
          node.setDirtyCanvas(true, true);
          toast("已固定为上次的种子：" + node.__saiLastSeed);
        });
        node.__saiSeedBtn = lastBtn;

        return r;
      };
      return;
    }

    if (nodeData.name !== "SAIPromptText" && nodeData.name !== "SAINegativePrompt") return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated ? onCreated.apply(this, arguments) : undefined;
      const node = this;

      node.addWidget("button", "📋 从剪贴板粘贴", null, async () => {
        try {
          const t = await navigator.clipboard.readText();
          const w = widgetOf(node, "text");
          if (w) { w.value = t; node.setDirtyCanvas(true, true); }
          toast("已粘贴 " + String(t || "").length + " 个字符");
        } catch (e) {
          toast("读不到剪贴板（浏览器权限，试试 Ctrl+V）");
        }
      });

      node.addWidget("button", "📄 复制到剪贴板", null, async () => {
        const w = widgetOf(node, "text");
        try {
          await navigator.clipboard.writeText(String((w && w.value) || ""));
          toast("已复制到剪贴板");
        } catch (e) {
          toast("复制失败");
        }
      });

      // 新建时给一次合适的高度（之后用户拖过就不再自动改）
      setTimeout(() => {
        if (node.size[1] < 240) {
          node.setSize([Math.max(node.size[0], 400), 240]);
          node.__saiAutoH = node.size[1];
        }
      }, 60);

      return r;
    };
  },
});

// 图库「应用到节点」：把选中图片的参数写回画布上的 SAI 节点
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.type !== "sai-apply") return;
  const p = d.data || {};
  const hit = [];
  for (const n of app.graph?._nodes || []) {
    if (!n) continue;
    if (n.type === "SAIPromptText" && p.prompt) {
      const w = widgetOf(n, "text");
      if (w) { w.value = p.prompt; hit.push("提示词"); }
    } else if (n.type === "SAINegativePrompt" && p.negative) {
      const w = widgetOf(n, "text");
      if (w) { w.value = p.negative; hit.push("负面提示词"); }
    } else if (n.type === "SAISize") {
      const ww = widgetOf(n, "width");
      const hh = widgetOf(n, "height");
      if (p.width && ww) { ww.value = Math.round(p.width); hit.push("宽度"); }
      if (p.height && hh) { hh.value = Math.round(p.height); hit.push("高度"); }
    } else if (n.type === "SAISampler" && p.sampler) {
      const w = widgetOf(n, "sampler_name");
      if (w) { w.value = p.sampler; hit.push("采样器"); }
    } else if (n.type === "SAIScheduler" && p.scheduler) {
      const w = widgetOf(n, "scheduler");
      if (w) { w.value = p.scheduler; hit.push("调度器"); }
    } else if (n.type === "SAISeed" && p.seed) {
      const w = widgetOf(n, "seed");
      if (w) { w.value = Number(p.seed); hit.push("种子"); }
    }
  }
  app.graph.setDirtyCanvas(true, true);
  if (hit.length) toast("已应用到：" + hit.join("、"));
  else toast("画布上没有可写入的 SAI 节点");
});

// SAISeed：记下每次真正执行的种子，供「♻️ 用上次的种子」按钮回填
api.addEventListener("executed", (e) => {
  const d = e && e.detail;
  if (!d) return;
  const nid = String(d.node != null ? d.node : d.display_node);
  const node = (app.graph?._nodes || []).find((n) => String(n.id) === nid);
  if (!node || node.type !== "SAISeed") return;
  const arr = d.output && d.output.seed;
  if (!arr || !arr.length) return;
  node.__saiLastSeed = arr[0];
  if (node.__saiSeedBtn) {
    node.__saiSeedBtn.name = `♻️ ${arr[0]}`;
  }
  // 随机模式下让 seed 框保持 -1（ComfyUI 提交时会把它填成新随机数，这里改回去）
  const ctrl = widgetOf(node, "control_after_generate");
  const sw = widgetOf(node, "seed");
  const isRandomMode = !ctrl || /random/i.test(String(ctrl.value || ""));
  if (isRandomMode && sw) {
    sw.value = -1;
  }
  node.setDirtyCanvas(true, true);
});

// 图库右键「作为节点插入到工作流」：在鼠标位置放一个 LoadImage
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.type !== "sai-insert-node") return;
  const info = d.data || {};
  try {
    const n = LiteGraph.createNode("LoadImage");
    if (!n) { toast("创建图片节点失败"); return; }
    const p = app.canvas.graph_mouse || [0, 0];
    n.pos = [p[0] || 0, p[1] || 0];
    app.graph.add(n);
    const w = widgetOf(n, "image");
    if (w) w.value = info.name || "";
    app.graph.setDirtyCanvas(true, true);
    toast("已插入图片节点：" + (info.name || ""));
  } catch (err) {
    toast("插入失败：" + err);
  }
});

// 放宽 COMBO 类型连线：SAI 采样器/调度器输出 COMBO，
// 要能接到 KSampler 里「右键 → 转为输入」后的下拉插座
try {
  if (typeof LiteGraph !== "undefined" && LiteGraph.isValidConnection) {
    const _origValid = LiteGraph.isValidConnection;
    LiteGraph.isValidConnection = function (a, b) {
      try {
        if (String(a).toUpperCase() === "COMBO" || String(b).toUpperCase() === "COMBO") return true;
      } catch (e) { /* 忽略 */ }
      return _origValid.apply(this, arguments);
    };
  }
} catch (e) { /* 新前端没有全局 LiteGraph，忽略 */ }

// 顺序播放：后端执行完后把「下一张」回传，这里更新 image 框
api.addEventListener("executed", (e) => {
  const d = e && e.detail;
  if (!d) return;
  const seq = d.output && d.output.sai_seq;
  if (!seq || !seq.length) return;
  const nid = String(d.node != null ? d.node : d.display_node);
  const node = (app.graph?._nodes || []).find((n) => String(n.id) === nid);
  if (!node || node.type !== "SAIImageLoader") return;
  const iw = widgetOf(node, "image");
  if (iw) iw.value = seq[0];
  node.setDirtyCanvas(true, true);
  const name = String(seq[0]).split(/[\\/]/).pop();
  toast("顺序播放：" + name);
});
