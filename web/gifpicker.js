import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI GIF 加载器：节点内嵌 GIF 浏览器（搜索 / 多选 / 动图缩略图），
// 勾选结果写回 picked（每行一个绝对路径），输出给「SAI GIF 图片墙 / 拼图」。
// 面板高度固定（动态跟随在该前端环境会自激，节点会自己变形），宽度跟随节点。
console.log("[SAI] gifpicker.js v2026-11-30-0432 已加载");

const PANEL_H = 420;

function widgetOf(node, name) {
  return (node.widgets || []).find((w) => w.name === name);
}

function widgetVal(node, name) {
  const w = widgetOf(node, name);
  return w ? w.value : "";
}

// 固定某个 widget 的高度（picked 这种长文本框不让它把节点撑高）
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

function setPicked(node, paths) {
  const w = widgetOf(node, "picked");
  if (!w) return;
  w.value = paths.join("\n");
  node.setDirtyCanvas(true, true);
  try { if (w.callback) w.callback(w.value); } catch (e) { /* 忽略 */ }
}

function selPaths(st) {
  // 按原始列表顺序输出，保证拼图格子顺序稳定
  return st.all.filter((it) => st.sel.has(it.path)).map((it) => it.path);
}

function fmtSize(n) {
  const b = Number(n) || 0;
  if (b >= 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + "MB";
  if (b >= 1024) return Math.round(b / 1024) + "KB";
  return b + "B";
}

function render(node) {
  const st = node.__saiGif;
  if (!st) return;
  const q = String(st.q || "").trim().toLowerCase();
  const arr = q
    ? st.all.filter((x) => (x.name + " " + x.rel).toLowerCase().includes(q))
    : st.all;
  st.files = arr;

  // 勾选序号：按原始列表顺序
  const idx = new Map();
  let k = 0;
  for (const it of st.all) {
    if (st.sel.has(it.path)) idx.set(it.path, ++k);
  }

  const list = st.listEl;
  const keepTop = list.scrollTop;   // 重建前记住滚动位置，否则点选后会跳回顶部
  list.innerHTML = "";
  const grid = String(widgetVal(node, "view") || "").startsWith("缩略图");

  if (grid) {
    const cols = Math.max(1, Math.min(12, Number(widgetVal(node, "columns")) || 4));
    const gap = 6;
    const pct = 100 / cols;
    const gapPx = (gap * (cols - 1)) / cols;

    list.style.display = "flex";
    list.style.flexDirection = "row";
    list.style.flexWrap = "wrap";
    list.style.alignContent = "flex-start";
    list.style.alignItems = "flex-start";
    list.style.justifyContent = "flex-start";
    list.style.gap = gap + "px";

    const frag = document.createDocumentFragment();
    for (const it of arr.slice(0, 400)) {
      const on = st.sel.has(it.path);
      const cell = document.createElement("div");
      cell.style.cssText =
        `position:relative;width:calc(${pct}% - ${gapPx}px);aspect-ratio:1/1;` +
        "overflow:hidden;border-radius:4px;box-sizing:border-box;cursor:pointer;" +
        "background:#0c0c0f;flex:0 0 auto;align-self:flex-start;" +
        (on ? "outline:2px solid #6c8cff;outline-offset:-2px;"
            : "outline:1px solid #2a2a32;outline-offset:-1px;");

      const img = document.createElement("img");
      img.src = "/sai-gif/raw?path=" + encodeURIComponent(it.path);
      img.loading = "lazy";
      img.style.cssText =
        "position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;display:block;";
      img.title = it.rel + (it.path ? "\n" + it.path : "");
      cell.appendChild(img);

      if (on) {
        const badge = document.createElement("div");
        badge.textContent = String(idx.get(it.path) || "");
        badge.style.cssText =
          "position:absolute;right:3px;top:3px;min-width:16px;height:16px;" +
          "line-height:16px;text-align:center;border-radius:8px;background:#6c8cff;" +
          "color:#fff;font-size:10px;font-weight:600;padding:0 3px;box-sizing:border-box;";
        cell.appendChild(badge);
      }

      cell.onclick = () => {
        if (st.sel.has(it.path)) st.sel.delete(it.path);
        else st.sel.add(it.path);
        setPicked(node, selPaths(st));
        render(node);
      };
      frag.appendChild(cell);
    }
    list.appendChild(frag);

    if (!arr.length) {
      const empty = document.createElement("div");
      empty.textContent = st.all.length ? "没有匹配的结果" : (st.hint || "没有 gif");
      empty.style.cssText = "padding:10px 8px;color:#7d8492;";
      list.appendChild(empty);
    }
    st.footEl.textContent =
      `${arr.length} 张 · ${cols} 列 × ${Math.ceil(arr.length / cols) || 0} 行 · 已选 ${st.sel.size}`;
    list.scrollTop = keepTop;
    return;
  }

  list.style.display = "block";
  list.style.flexDirection = "";
  list.style.flexWrap = "";
  list.style.alignContent = "";
  list.style.alignItems = "";
  list.style.justifyContent = "";
  list.style.gap = "";

  const frag = document.createDocumentFragment();
  for (const it of arr.slice(0, 800)) {
    const on = st.sel.has(it.path);

    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:center;gap:7px;padding:3px 6px;border-radius:4px;" +
      "cursor:pointer;box-sizing:border-box;width:100%;" +
      (on ? "background:#1e3350;" : "background:transparent;");

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = on;
    cb.style.cssText = "flex:0 0 auto;margin:0;cursor:pointer;";

    const thumb = document.createElement("img");
    thumb.src = "/sai-gif/raw?path=" + encodeURIComponent(it.path);
    thumb.loading = "lazy";
    thumb.style.cssText =
      "flex:0 0 auto;width:40px;height:40px;border-radius:3px;" +
      "object-fit:cover;background:#0c0c0f;border:1px solid #2a2a32;";

    const mid = document.createElement("div");
    mid.style.cssText =
      "flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;";

    const nm = document.createElement("div");
    nm.textContent = it.name;
    nm.style.cssText =
      "color:" + (on ? "#eaf1ff" : "#cfd4dd") + ";white-space:nowrap;" +
      "overflow:hidden;text-overflow:ellipsis;font-size:12px;";

    const meta = document.createElement("div");
    const bits = [];
    if (it.frames) bits.push(it.frames + " 帧");
    if (it.w && it.h) bits.push(it.w + "×" + it.h);
    if (it.size) bits.push(fmtSize(it.size));
    meta.textContent = bits.join(" · ");
    meta.style.cssText = "color:#7d8492;font-size:11px;white-space:nowrap;overflow:hidden;";

    mid.append(nm, meta);

    const badge = document.createElement("div");
    badge.textContent = on ? String(idx.get(it.path) || "") : "";
    badge.style.cssText =
      "flex:0 0 auto;min-width:16px;text-align:center;font-size:11px;" +
      "color:#9fc3ff;font-weight:600;";

    row.append(cb, thumb, mid, badge);
    row.title = it.rel + (it.path ? "\n" + it.path : "");

    row.onclick = (e) => {
      e.preventDefault();   // 复选框由这里统一接管，避免切两次
      if (st.sel.has(it.path)) st.sel.delete(it.path);
      else st.sel.add(it.path);
      setPicked(node, selPaths(st));
      render(node);
    };
    row.onmouseenter = () => { if (!st.sel.has(it.path)) row.style.background = "#23232b"; };
    row.onmouseleave = () => { if (!st.sel.has(it.path)) row.style.background = "transparent"; };

    frag.appendChild(row);
  }

  if (!arr.length) {
    const empty = document.createElement("div");
    empty.textContent = st.all.length
      ? "没有匹配的结果"
      : (st.hint || "没有 gif（先填文件夹路径，再点刷新）");
    empty.style.cssText = "padding:10px 8px;color:#7d8492;";
    frag.appendChild(empty);
  }

  list.appendChild(frag);
  list.scrollTop = keepTop;

  const shown = arr.length;
  let s = `${st.sel.size} 张已选`;
  s += st.all.length && st.all.length !== shown
    ? ` / 显示 ${shown}（共 ${st.all.length}）`
    : ` / 共 ${st.all.length} 张`;
  st.footEl.textContent = s;
}

function guessDir(node, picked) {
  const dir = String(widgetVal(node, "dir") || "").trim();
  if (dir) return { dir, guessed: false };
  const first = String(picked || "").split("\n").map((s) => s.trim()).filter(Boolean)[0];
  if (!first) return { dir: "", guessed: false };
  const i = Math.max(first.lastIndexOf("\\"), first.lastIndexOf("/"));
  return { dir: i > 0 ? first.slice(0, i) : "", guessed: true };
}

async function refresh(node) {
  const st = node.__saiGif;
  if (!st) return;
  const picked = String(widgetVal(node, "picked") || "");
  const { dir, guessed } = guessDir(node, picked);
  st.hint = "";
  if (!dir) {
    if (!st.all || !st.all.length) {
      st.all = [];
      render(node);
    }
    st.footEl.textContent = "先填 gif 文件夹路径";
    return;
  }
  st.footEl.textContent = "读取中…";

  // 打开旧工作流时把 picked 里已存的路径恢复成勾选状态
  const keep = new Set(
    picked.split("\n").map((s) => s.trim().replace(/^"|"$/g, ""))
      .filter((s) => s.toLowerCase().endsWith(".gif"))
  );

  try {
    const rec = !!widgetVal(node, "recursive");
    const qs = new URLSearchParams({
      dir,
      recursive: rec ? "1" : "0",
      t: String(Date.now()),          // 防缓存：删了文件点刷新必须能立刻反映
    });
    const r = await api.fetchApi("/sai-gif/list?" + qs.toString());
    const d = await r.json();
    st.all = d.files || [];
    st.sel = new Set();
    for (const it of st.all) {
      if (keep.has(it.path)) st.sel.add(it.path);
    }
    render(node);
    // 同步 picked：目录里已删除的图要从 picked 里剔除，否则下游还会拿着旧路径
    try {
      const live = selPaths(st);
      const before = String(widgetVal(node, "picked") || "")
        .split("\n").map((x) => x.trim()).filter(Boolean);
      if (live.length !== before.length || live.join("\n") !== before.join("\n")) {
        setPicked(node, live);
      }
    } catch (e) { /* 忽略 */ }
    if (!d.ok) st.footEl.textContent = d.error || "读取失败";
    else if (guessed) st.footEl.textContent += "（目录取自 picked 第一行）";
  } catch (e) {
    st.all = [];
    render(node);
    st.footEl.textContent = "读取失败：" + (e && e.message ? e.message : e);
  }
}

function buildUI(node) {
  const box = document.createElement("div");
  box.style.cssText =
    "display:flex;flex-direction:column;width:100%;height:100%;min-height:160px;" +
    "box-sizing:border-box;overflow:hidden;" +
    "font:12px/1.45 'Segoe UI','Microsoft YaHei',sans-serif;color:#d8dbe2;";

  const bar = document.createElement("div");
  bar.style.cssText =
    "display:flex;gap:6px;padding:0 0 6px;flex:0 0 auto;width:100%;box-sizing:border-box;";

  const inp = document.createElement("input");
  inp.type = "text";
  inp.placeholder = "搜索 gif 文件…";
  inp.style.cssText =
    "flex:1;min-width:0;background:#1b1b20;border:1px solid #35353e;color:#d8dbe2;" +
    "border-radius:5px;padding:4px 8px;font-size:12px;outline:none;";

  const mkBtn = (label, bg, bd) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "background:" + bg + ";border:1px solid " + bd + ";color:#fff;border-radius:5px;" +
      "padding:4px 8px;font-size:12px;cursor:pointer;flex:0 0 auto;white-space:nowrap;";
    return b;
  };
  const btnAll = mkBtn("全选", "#2f4a7a", "#6c8cff");
  const btnNone = mkBtn("清空", "#3a2a2a", "#8a5c5c");
  const btnRef = mkBtn("刷新", "#2e7d46", "#4caf6d");
  const btnView = mkBtn("墙", "#3d3a63", "#7a6fd0");

  const syncViewBtn = () => {
    const isGrid = String(widgetVal(node, "view") || "").startsWith("缩略图");
    btnView.textContent = isGrid ? "列表" : "墙";
    btnView.title = isGrid ? "切换回列表" : "切换成缩略图墙";
  };
  btnView.onclick = () => {
    const w = widgetOf(node, "view");
    if (!w) return;
    w.value = String(w.value || "").startsWith("缩略图") ? "列表（带信息）" : "缩略图墙";
    try { if (w.callback) w.callback(w.value); } catch (e) { /* 忽略 */ }
    syncViewBtn();
    render(node);
    node.setDirtyCanvas(true, true);
  };

  const list = document.createElement("div");
  list.style.cssText =
    "flex:1;width:100%;min-height:100px;overflow:auto;background:#131317;" +
    "border:1px solid #2a2a32;border-radius:5px;padding:2px;box-sizing:border-box;";

  const foot = document.createElement("div");
  foot.style.cssText =
    "flex:0 0 auto;width:100%;box-sizing:border-box;" +
    "padding-top:4px;color:#8f97a6;font-size:11px;";

  bar.append(inp, btnView, btnAll, btnNone, btnRef);
  box.append(bar, list, foot);

  node.__saiGif = {
    all: [], files: [], sel: new Set(), q: "", hint: "",
    listEl: list, footEl: foot, inputEl: inp, btnView: btnView,
    boxEl: box, syncViewBtn: syncViewBtn,
  };

  inp.addEventListener("input", (e) => {
    node.__saiGif.q = e.target.value || "";
    render(node);
  });

  btnAll.onclick = () => {
    const st = node.__saiGif;
    for (const it of (st.files || [])) st.sel.add(it.path);
    setPicked(node, selPaths(st));
    render(node);
  };
  btnNone.onclick = () => {
    const st = node.__saiGif;
    st.sel.clear();
    setPicked(node, []);
    render(node);
  };
  btnRef.onclick = () => refresh(node);

  syncViewBtn();
  return box;
}

