// SAI 皮肤调色 · 节点内实时预览
// 1) 预览区高度跟随节点（computeSize 只读缓存，测量在 fitH 里做，避免自激）
// 2) 拖 hue_shift / saturation / brightness / strength 实时重绘（双保险：widget callback + 轮询）
// 3) 原图 / 蒙版的像素只在执行后取一次并缓存，每次调色只跑一遍像素循环（384 宽，约 10ms）

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_TYPE = "SAISkinTune";
const PANEL_H = 300;
const MAX_W = 384;          // 内部预览分辨率上限（够看，且逐像素计算够快）
const POLL_MS = 120;        // 参数轮询间隔（callback 失灵时兜底）
const VERSION = "v2026-12-01-0545";

// 参数中文名（ComfyUI 参数级没有 display_name，只能在前端改 widget.label，
// 序列化仍然用 name，所以不影响已保存的工作流）
const LABELS = {
  image: "输入图像",
  mask: "外部蒙版",
  use_person_mask: "只改人像区域",
  skin_preset: "肤色预设",
  tolerance: "宽容度",
  hue_shift: "色相偏移",
  saturation: "饱和度",
  brightness: "明度",
  strength: "强度",
  feather: "羽化",
  cleanup: "补洞",
  hue_center: "色相中心",
  hue_width: "色相宽度",
};

function localize(node) {
  for (const w of node.widgets || []) {
    const t = LABELS[w.name];
    if (t) w.label = t;
  }
  // 输入槽的名字也换成中文（只改显示，不影响连线 / 序列化）
  for (const inp of node.inputs || []) {
    const t = LABELS[inp.name];
    if (t) inp.label = t;
  }
}

function widgetOf(node, name) {
  return (node.widgets || []).find((w) => w.name === name);
}

function numVal(node, name, dflt) {
  const w = widgetOf(node, name);
  const v = w ? Number(w.value) : dflt;
  return Number.isFinite(v) ? v : dflt;
}

// 参数指纹：只要这四个变了就重绘
function paramKey(node) {
  return [numVal(node, "hue_shift", 0), numVal(node, "saturation", 1),
          numVal(node, "brightness", 1), numVal(node, "strength", 1)].join("|");
}

function rgb2hsl(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) * 0.5;
  const d = mx - mn;
  let h = 0;
  let s = 0;
  if (d > 1e-6) {
    s = d / (1 - Math.abs(2 * l - 1) + 1e-9);
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, Math.min(1, Math.max(0, s)), l];
}

function hsl2rgb(h, s, l) {
  h = (((h % 360) + 360) % 360) / 60;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c * 0.5;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 1) { r = c; g = x; }
  else if (h < 2) { r = x; g = c; }
  else if (h < 3) { g = c; b = x; }
  else if (h < 4) { g = x; b = c; }
  else if (h < 5) { r = x; b = c; }
  else { r = c; b = x; }
  return [Math.min(1, Math.max(0, r + m)),
          Math.min(1, Math.max(0, g + m)),
          Math.min(1, Math.max(0, b + m))];
}

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("图片加载失败"));
    im.src = url;
  });
}

