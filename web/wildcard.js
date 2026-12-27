import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI 通配符提示词矩阵：节点内「通配符 / LoRA」两个列表，搜索 + 点击插入。
// 只用官方 addDOMWidget / registerExtension，不碰 ComfyUI 原生逻辑。

function widgetOf(node, name) {
  return (node.widgets || []).find((w) => w.name === name);
}

function widgetVal(node, name) {
  const w = widgetOf(node, name);
  return w ? w.value : "";
}

function appendToText(node, token) {
  const w = widgetOf(node, "text");
  if (!w) return;
  const cur = String(w.value || "");
  const sep = cur && !/\s$/.test(cur) ? " " : "";
  w.value = cur + sep + token;
  node.setDirtyCanvas(true, true);
  try { if (w.callback) w.callback(w.value); } catch (e) { /* 忽略 */ }
  try { updateFoot(node); } catch (e) { /* 忽略 */ }
}

// 文件名 -> 通配符写法：去掉首尾下划线再包 __。
// 1.txt -> __1__；__001_.txt -> __001__；1_2.txt -> __1_2__
function tokenOf(name) {
  const s = String(name || "").trim().replace(/^_+/, "").replace(/_+$/, "");
  return "__" + s + "__";
}

function totalText(node) {
  const st = node.__saiWild;
  if (!st) return { total: 1, hit: 0 };
  const text = String(widgetVal(node, "text") || "");
  let total = 1;
  let hit = 0;
  for (const it of st.all) {
    const token = tokenOf(it.name);
    const c = token ? text.split(token).length - 1 : 0;
    if (c) {
      total *= Math.pow(Math.max(1, it.lines), c);
      hit++;
      if (total > 1e15) return { total: Infinity, hit };
    }
  }
  return { total, hit };
}

function updateFoot(node) {
  const st = node.__saiWild;
  if (!st || !st.footEl) return;
  const shown = st.files ? st.files.length : 0;
  let s = `${shown} 个${st.mode === "lora" ? " LoRA" : "文件"}`;
  if (st.all && st.all.length !== shown) s += `（共 ${st.all.length}）`;
  if (st.mode !== "lora") {
    const { total, hit } = totalText(node);
    if (hit) {
      s += ` · 可能性总数 ${total === Infinity ? "∞" : total.toLocaleString()}（${hit} 个通配符）`;
    }
  }
  st.footEl.textContent = s;
}

function render(node) {
  const st = node.__saiWild;
  if (!st) return;
  const q = String(st.q || "").trim().toLowerCase();
  const arr = q
    ? st.all.filter((x) => (x.name + " " + x.rel).toLowerCase().includes(q))
    : st.all;
  st.files = arr;

  const list = st.listEl;
  list.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const it of arr.slice(0, 1200)) {
    const row = document.createElement("div");
    row.textContent = st.mode === "lora" ? it.rel : it.name;
    row.title = st.mode === "lora"
      ? `插入 <lora:${it.rel}>`
      : `${it.rel} · ${it.lines} 行 · 插入 ${tokenOf(it.name)}`;
    row.style.cssText =
      "padding:3px 7px;border-radius:4px;cursor:pointer;color:#cfd4dd;" +
      "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    row.onmouseenter = () => { row.style.background = "#23232b"; };
    row.onmouseleave = () => { row.style.background = "transparent"; };
    row.onclick = () => {
      if (st.mode === "lora") appendToText(node, `<lora:${it.rel}>`);
      else appendToText(node, tokenOf(it.name));
    };
    frag.appendChild(row);
  }
  if (!arr.length) {
    const empty = document.createElement("div");
    empty.textContent = st.all.length
      ? "没有匹配的结果"
      : (st.mode === "lora" ? "没有 LoRA" : "没有 txt（先填文件夹路径，再点刷新）");
    empty.style.cssText = "padding:8px;color:#7d8492;";
    frag.appendChild(empty);
  }
  list.appendChild(frag);
  updateFoot(node);
}

