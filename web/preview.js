import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI 预览：节点内显示单张，点击进全屏（滚轮缩放 / 拖拽 / 点空白关闭）

const PAD = 8;
const LABEL_H = 18;
// 绘制用内容区坐标，点击用节点坐标（含标题栏）
const TITLE_H = (typeof window !== "undefined" && window.LiteGraph && window.LiteGraph.NODE_TITLE_HEIGHT) || 30;
const BTN_H = 40;      // 保存按钮高度（大一点）
const BTN_GAP = 8;

function pvUrl(it) {
  const q = new URLSearchParams({
    filename: it.filename || "",
    subfolder: it.subfolder || "",
    type: it.type || "temp",
  });
  return "/view?" + q.toString();
}

// 内容区顶部（widget 下方）
function pvTop(node) {
  return node.computeSize()[1] + 6;
}

// 预览区几何：save 打开时给底部按钮留出空间
function pvGeom(node) {
  const top = pvTop(node);
  const w = node.size[0] - PAD * 2;
  const bottom = node.size[1] - PAD;
  const reserve = BTN_H + BTN_GAP;   // 保存按钮常显，永远留位
  const h = bottom - top - LABEL_H - reserve;
  if (w < 20 || h < 30) return null;
  return { x: PAD, y: top, w, h };
}

// 保存按钮区域（内容区坐标）：贴在预览区标签下方、节点底部之上
function btnRect(node) {
  const g = pvGeom(node);
  if (!g) return null;
  const y = g.y + g.h + LABEL_H + BTN_GAP;
  return [PAD, y, node.size[0] - PAD * 2, BTN_H];
}

// 仅首次创建时给一个默认尺寸，之后完全由用户拖动缩放，不再强制撑高
function initSize(node) {
  // 从工作流加载 / 粘贴 / 撤销恢复的节点：LGraph 已还原用户拉好的尺寸，
  // 绝不能再 setSize，否则切工作流回来高度会被压回默认值（和原生节点行为不一致）。
  if (node.__saiConfigured) return;
  if (node.__saiSized) return;
  node.__saiSized = true;
  node.setSize([Math.max(300, node.size[0]), 420]);
}

// 读取某个 widget 的值（按名字）
function widgetVal(node, name) {
  if (!node.widgets) return "";
  const w = node.widgets.find((x) => x.name === name);
  return w ? w.value : "";
}

// 点击保存按钮：把当前预览的原图存到 save_dir（空白 → output 根目录）
async function doSave(node) {
  const it = node.__pv && node.__pv.it;
  if (!it) { alert("还没有图片，请先运行节点"); return; }
  const prefix = String(widgetVal(node, "prefix") || "SAI_预览");
  const save_dir = String(widgetVal(node, "save_dir") || "");

  const payload = { filename: it.filename, prefix, save_dir };
  // 带上完整元数据：workflow（拖回画布还原）+ prompt（SAI 图库解析提示词/seed/steps）
  try {
    if (app.graph) {
      payload.workflow = app.graph.serialize();
      // graphToPrompt 是异步的，await 它拿 API 格式 prompt
      const gp = await app.graphToPrompt();
      if (gp && gp.output) payload.prompt = gp.output;
    }
  } catch (e) { console.warn("[SAI] 取 prompt 失败:", e); }

  try {
    const r = await api.fetchApi("/sai-preview/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (d.ok) {
      console.log("[SAI] 已保存原图:", d.path || d.filename);
      flashSaved(node, true);
    } else {
      console.error("[SAI] 保存失败:", d.error);
      flashSaved(node, false);
      alert("保存失败：" + (d.error || "未知错误"));
    }
  } catch (e) {
    console.error("[SAI] 保存请求失败:", e);
    alert("保存失败，请检查 ComfyUI 是否在运行");
  }
}

// 保存后按钮短暂变色反馈
let _flashTimer = null;
function flashSaved(node, ok) {
  node.__pv = node.__pv || {};
  node.__pv.flash = ok ? "ok" : "err";
  node.setDirtyCanvas(true, true);
  if (_flashTimer) clearTimeout(_flashTimer);
  _flashTimer = setTimeout(() => {
    for (const n of (app.graph?._nodes || [])) {
      if (n && n.__pv) { n.__pv.flash = null; n.setDirtyCanvas(true, true); }
    }
  }, 1200);
}