function toViewUrl(p) {
  const name = String(p).split(/[\\/]/).pop();
  return api.apiURL("/view?filename=" + encodeURIComponent(name) +
                    "&type=temp&t=" + Date.now());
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

// 缓存原图 + 蒙版像素（只在执行后做一次）
function preparePixels(node) {
  const st = node.__saiSkin;
  if (!st || !st.src || !st.mask) return;
  const sw = st.src.width || 512;
  const sh = st.src.height || 512;
  const iw = Math.max(64, Math.min(MAX_W, sw));
  const ih = Math.max(1, Math.round((sh / sw) * iw));

  const cv = st.canvas;
  cv.width = iw;
  cv.height = ih;
  st.iw = iw;
  st.ih = ih;

  const c1 = document.createElement("canvas");
  c1.width = iw;
  c1.height = ih;
  const x1 = c1.getContext("2d", { willReadFrequently: true });
  x1.drawImage(st.src, 0, 0, iw, ih);
  st.srcData = x1.getImageData(0, 0, iw, ih);

  const c2 = document.createElement("canvas");
  c2.width = iw;
  c2.height = ih;
  const x2 = c2.getContext("2d", { willReadFrequently: true });
  x2.drawImage(st.mask, 0, 0, iw, ih);
  const md = x2.getImageData(0, 0, iw, ih).data;
  const alpha = new Uint8Array(iw * ih);
  for (let i = 0, p = 0; i < md.length; i += 4, p += 1) alpha[p] = md[i];
  st.maskData = alpha;

  st.keys = "";
}

function renderPreview(node) {
  const st = node.__saiSkin;
  if (!st || !st.srcData || !st.maskData) return;

  const key = paramKey(node);
  if (key === st.keys) return;       // 参数没变就不重算
  st.keys = key;

  const hueShift = numVal(node, "hue_shift", 0);
  const sat = numVal(node, "saturation", 1);
  const bri = numVal(node, "brightness", 1);
  const str = Math.max(0, Math.min(1, numVal(node, "strength", 1)));

  const id = new ImageData(new Uint8ClampedArray(st.srcData.data), st.iw, st.ih);
  const d = id.data;
  const md = st.maskData;

  for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
    const a = (md[p] / 255) * str;
    if (a < 0.004) continue;
    const r = d[i] / 255;
    const g = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    const hsl = rgb2hsl(r, g, b);
    const c = hsl2rgb(hsl[0] + hueShift,
                      Math.min(1, hsl[1] * sat),
                      Math.min(1, hsl[2] * bri));
    d[i] = (r * (1 - a) + c[0] * a) * 255;
    d[i + 1] = (g * (1 - a) + c[1] * a) * 255;
    d[i + 2] = (b * (1 - a) + c[2] * a) * 255;
  }
  st.canvas.getContext("2d").putImageData(id, 0, 0);
}

function scheduleRender(node) {
  const st = node.__saiSkin;
  if (!st) return;
  if (st.pending) return;
  st.pending = true;
  requestAnimationFrame(() => {
    st.pending = false;
    try {
      renderPreview(node);
      fitCanvasCss(node);
    } catch (e) { /* 忽略 */ }
  });
}

// 按容器尺寸等比摆 canvas（显式宽高，不依赖 object-fit 的浏览器差异）
function fitCanvasCss(node) {
  const st = node.__saiSkin;
  if (!st || !st.iw || !st.ih) return;
  const bw = Math.max(40, st.box.clientWidth - 6);
  const bh = Math.max(40, st.box.clientHeight - 6);
  const r = st.iw / st.ih;
  let w = bw;
  let h = bw / r;
  if (h > bh) {
    h = bh;
    w = bh * r;
  }
  st.canvas.style.width = Math.floor(w) + "px";
  st.canvas.style.height = Math.floor(h) + "px";
}