async function refresh(node) {
  const st = node.__saiWild;
  if (!st) return;
  st.footEl.textContent = "读取中…";

  if (st.mode === "lora") {
    try {
      const r = await api.fetchApi("/sai-wildcard/loras");
      const d = await r.json();
      st.all = d.files || [];
      render(node);
      if (!d.ok) st.footEl.textContent = d.error || "读取失败";
    } catch (e) {
      st.all = [];
      render(node);
      st.footEl.textContent = "读取失败：" + (e && e.message ? e.message : e);
    }
    return;
  }

  const dir = String(widgetVal(node, "dir") || "").trim();
  const rec = !!widgetVal(node, "recursive");
  if (!dir) {
    st.all = [];
    render(node);
    st.footEl.textContent = "先填通配符文件夹路径";
    return;
  }
  try {
    const qs = new URLSearchParams({ dir, recursive: rec ? "1" : "0" });
    const r = await api.fetchApi("/sai-wildcard/list?" + qs.toString());
    const d = await r.json();
    st.all = d.files || [];
    render(node);
    if (!d.ok) st.footEl.textContent = d.error || "读取失败";
  } catch (e) {
    st.all = [];
    render(node);
    st.footEl.textContent = "读取失败：" + (e && e.message ? e.message : e);
  }
}

function paintTabs(st, mode) {
  const on = (b, yes) => {
    b.style.background = yes ? "#2f4a7a" : "#1b1b20";
    b.style.borderColor = yes ? "#6c8cff" : "#35353e";
    b.style.color = yes ? "#fff" : "#9aa4b2";
  };
  on(st.tabWild, mode === "wild");
  on(st.tabLora, mode === "lora");
}

function setMode(node, mode, force) {
  const st = node.__saiWild;
  if (!st) return;
  if (!force && st.mode === mode) return;
  st.mode = mode;
  st.q = "";
  st.inputEl.value = "";
  st.inputEl.placeholder = mode === "lora" ? "搜索 LoRA…" : "搜索 txt 文件…";
  paintTabs(st, mode);
  refresh(node);
}

function buildUI(node) {
  const box = document.createElement("div");
  box.style.cssText =
    "display:flex;flex-direction:column;width:100%;height:100%;min-height:170px;" +
    "box-sizing:border-box;" +
    "font:12px/1.45 'Segoe UI','Microsoft YaHei',sans-serif;color:#d8dbe2;";

  const tabs = document.createElement("div");
  tabs.style.cssText =
    "display:flex;gap:6px;padding:0 0 6px;flex:0 0 auto;width:100%;box-sizing:border-box;";

  const mkTab = (label) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "flex:1;background:#1b1b20;border:1px solid #35353e;color:#9aa4b2;" +
      "border-radius:5px;padding:4px 8px;font-size:12px;cursor:pointer;";
    return b;
  };
  const tabWild = mkTab("通配符");
  const tabLora = mkTab("LoRA");
  tabs.append(tabWild, tabLora);

  const bar = document.createElement("div");
  bar.style.cssText =
    "display:flex;gap:6px;padding:0 0 6px;flex:0 0 auto;width:100%;box-sizing:border-box;";

  const inp = document.createElement("input");
  inp.type = "text";
  inp.placeholder = "搜索 txt 文件…";
  inp.style.cssText =
    "flex:1;min-width:0;background:#1b1b20;border:1px solid #35353e;color:#d8dbe2;" +
    "border-radius:5px;padding:4px 8px;font-size:12px;outline:none;";

  const btn = document.createElement("button");
  btn.textContent = "刷新";
  btn.style.cssText =
    "background:#2e7d46;border:1px solid #4caf6d;color:#fff;border-radius:5px;" +
    "padding:4px 10px;font-size:12px;cursor:pointer;flex:0 0 auto;";

  const list = document.createElement("div");
  list.style.cssText =
    "flex:1;width:100%;min-height:90px;overflow:auto;background:#131317;" +
    "border:1px solid #2a2a32;border-radius:5px;padding:2px;box-sizing:border-box;";

  const foot = document.createElement("div");
  foot.style.cssText =
    "flex:0 0 auto;width:100%;box-sizing:border-box;" +
    "padding-top:4px;color:#8f97a6;font-size:11px;";

  bar.append(inp, btn);
  box.append(tabs, bar, list, foot);

  node.__saiWild = {
    all: [], files: [], q: "", mode: "wild",
    listEl: list, footEl: foot, inputEl: inp, btnEl: btn,
    tabWild, tabLora,
  };

  tabWild.onclick = () => setMode(node, "wild");
  tabLora.onclick = () => setMode(node, "lora");
  inp.addEventListener("input", (e) => {
    node.__saiWild.q = e.target.value || "";
    render(node);
  });
  btn.onclick = () => refresh(node);

  paintTabs(node.__saiWild, "wild");
  return box;
}

// 只在新建时给一次初始尺寸；工作流恢复的尺寸绝不再改
function initSize(node) {
  if (node.__saiConfigured) return;
  if (node.__saiSized) return;
  node.__saiSized = true;
  node.setSize([Math.max(360, node.size[0]), 600]);
}