// 只在新建时给一次初始尺寸；工作流恢复的尺寸绝不再改
function initSize(node) {
  if (node.__saiConfigured) return;
  if (node.__saiSized) return;
  node.__saiSized = true;
  node.setSize([Math.max(420, node.size[0]), PANEL_H + 300]);
}

app.registerExtension({
  name: "comfy.sai.gifpicker",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIGifPicker") return;

    const oc = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = oc ? oc.apply(this, arguments) : undefined;
      const node = this;

      setWidgetHeight(node, "picked", 72);

      if (typeof node.addDOMWidget === "function") {
        const box = buildUI(node);
        const w = node.addDOMWidget("sai_gif_list", "div", box, { serialize: false });
        if (w) w.__h = 0;
        if (w) {
          // 固定高度：动态跟随会自激（节点自己变形），这里保稳
          w.computeSize = function (width) {
            return [Math.max(160, width || node.size[0]), w.__h || PANEL_H];
          };
        }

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

        // 显示方式 / 列数变了只重排
        for (const nm of ["view", "columns"]) {
          const dw = widgetOf(node, nm);
          if (!dw) continue;
          const prev = dw.callback;
          dw.callback = function () {
            if (prev) prev.apply(this, arguments);
            try { if (node.__saiGif.syncViewBtn) node.__saiGif.syncViewBtn(); } catch (e) { /* 忽略 */ }
            setTimeout(() => { try { render(node); } catch (e) { /* 忽略 */ } }, 0);
          };
        }
        // 目录 / 子目录变了重新扫
        for (const nm of ["dir", "recursive"]) {
          const dw = widgetOf(node, nm);
          if (!dw) continue;
          const prev = dw.callback;
          dw.callback = function () {
            if (prev) prev.apply(this, arguments);
            setTimeout(() => { try { refresh(node); } catch (e) { /* 忽略 */ } }, 50);
          };
        }

        // 兜底：工作流恢复 dir 时不触发 callback，定期比对
        const st = node.__saiGif;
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