function buildUI(node) {
  const box = document.createElement("div");
  box.style.cssText =
    "position:relative;width:100%;height:100%;display:flex;align-items:center;" +
    "justify-content:center;background:#0f0f13;border:1px solid #2c2c35;" +
    "border-radius:6px;box-sizing:border-box;overflow:hidden;";

  const canvas = document.createElement("canvas");
  // 尺寸由 fitCanvasCss 按容器等比设置（不依赖 object-fit）
  canvas.style.cssText = "display:none;";
  box.appendChild(canvas);

  const hint = document.createElement("div");
  hint.textContent = "运行一次后，这里显示实时预览（拖参数会立刻变化）";
  hint.style.cssText =
    "color:#6b7280;font:12px/1.6 'Segoe UI','Microsoft YaHei',sans-serif;" +
    "padding:12px;text-align:center;";
  box.appendChild(hint);

  const st = {
    box, canvas, hint, src: null, mask: null,
    srcData: null, maskData: null, iw: 0, ih: 0,
    keys: "", pending: false, w: null,
    lastW: 0, lastH: 0, lastKey: "",
  };
  node.__saiSkin = st;

  const w = node.addDOMWidget("sai_skin_prev", "div", box, { serialize: false });
  st.w = w;
  if (w) {
    w.__h = 0;
    // computeSize 只读缓存，不在里面测量（否则每帧漂移会把节点撑大）
    w.computeSize = function (width) {
      return [Math.max(160, width || node.size[0]), w.__h || PANEL_H];
    };
  }

  // 面板高度 = 节点高 - 面板顶部 - 8，加硬上限防自激
  const fitH = () => {
    if (!w) return;
    const wrap = box.parentElement;
    if (!wrap) return;
    const t = measureTop(node, wrap);
    if (t <= 10 || t > node.size[1] - 140) return;
    const h = Math.max(160, Math.min(Math.floor(node.size[1] - t - 8),
                                    Math.floor(node.size[1] - 100)));
    if (Math.abs(h - (w.__h || 0)) > 6) {
      w.__h = h;
      try { node.setDirtyCanvas(true, true); } catch (e) { /* 忽略 */ }
    }
  };

  // 轮询：参数变了实时重绘；节点尺寸变了重算面板高度
  st.timer = setInterval(() => {
    try {
      if (node.size[0] !== st.lastW || node.size[1] !== st.lastH || !w.__h) {
        st.lastW = node.size[0];
        st.lastH = node.size[1];
        fitH();
        // 面板高度变了，等布局更新后再摆一次 canvas
        setTimeout(() => { try { fitCanvasCss(node); } catch (e) { /* 忽略 */ } }, 60);
      }
      const k = paramKey(node);
      if (k !== st.lastKey) {
        st.lastKey = k;
        scheduleRender(node);
      }
    } catch (e) { /* 忽略 */ }
  }, POLL_MS);

  return box;
}

app.registerExtension({
  name: "SAI.SkinTune." + VERSION,
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_TYPE) return;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
      const node = this;
      buildUI(node);
      localize(node);

      // 双保险之一：widget callback
      ["hue_shift", "saturation", "brightness", "strength"].forEach((nm) => {
        const w = widgetOf(node, nm);
        if (!w) return;
        const prev = w.callback;
        w.callback = function () {
          const out = prev ? prev.apply(this, arguments) : undefined;
          scheduleRender(node);
          return out;
        };
      });

      const orz = node.onResize;
      node.onResize = function () {
        const out = orz ? orz.apply(this, arguments) : undefined;
        const st = node.__saiSkin;
        if (st && st.w) {
          try {
            const wrap = st.box.parentElement;
            if (wrap) {
              const t = measureTop(node, wrap);
              if (t > 10 && t < node.size[1] - 140) {
                st.w.__h = Math.max(160, Math.min(Math.floor(node.size[1] - t - 8),
                                                  Math.floor(node.size[1] - 100)));
              }
            }
          } catch (e) { /* 忽略 */ }
        }
        return out;
      };

      const orm = node.onRemoved;
      node.onRemoved = function () {
        const st = node.__saiSkin;
        if (st && st.timer) clearInterval(st.timer);
        const out = orm ? orm.apply(this, arguments) : undefined;
        return out;
      };

      return r;
    };

    // 加载已保存的工作流时再套一次中文名（防止 widget 被重建后回到英文）
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure ? onConfigure.apply(this, arguments) : undefined;
      localize(this);
      return r;
    };

    const onExecuted = nodeType.prototype.onExecuted;    nodeType.prototype.onExecuted = function (message) {
      const r = onExecuted ? onExecuted.apply(this, arguments) : undefined;
      const node = this;
      const st = node.__saiSkin;
      if (!st) return r;

      const sp = message && message.sai_skin_src ? message.sai_skin_src[0] : "";
      const mp = message && message.sai_skin_msk ? message.sai_skin_msk[0] : "";
      if (!sp || !mp) return r;

      Promise.all([loadImg(toViewUrl(sp)), loadImg(toViewUrl(mp))])
        .then(([src, mask]) => {
          st.src = src;
          st.mask = mask;
          st.canvas.style.display = "block";
          st.hint.style.display = "none";
          preparePixels(node);
          st.lastKey = "";          // 强制重绘一次
          scheduleRender(node);
        })
        .catch((e) => {
          st.hint.textContent = "预览加载失败：" + (e && e.message ? e.message : e);
          st.hint.style.display = "";
        });

      return r;
    };
  },
});

console.log("[SAI] skintune.js " + VERSION + " 已加载");
