import { app } from "../../scripts/app.js";

// SAI 组开关：每行 = 组名 / 开关 / ➡（点了画布飞到组的位置）
// 自绘界面；点击同时兼容「内容区坐标」和「含标题栏坐标」两种前端行为

const NODES = ["SAIGroupMute", "SAIGroupBypass"];
const TITLE_H = (typeof window !== "undefined" && window.LiteGraph && window.LiteGraph.NODE_TITLE_HEIGHT) || 30;
const PAD = 8;
const GAP = 6;
const BTN_H = 24;
const RUN_H = 32;      // 运行按钮高一点、字大一点
const ROW_H = 28;
const TOP = 6;
const ARROW_W = 26;    // 每行右侧的定位箭头宽度
const SW_W = 44;       // 开关区域宽度

function groupsOf() {
  return (app.graph?._groups || []).filter((g) => g && g.title);
}

function stateOf(node) {
  if (!node.properties) node.properties = {};
  if (!node.properties.saiGroups || typeof node.properties.saiGroups !== "object") {
    node.properties.saiGroups = {};
  }
  return node.properties.saiGroups;
}

function isLocked(node) {
  return !!(node.properties && node.properties.saiLocked);
}

function targetMode(node) {
  return node.type === "SAIGroupBypass" ? 4 : 2;
}

// 锁定也按画布顺序排，已删的排最后
function visibleGroups(node) {
  const st = stateOf(node);
  const alive = groupsOf();
  if (isLocked(node)) {
    const pos = new Map(alive.map((g, i) => [g.title, i]));
    return Object.keys(st)
      .map((t) => ({ title: t, missing: !pos.has(t), order: pos.has(t) ? pos.get(t) : 99999 }))
      .sort((a, b) => a.order - b.order)
      .map((x) => ({ title: x.title, missing: x.missing }));
  }
  return alive.map((g) => ({ title: g.title, missing: false }));
}

function syncState(node) {
  const st = stateOf(node);
  if (isLocked(node)) return st;
  const list = groupsOf();
  for (const g of list) {
    if (!(g.title in st)) st[g.title] = true;
  }
  const alive = new Set(list.map((g) => g.title));
  for (const k of Object.keys(st)) {
    if (!alive.has(k)) delete st[k];
  }
  return st;
}

// 布局：按钮四行 + 组行
function layoutOf(node) {
  const list = visibleGroups(node);
  let y = TOP;
  const r = {};
  r.lock = [PAD, y, node.size[0] - PAD * 2, BTN_H]; y += BTN_H + GAP;
  r.name = [PAD, y, node.size[0] - PAD * 2, BTN_H]; y += BTN_H + GAP;
  r.flush = [PAD, y, node.size[0] - PAD * 2, BTN_H]; y += BTN_H + GAP;
  r.run = [PAD, y, node.size[0] - PAD * 2, RUN_H]; y += RUN_H + GAP;
  r.rowsStart = y;
  r.rows = list;
  r.contentH = y + Math.max(1, list.length) * ROW_H + PAD;
  return r;
}

function fitSize(node) {
  node.setSize([Math.max(300, node.size[0]), TITLE_H + layoutOf(node).contentH]);
}

// 按节点中心点是否落在组的矩形里找成员
function nodesInGroup(g) {
  const out = [];
  const gx = g.pos[0];
  const gy = g.pos[1];
  const gw = g.size[0];
  const gh = g.size[1];
  for (const n of app.graph?._nodes || []) {
    if (!n || !n.pos || !n.size) continue;
    const cx = n.pos[0] + n.size[0] / 2;
    const cy = n.pos[1] + n.size[1] / 2;
    if (cx >= gx && cx <= gx + gw && cy >= gy && cy <= gy + gh) out.push(n);
  }
  return out;
}

function applyGroup(node, title, on) {
  const g = (app.graph?._groups || []).find((x) => x.title === title);
  if (!g) return;
  const mode = on ? 0 : targetMode(node);
  const hits = nodesInGroup(g);
  for (const n of hits) {
    if (n) n.mode = mode;
  }
  console.log("[SAI] 组「" + title + "」→ " + (on ? "恢复" : "屏蔽") + "，" + hits.length + " 个节点");
  app.graph.setDirtyCanvas(true, true);
}