app.registerExtension({
  name: "comfy.sai.wildcard",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    // ---- 删除提示词行：节点上一个按钮，点了调后端删除 ----
    if (nodeData.name === "SAIWildcardDelete") {
      const oc = nodeType.prototype.onNodeCreated;
      nodeType.prototype.onNodeCreated = function () {
        const r = oc ? oc.apply(this, arguments) : undefined;
        const node = this;
        // 用纯文字（emoji 在部分环境渲染不出）
        const btn = node.addWidget("button", "删除这行提示词", null, async () => {
          if (node.__saiDelDone) {
            alert("这条已经删过了，请先重新运行工作流");
            return;
          }
          if (!confirm("确定删除 seed 对应的那行提示词？\n\n原 txt 会立即修改（不留空行），删掉的内容另存到记录文件。")) return;
          try {
            const res = await api.fetchApi("/sai-wildcard/delete", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ node: String(node.id) }),
            });
            const d = await res.json();
            if (d.ok) {
              node.__saiDelDone = true;
              btn.name = "已删除（请重新运行）";
              node.setDirtyCanvas(true, true);
              alert(`已删除第 ${d.row} 行\n剩余 ${d.remain} 行\n记录：${d.record || "（未保存）"}\n\n要删下一条，请重新运行工作流`);
            } else {
              alert("删除失败：" + (d.error || "未知错误"));
            }
          } catch (e) {
            alert("删除失败：" + (e && e.message ? e.message : e));
          }
        });
        node.__saiDelBtn = btn;
        setTimeout(() => {
          try {
            if (!node.__saiDelSized && node.size[1] < 140) {
              node.__saiDelSized = true;
              node.setSize([Math.max(300, node.size[0]), 170]);
            }
          } catch (e) { /* 忽略 */ }
        }, 60);
        return r;
      };

      // 每次执行完恢复按钮：这样"一次运行只能删一次"
      const oe = nodeType.prototype.onExecuted;
      nodeType.prototype.onExecuted = function () {
        const rr = oe ? oe.apply(this, arguments) : undefined;
        this.__saiDelDone = false;
        if (this.__saiDelBtn) this.__saiDelBtn.name = "删除这行提示词";
        this.setDirtyCanvas(true, true);
        return rr;
      };
      return;
    }

    if (nodeData.name !== "SAIWildcardMatrix") return;

    const oc = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = oc ? oc.apply(this, arguments) : undefined;
      const node = this;

      if (typeof node.addDOMWidget === "function") {
        const box = buildUI(node);
        const w = node.addDOMWidget("sai_wild_list", "div", box, {
          serialize: false,
        });
        if (w) w.computeSize = function (width) { return [width, 262]; };

        // 有些前端版本 DOM 容器宽度不跟节点，这里手动同步，避免列表只占左边一半
        const syncW = () => {
          try {
            const px = Math.max(80, node.size[0] - 26);
            box.style.width = px + "px";
          } catch (e) { /* 忽略 */ }
        };
        const ors = node.onResize;
        node.onResize = function () {
          const rr = ors ? ors.apply(this, arguments) : undefined;
          syncW();
          return rr;
        };
        setTimeout(syncW, 0);
        setTimeout(syncW, 240);

        // text 变了就更新「可能性总数」
        const tw = widgetOf(node, "text");
        if (tw) {
          const prev = tw.callback;
          tw.callback = function () {
            try { updateFoot(node); } catch (e) { /* 忽略 */ }
            if (prev) prev.apply(this, arguments);
          };
        }

        // 目录 / 子目录开关变了自动刷新
        for (const nm of ["dir", "recursive"]) {
          const dw = widgetOf(node, nm);
          if (!dw) continue;
          const prev = dw.callback;
          dw.callback = function () {
            if (prev) prev.apply(this, arguments);
            setTimeout(() => { try { refresh(node); } catch (e) {} }, 50);
          };
        }

        setTimeout(() => { try { refresh(node); } catch (e) {} }, 180);
      }

      setTimeout(() => { try { initSize(node); } catch (e) {} }, 60);
      return r;
    };

    const ocfg = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      if (info && info.size) this.__saiConfigured = true;
      const r = ocfg ? ocfg.apply(this, arguments) : undefined;
      const node = this;
      setTimeout(() => { try { refresh(node); } catch (e) {} }, 160);
      return r;
    };
  },
});