function drawPv(node, ctx) {
  if (node.flags && node.flags.collapsed) return;
  const g = pvGeom(node);
  if (!g) return;
  const pv = node.__pv;

  ctx.save();
  ctx.textBaseline = "middle";

  if (pv && pv.img && pv.img.complete && pv.img.naturalWidth) {
    // contain：按原始比例完整显示，不裁剪；留白用节点底色，不用黑块
    ctx.fillStyle = "#1e1e22";
    ctx.fillRect(g.x, g.y, g.w, g.h);
    const s = Math.min(g.w / pv.img.naturalWidth, g.h / pv.img.naturalHeight);
    const dw = pv.img.naturalWidth * s;
    const dh = pv.img.naturalHeight * s;
    ctx.drawImage(pv.img, g.x + (g.w - dw) / 2, g.y + (g.h - dh) / 2, dw, dh);

    ctx.fillStyle = "rgba(255,255,255,.7)";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(`${pv.img.naturalWidth} × ${pv.img.naturalHeight}  ·  点击看大图`,
      g.x + g.w / 2, g.y + g.h + LABEL_H / 2);
  } else {
    ctx.fillStyle = "rgba(255,255,255,.28)";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("跑一次后这里显示图片", g.x + g.w / 2, g.y + g.h / 2);
  }

  // 绿色保存按钮：常显，点击才保存
  const r = btnRect(node);
  if (r) {
    const flash = pv && pv.flash;
    ctx.fillStyle = flash === "ok" ? "#43a862" : flash === "err" ? "#a84343" : "#2e7d46";
    ctx.strokeStyle = flash === "ok" ? "#7fe09a" : "#4caf6d";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(r[0], r[1], r[2], r[3], 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 18px sans-serif";
    ctx.textAlign = "center";
    const hasImg = pv && pv.it;
    const label = flash === "ok" ? "已保存 ✓" : flash === "err" ? "保存失败 ✗"
      : hasImg ? "保存原图到文件" : "保存原图（先运行）";
    ctx.fillText(label, r[0] + r[2] / 2, r[1] + r[3] / 2);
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
      // 从工作流保存的 properties 恢复上次预览图（切换工作流回来仍显示）
      try {
        const saved = node.properties && node.properties.__saiPv;
        if (saved && saved.filename) {
          const url = api.apiURL(pvUrl(saved));
          const img = new Image();
          img.onload = () => node.setDirtyCanvas(true, true);
          img.src = url;
          node.__pv = { it: saved, img, url };
        }
      } catch (e) { /* 忽略 */ }
      setTimeout(() => { try { initSize(node); } catch (e) { /* 忽略 */ } }, 60);

      // save 开关切换时重绘（按钮显隐跟着变）
      try {
        const sw = (node.widgets || []).find((w) => w.name === "save");
        if (sw) {
          const prev = sw.callback;
          sw.callback = function (value) {
            node.setDirtyCanvas(true, true);
            if (prev) prev.apply(this, arguments);
          };
        }
      } catch (e) { /* 忽略 */ }
      return r;
    };

    // 工作流加载时 properties 才填好，这里再恢复一次预览图
    const ocfg = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      // 尺寸由工作流还原（configure 带 size）→ 标记，initSize 不再覆盖用户尺寸
      if (info && info.size) this.__saiConfigured = true;
      const r = ocfg ? ocfg.apply(this, arguments) : undefined;
      const node = this;
      try {
        const saved = node.properties && node.properties.__saiPv;
        if (saved && saved.filename && (!node.__pv || !node.__pv.it)) {
          const url = api.apiURL(pvUrl(saved));
          const img = new Image();
          img.onload = () => node.setDirtyCanvas(true, true);
          img.src = url;
          node.__pv = { it: saved, img, url };
        }
      } catch (e) { /* 忽略 */ }
      return r;
    };

    const od = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function (ctx) {
      if (od) od.apply(this, arguments);
      drawPv(this, ctx);
    };

    const omd = nodeType.prototype.onMouseDown;
    nodeType.prototype.onMouseDown = function (e, pos) {
      const py = pos[1];

      // 保存按钮：点一下就存原图，与 save 开关无关
      const r = btnRect(this);
      if (r && pos[0] >= r[0] && pos[0] <= r[0] + r[2] && py >= r[1] && py <= r[1] + r[3]) {
        doSave(this);
        return true;
      }

      const g = pvGeom(this);
      if (g && pos[0] >= g.x && pos[0] <= g.x + g.w && py >= g.y && py <= g.y + g.h) {
        if (this.__pv && this.__pv.it) { openBig(this.__pv.it); return true; }
      }
      return omd ? omd.apply(this, arguments) : false;
    };

    // 自定义图片右键菜单：不依赖 node.imgs（避免原生缩略图重叠）
    const ogm = nodeType.prototype.getExtraMenuOptions;
    nodeType.prototype.getExtraMenuOptions = function (canvas, options) {
      const extra = ogm ? ogm.apply(this, arguments) : [];
      const url = this.__pv && this.__pv.url;
      if (!url) return extra;

      const fileUrl = () => {
        const u = new URL(url, location.href);
        u.searchParams.delete("preview");
        return u;
      };
      const filename = () => {
        try { return new URLSearchParams(fileUrl().search).get("filename") || "image.png"; }
        catch (e) { return "image.png"; }
      };

      options.unshift(
        { content: "打开图像", callback: () => window.open(fileUrl().toString(), "_blank") },
        {
          content: "复制图像",
          callback: async () => {
            try {
              const blob = await (await fetch(fileUrl())).blob();
              try {
                await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
              } catch (e) {
                // Chrome 常只收 PNG，转码重试
                const bmp = await createImageBitmap(blob);
                const c = document.createElement("canvas");
                c.width = bmp.width; c.height = bmp.height;
                c.getContext("2d").drawImage(bmp, 0, 0);
                const png = await new Promise((r) => c.toBlob(r, "image/png"));
                await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
              }
            } catch (e) { console.error("[SAI] 复制图像失败:", e); }
          },
        },
        {
          content: "保存图像",
          callback: () => {
            const a = document.createElement("a");
            a.href = fileUrl().toString();
            a.download = filename();
            document.body.appendChild(a);
            a.click();
            a.remove();
          },
        }
      );
      return extra;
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
  // 注意：不设置 node.imgs。ComfyUI core 会根据 node.imgs 自动注入
  // $$canvas-image-preview widget 画一份 contain 缩略图，和我们自绘的 cover 图重叠。
  // 右键菜单改用自定义 getExtraMenuOptions 提供（见下方 beforeRegisterNodeDef）。
  const url = api.apiURL(pvUrl(it));
  node.__pv = { it, img: null, url };
  // 存进 properties，随工作流保存；切回来能恢复显示
  try {
    if (!node.properties) node.properties = {};
    node.properties.__saiPv = {
      filename: it.filename || "", subfolder: it.subfolder || "", type: it.type || "temp"
    };
  } catch (e) { /* 忽略 */ }
  const img = new Image();
  img.onload = () => node.setDirtyCanvas(true, true);
  img.src = url;
  node.__pv.img = img;
  node.setDirtyCanvas(true, true);
});