function applyAll(node) {
  const st = stateOf(node);
  for (const g of visibleGroups(node)) {
    if (g.missing) continue;
    applyGroup(node, g.title, st[g.title] !== false);
  }
}

// 画布飞到组的位置
function focusGroup(title) {
  const g = (app.graph?._groups || []).find((x) => x.title === title);
  const cv = app.canvas;
  if (!g || !cv || !cv.ds) return;
  const cx = g.pos[0] + g.size[0] / 2;
  const cy = g.pos[1] + g.size[1] / 2;
  const ds = cv.ds;
  const w = cv.canvas.width;
  const h = cv.canvas.height;
  ds.offset[0] = w / 2 - cx * ds.scale;
  ds.offset[1] = h / 2 - cy * ds.scale;
  cv.setDirty(true, true);
}

function refresh(node) {
  syncState(node);
  rebuild(node);
}

/* ---------------- 绘制 ---------------- */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function box(ctx, r, label, accent, fontSize) {
  ctx.fillStyle = accent ? "#2f4a38" : "#2a2a35";
  ctx.strokeStyle = accent ? "#4d7a5c" : "#454552";
  ctx.lineWidth = 1;
  roundRect(ctx, r[0], r[1], r[2], r[3], 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = accent ? "#a8e0bb" : "#dddddd";
  ctx.font = (fontSize || 12) + "px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, r[0] + r[2] / 2, r[1] + r[3] / 2);
}

function draw(node, ctx) {
  const st = stateOf(node);
  const L = layoutOf(node);
  const w = node.size[0];

  ctx.save();
  ctx.textBaseline = "middle";

  box(ctx, L.lock, isLocked(node) ? "已锁定 ✓" : "设置到组", isLocked(node), 12);
  box(ctx, L.name, (node.properties && node.properties.saiName) || "自定义命名", false, 12);
  box(ctx, L.flush, "↻ 刷新组", false, 12);
  box(ctx, L.run, "运 行", true, 15);

  // 组行
  let y = L.rowsStart;
  if (!L.rows.length) {
    ctx.fillStyle = "rgba(255,255,255,.35)";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("画布上还没有组", PAD + 4, y + ROW_H / 2);
  } else {
    for (const g of L.rows) {
      const on = st[g.title] !== false;
      const rowH = ROW_H - 4;
      const arrowX = w - PAD - ARROW_W;

      // 行背景
      ctx.fillStyle = on ? "rgba(80,200,120,.10)" : "rgba(255,90,90,.12)";
      ctx.fillRect(PAD, y, arrowX - PAD - 4, rowH);

      // 组名
      ctx.font = "12px sans-serif";
      ctx.textAlign = "left";
      ctx.fillStyle = g.missing ? "rgba(255,255,255,.35)" : "#dddddd";
      let name = g.title.length > 12 ? g.title.slice(0, 11) + "…" : g.title;
      if (g.missing) name += "（已删）";
      ctx.fillText(name, PAD + 6, y + rowH / 2);

      // 开关（子弹头样式）
      const sx = arrowX - SW_W - 6;
      const sy = y + rowH / 2 - 7;
      ctx.fillStyle = on ? "#3f8a5a" : "#43434f";
      roundRect(ctx, sx, sy, 34, 14, 7);
      ctx.fill();
      ctx.fillStyle = on ? "#d8ffe4" : "#9a9aa8";
      ctx.beginPath();
      ctx.arc(on ? sx + 27 : sx + 7, sy + 7, 5, 0, Math.PI * 2);
      ctx.fill();

      // 定位箭头
      const ax = w - PAD - ARROW_W + 3;
      ctx.fillStyle = "#2d2d38";
      ctx.strokeStyle = "#4a4a58";
      roundRect(ctx, ax, y + 2, ARROW_W - 6, rowH - 4, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = g.missing ? "rgba(255,255,255,.2)" : "#8fd0ff";
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("➡", ax + (ARROW_W - 6) / 2, y + rowH / 2);

      y += ROW_H;
    }
  }
  ctx.restore();
}

/* ---------------- 点击 ---------------- */

// 两种坐标系都试一次，哪个命中就记住
function hitY(node, py, top, h) {
  if (node.__saiCoord === "content") return py >= top && py <= top + h;
  if (node.__saiCoord === "node") {
    const v = py - TITLE_H;
    return v >= top && v <= top + h;
  }
  if (py >= top && py <= top + h) { node.__saiCoord = "content"; return true; }
  const v = py - TITLE_H;
  if (v >= top && v <= top + h) { node.__saiCoord = "node"; return true; }
  return false;
}

function inRect(r, px, py) {
  return px >= r[0] && px <= r[0] + r[2] && py >= r[1] && py <= r[1] + r[3];
}

function rebuild(node) {
  syncState(node);
  fitSize(node);
  node.setDirtyCanvas(true, true);
}

app.registerExtension({
  name: "comfy.sai.groups",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!NODES.includes(nodeData.name)) return;

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated ? onCreated.apply(this, arguments) : undefined;
      const node = this;
      stateOf(node);
      try {
        rebuild(node);
        const nm = node.properties && node.properties.saiName;
        if (nm) node.title = nm;
      } catch (e) {
        console.error("[SAI] 组开关初始化失败:", e);
      }
      setTimeout(() => { try { fitSize(node); } catch (e) { /* 忽略 */ } }, 120);
      return r;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConfigure ? onConfigure.apply(this, arguments) : undefined;
      const nm = this.properties && this.properties.saiName;
      if (nm) this.title = nm;
      try { fitSize(this); } catch (e) { /* 忽略 */ }
      setTimeout(() => { try { fitSize(this); } catch (e) { /* 忽略 */ } }, 120);
      return r;
    };

    const onDraw = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function (ctx) {
      if (onDraw) onDraw.apply(this, arguments);
      if (this.flags && this.flags.collapsed) return;
      draw(this, ctx);
    };

    const onMouse = nodeType.prototype.onMouseDown;
    nodeType.prototype.onMouseDown = function (e, pos) {
      const w = this.size[0];
      const px = pos[0];
      const py = pos[1];
      const L = layoutOf(this);

      if (inRect(L.lock, px, py) && hitY(this, py, L.lock[1], L.lock[3])) {
        if (!this.properties) this.properties = {};
        this.properties.saiLocked = !isLocked(this);
        rebuild(this);
        return true;
      }

      if (inRect(L.name, px, py) && hitY(this, py, L.name[1], L.name[3])) {
        const cur = (this.properties && this.properties.saiName) || "";
        const nv = window.prompt("给这个组合起个名字（留空恢复默认）", cur);
        if (nv === null) return true;
        if (!this.properties) this.properties = {};
        const t = String(nv).trim();
        this.properties.saiName = t;
        this.title = t || "SAI 组开关";
        this.setDirtyCanvas(true, true);
        return true;
      }

      if (inRect(L.flush, px, py) && hitY(this, py, L.flush[1], L.flush[3])) {
        refresh(this);
        return true;
      }

      if (inRect(L.run, px, py) && hitY(this, py, L.run[1], L.run[3])) {
        applyAll(this);
        setTimeout(() => {
          try { app.queuePrompt(0, 1); } catch (err) { /* 忽略 */ }
        }, 30);
        return true;
      }

      // 组行：左半切开关，右侧箭头定位
      let y = L.rowsStart;
      for (const g of L.rows) {
        if (hitY(this, py, y, ROW_H - 4)) {
          const arrowX = w - PAD - ARROW_W;
          if (px >= arrowX) {
            focusGroup(g.title);        // 点箭头 → 飞过去
          } else if (px >= PAD && px < arrowX) {
            if (g.missing) return true;
            const st = stateOf(this);
            const on = st[g.title] !== false;
            st[g.title] = !on;
            applyGroup(this, g.title, !on);
            this.setDirtyCanvas(true, true);
          }
          return true;
        }
        y += ROW_H;
      }

      return onMouse ? onMouse.apply(this, arguments) : false;
    };
  },
});
