// sai资产文本 — 提示词文本框节点（仿 TE_MAN TEXT 文本展示）
// 只用官方 addDOMWidget / registerExtension / api 事件；不覆盖任何 ComfyUI 原生逻辑。
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_TYPE = "SAIAssetText";
const API = "/sai-asset";
const DEFAULT_SIZE = [560, 480];
const MIN_SIZE = [360, 260];
const LS_FOLDER_KEY = "saiAssetFolder";

const CSS = `
/* ---------------- 节点本体 ---------------- */
.dom-widget:has(> .sa-root) { pointer-events: none !important; }
.sa-root {
  position: absolute; inset: 0;
  display: flex; flex-direction: column; gap: 8px;
  padding: 2px 12px 14px 12px;
  pointer-events: none;
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
}
.sa-actions { display: flex; gap: 8px; pointer-events: auto; flex: none; }
.sa-btn-flat {
  flex: 1 1 0; height: 34px; min-width: 0;
  border: 1px solid #3b3b42; border-radius: 9px;
  background: #242428; color: #e2e2e6;
  font-size: 13px; font-weight: 600; letter-spacing: .02em;
  cursor: pointer; white-space: nowrap;
  transition: background-color .14s ease, border-color .14s ease, color .14s ease, transform .08s ease;
}
.sa-btn-flat:hover { background: #2e2e34; border-color: #55555f; color: #fff; }
.sa-btn-flat:active { transform: scale(.975); }
.sa-btn-flat.is-ok { border-color: #3fc47a; color: #8ff0b8; background: rgba(63, 196, 122, .14); }
.sa-btn-flat.is-lib:hover { border-color: #e0a63c; color: #ffd58a; }
.sa-text {
  flex: 1 1 auto; min-height: 80px; width: 100%;
  border: 1px solid #2b2b30; border-radius: 5px;
  background: #151517; color: #dedee3;
  font-family: "Microsoft YaHei", "PingFang SC", Consolas, monospace;
  font-size: 13px; line-height: 1.7;
  padding: 10px 12px; resize: none; outline: none;
  pointer-events: auto;
  transition: border-color .16s ease, box-shadow .16s ease;
}
.sa-text::placeholder { color: #6d6d76; }
.sa-text:focus { border-color: #4c6ef5; box-shadow: 0 0 0 2px rgba(76, 110, 245, .18); }
.sa-text.is-flash { animation: sa-flash 1.2s ease-out; }
@keyframes sa-flash {
  0% { border-color: #e0a63c; box-shadow: 0 0 0 3px rgba(224, 166, 60, .35); background: #211d14; }
  100% { border-color: #2b2b30; box-shadow: 0 0 0 0 rgba(224, 166, 60, 0); background: #151517; }
}
.sa-toast {
  position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%);
  padding: 8px 16px; border-radius: 999px; font-size: 12px; font-weight: 600;
  background: rgba(20, 22, 27, .96); border: 1px solid #3a3d46; color: #e8eaf0;
  box-shadow: 0 10px 26px rgba(0, 0, 0, .45);
  opacity: 0; pointer-events: none; transition: opacity .18s ease, transform .18s ease;
  z-index: 30; max-width: 88%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sa-toast.is-show { opacity: 1; transform: translateX(-50%) translateY(-4px); }
.sa-toast.is-ok { border-color: #2f7d55; color: #9ff0c2; }
.sa-toast.is-error { border-color: #8a3d3d; color: #ffb3b3; }

/* ---------------- 弹窗（二级窗口） ---------------- */
.sa-mask {
  position: fixed; inset: 0; z-index: 10000;
  display: flex; align-items: center; justify-content: center;
  background: rgba(6, 7, 10, .66); backdrop-filter: blur(2px);
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
}
.sa-modal {
  width: min(470px, 92vw); max-height: 88vh; overflow: auto;
  padding: 20px 20px 16px; border-radius: 14px;
  background: #14161b; border: 1px solid #2a2d35;
  box-shadow: 0 24px 70px rgba(0, 0, 0, .62);
  color: #e9ebf0;
}
.sa-modal__title { margin: 0; font-size: 17px; font-weight: 800; letter-spacing: .02em; color: #f4f5f8; }
.sa-modal__sub { margin: 6px 0 16px; font-size: 11.5px; color: #8d929e; line-height: 1.55; }
.sa-field { display: block; margin-bottom: 14px; }
.sa-field > span { display: block; margin-bottom: 7px; font-size: 11.5px; color: #9096a3; }
.sa-input, .sa-preview {
  width: 100%; box-sizing: border-box;
  border: 1px solid #2e323b; border-radius: 10px;
  background: #1b1e24; color: #e8eaf0;
  font-family: inherit; font-size: 13px; outline: none;
  transition: border-color .15s ease, box-shadow .15s ease;
}
.sa-input { height: 40px; padding: 0 12px; }
.sa-input:focus, .sa-preview:focus { border-color: #4c6ef5; box-shadow: 0 0 0 2px rgba(76, 110, 245, .16); }
.sa-input::placeholder, .sa-preview::placeholder { color: #6b707c; }
.sa-preview {
  height: 132px; padding: 10px 12px; line-height: 1.65;
  resize: vertical; white-space: pre-wrap;
}
.sa-preview[readonly] { color: #d7dae2; }
.sa-modal__status { min-height: 18px; margin: 2px 0 10px; font-size: 11.5px; line-height: 1.5; color: #8d929e; word-break: break-all; }
.sa-modal__status.is-ok { color: #7ddca6; }
.sa-modal__status.is-error { color: #ff9c9c; }
.sa-modal__foot { display: flex; justify-content: flex-end; gap: 9px; flex-wrap: wrap; }
.sa-btn {
  height: 36px; padding: 0 16px; border-radius: 10px;
  border: 1px solid #333843; background: #1d2027; color: #cdd1db;
  font-family: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer;
  transition: background-color .14s ease, border-color .14s ease, color .14s ease, transform .08s ease;
  white-space: nowrap;
}
.sa-btn:hover { background: #262b34; border-color: #4a5160; color: #fff; }
.sa-btn:active { transform: scale(.98); }
.sa-btn:disabled { opacity: .45; cursor: default; }
.sa-btn--primary { border-color: #d9a441; background: rgba(217, 164, 65, .08); color: #f2c063; }
.sa-btn--primary:hover { background: rgba(217, 164, 65, .2); border-color: #f0bb54; color: #ffd98e; }

/* ---------------- 三级页面：TXT 完整预览 ---------------- */
.sa-page {
  position: fixed; inset: 0; z-index: 10020;
  display: flex; align-items: center; justify-content: center;
  background: rgba(5, 6, 9, .8); backdrop-filter: blur(3px);
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
}
.sa-page__panel {
  width: min(960px, 94vw); height: min(720px, 90vh);
  display: flex; flex-direction: column;
  border-radius: 14px; overflow: hidden;
  background: #121419; border: 1px solid #2a2d35;
  box-shadow: 0 26px 80px rgba(0, 0, 0, .7);
  color: #e9ebf0;
}
.sa-page__head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 14px 18px 12px; border-bottom: 1px solid #23262e; flex: none;
}
.sa-page__title { font-size: 16px; font-weight: 800; color: #f4f5f8; }
.sa-page__path { margin-top: 4px; font-size: 11px; color: #7f8592; word-break: break-all; font-family: Consolas, monospace; }
.sa-icon-btn {
  width: 30px; height: 30px; border-radius: 8px; border: 1px solid #2f333d;
  background: #1a1d23; color: #9aa0ad; font-size: 14px; cursor: pointer; flex: none;
}
.sa-icon-btn:hover { background: #252a33; color: #fff; }
.sa-page__body { flex: 1 1 auto; min-height: 0; display: flex; }
.sa-files {
  width: 232px; flex: none; border-right: 1px solid #23262e;
  overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px;
  background: #0f1115;
}
.sa-files__empty { padding: 14px 8px; font-size: 11.5px; color: #767c88; line-height: 1.6; }
.sa-file {
  padding: 8px 10px; border-radius: 8px; cursor: pointer;
  border: 1px solid transparent; background: transparent;
}
.sa-file:hover { background: #1a1e25; }
.sa-file.is-active { background: rgba(224, 166, 60, .12); border-color: rgba(224, 166, 60, .45); }
.sa-file__name { font-size: 12px; color: #dfe2e9; word-break: break-all; line-height: 1.4; }
.sa-file__rename {
  width: 100%; box-sizing: border-box; padding: 4px 8px;
  border: 1px solid #d9a441; border-radius: 6px;
  background: #0f1116; color: #ffd58a; font-family: inherit;
  font-size: 12px; outline: none;
  box-shadow: 0 0 0 2px rgba(217, 164, 65, .18);
}
.sa-file.is-active .sa-file__name { color: #ffd58a; font-weight: 700; }
.sa-file__meta { margin-top: 3px; font-size: 10.5px; color: #7b8190; }
.sa-viewer-wrap { flex: 1 1 auto; min-width: 0; overflow-y: auto; background: #15171c; }
.sa-viewer {
  margin: 0; padding: 16px 18px; min-height: 100%; box-sizing: border-box;
  white-space: pre-wrap; word-break: break-word;
  font-family: "Microsoft YaHei", "PingFang SC", Consolas, monospace;
  font-size: 13px; line-height: 1.75; color: #e3e5eb;
  user-select: text;
}
.sa-page__foot {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 11px 16px; border-top: 1px solid #23262e; background: #101217;
}
.sa-page__status { font-size: 11.5px; color: #8d929e; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-page__status.is-ok { color: #7ddca6; }
.sa-page__status.is-error { color: #ff9c9c; }
.sa-page__btns { display: flex; gap: 8px; flex: none; flex-wrap: wrap; justify-content: flex-end; }
@media (max-width: 640px) {
  .sa-page__body { flex-direction: column; }
  .sa-files { width: 100%; max-height: 150px; border-right: 0; border-bottom: 1px solid #23262e; }
}
`;

function injectCSS() {
  if (document.getElementById("sai-asset-css")) return;
  const st = document.createElement("style");
  st.id = "sai-asset-css";
  st.textContent = CSS;
  document.head.appendChild(st);
}

function $(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

async function apiGet(path) {
  const r = await fetch(API + path);
  let d = null;
  try { d = await r.json(); } catch (e) { /* ignore */ }
  if (!r.ok || (d && d.ok === false)) throw new Error((d && d.error) || ("HTTP " + r.status));
  return d || {};
}

async function apiPost(path, body) {
  const r = await fetch(API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  let d = null;
  try { d = await r.json(); } catch (e) { /* ignore */ }
  if (!r.ok || (d && d.ok === false)) throw new Error((d && d.error) || ("HTTP " + r.status));
  return d || {};
}

function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(2) + " MB";
}

function fmtTime(sec) {
  const d = new Date((Number(sec) || 0) * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ================================================================ 控制器

class AssetTextController {
  constructor(node, root) {
    this.node = node;
    this.root = root;
    this.widget = null;
    this.textarea = null;
    this.modal = null;
    this.page = null;
    this.toastEl = null;
    this.toastTimer = null;
    this._escHandler = (e) => this.onEsc(e);
  }

  mount() {
    this.widget = (this.node.widgets || []).find((w) => w.name === "text") || null;
    if (this.widget) {
      this.widget.hidden = true;
      this.widget.serialize = true;
    }
    this.buildDOM();
    this.bindEvents();
    this.syncFromWidget();
  }

  buildDOM() {
    const root = this.root;
    root.classList.add("sa-root");

    const bar = $("div", "sa-actions");
    this.copyBtn = $("button", "sa-btn-flat", "复制");
    this.pasteBtn = $("button", "sa-btn-flat", "粘贴");
    this.clearBtn = $("button", "sa-btn-flat", "清空");
    this.libBtn = $("button", "sa-btn-flat is-lib", "加入素材库");
    for (const b of [this.copyBtn, this.pasteBtn, this.clearBtn, this.libBtn]) {
      b.type = "button";
      b.title = b.textContent;
      b.onmousedown = (e) => e.stopPropagation();
    }
    bar.append(this.copyBtn, this.pasteBtn, this.clearBtn, this.libBtn);

    const ta = $("textarea", "sa-text");
    ta.placeholder = "在这里粘贴 / 编辑提示词…";
    ta.spellcheck = false;
    ta.wrap = "soft";
    ta.onmousedown = (e) => e.stopPropagation();
    ta.onwheel = (e) => e.stopPropagation();
    this.textarea = ta;

    const toast = $("div", "sa-toast");
    this.toastEl = toast;

    root.append(bar, ta, toast);
  }

  bindEvents() {
    const ta = this.textarea;
    ta.addEventListener("input", () => this.writeWidget(ta.value));
    ta.addEventListener("keydown", (e) => e.stopPropagation());

    this.copyBtn.onclick = async () => {
      const v = ta.value;
      let ok = false;
      try {
        await navigator.clipboard.writeText(v);
        ok = true;
      } catch (e) { /* try fallback */ }
      if (!ok) {
        try {
          const prev = ta.selectionStart;
          ta.focus();
          ta.select();
          ok = document.execCommand("copy");
          ta.setSelectionRange(prev, prev);
        } catch (e) { ok = false; }
      }
      this.flash(this.copyBtn, ok ? "✓ 已复制" : "复制失败", ok);
      this.toast(ok ? "提示词已复制" : "复制失败，请手动 Ctrl+C", ok ? "ok" : "error");
    };

    this.pasteBtn.onclick = async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (!t) {
          this.toast("剪贴板是空的", "error");
          this.flash(this.pasteBtn, "粘贴失败", false);
          return;
        }
        this.setText(t);
        this.flash(this.pasteBtn, "✓ 已粘贴", true);
        this.toast("已粘贴到文本框", "ok");
      } catch (e) {
        this.toast("浏览器未授权读取剪贴板，请直接 Ctrl+V", "error", 3000);
        ta.focus();
      }
    };

    this.clearBtn.onclick = () => {
      if (!ta.value) { this.toast("文本框已经是空的", ""); return; }
      this.setText("");
      this.flash(this.clearBtn, "✓ 已清空", true);
      this.toast("已清空", "ok");
    };

    this.libBtn.onclick = () => this.openLibraryModal();
    document.addEventListener("keydown", this._escHandler);
  }

  writeWidget(v) {
    if (this.widget) this.widget.value = v;
  }

  syncFromWidget() {
    if (!this.textarea || !this.widget) return;
    const v = this.widget.value;
    if (typeof v === "string" && this.textarea.value !== v) this.textarea.value = v;
  }

  setText(v, opts = {}) {
    if (!this.textarea) return;
    const val = v == null ? "" : String(v);
    this.textarea.value = val;
    this.writeWidget(val);
    if (!opts.silent) {
      this.textarea.classList.remove("is-flash");
      void this.textarea.offsetWidth;
      this.textarea.classList.add("is-flash");
      setTimeout(() => this.textarea.classList.remove("is-flash"), 1300);
    }
  }

  flash(btn, text, ok) {
    if (!btn) return;
    const old = btn.dataset.label || btn.textContent;
    btn.dataset.label = old;
    btn.textContent = text;
    btn.classList.toggle("is-ok", !!ok);
    clearTimeout(btn.__saTimer);
    btn.__saTimer = setTimeout(() => {
      btn.textContent = old;
      btn.classList.remove("is-ok");
    }, 1300);
  }

  toast(msg, tone = "", ms = 2000) {
    if (!this.toastEl) return;
    this.toastEl.textContent = msg;
    this.toastEl.className = "sa-toast is-show" + (tone === "ok" ? " is-ok" : tone === "error" ? " is-error" : "");
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toastEl && this.toastEl.classList.remove("is-show"), ms);
  }

  onEsc(e) {
    if (e.key !== "Escape") return;
    if (this.page) { this.closePage(true); return; }
    if (this.modal) this.closeModal();
  }

  closeModal() {
    if (this.page) { this.page.remove(); this.page = null; }
    if (this.modal) { this.modal.remove(); this.modal = null; }
  }

  closePage(backToModal) {
    if (this.page) { this.page.remove(); this.page = null; }
    if (backToModal && this.modal) this.modal.hidden = false;
  }

  // ------------------------------------------------ 二级窗口：加入素材库
  openLibraryModal() {
    injectCSS();
    this.closeModal();
    const ctrl = this;
    const mask = $("div", "sa-mask");
    const modal = $("div", "sa-modal");

    modal.appendChild($("h3", "sa-modal__title", "保存提示词到 sai 素材库"));
    modal.appendChild($("p", "sa-modal__sub", "提示词会保存为 txt 文件到自定义文件夹内。"));

    const fFolder = $("label", "sa-field");
    fFolder.appendChild($("span", "", "自定义路径（文件夹）"));
    const folderInput = $("input", "sa-input");
    folderInput.type = "text";
    folderInput.spellcheck = false;
    folderInput.autocomplete = "off";
    folderInput.placeholder = "例如 D:\\素材库 或 /data/素材库";
    try { folderInput.value = localStorage.getItem(LS_FOLDER_KEY) || ""; } catch (e) { /* ignore */ }
    fFolder.appendChild(folderInput);
    modal.appendChild(fFolder);

    const fTitle = $("label", "sa-field");
    fTitle.appendChild($("span", "", "标题，可留空"));
    const titleInput = $("input", "sa-input");
    titleInput.type = "text";
    titleInput.spellcheck = false;
    titleInput.autocomplete = "off";
    titleInput.placeholder = "留空则自动命名为 sai_prompt_年月日时分秒";
    fTitle.appendChild(titleInput);
    modal.appendChild(fTitle);

    const fPreview = $("div", "sa-field");
    fPreview.appendChild($("span", "", "预览"));
    const preview = $("textarea", "sa-preview");
    preview.readOnly = true;
    preview.value = this.textarea.value || "";
    fPreview.appendChild(preview);
    modal.appendChild(fPreview);

    const status = $("div", "sa-modal__status");
    modal.appendChild(status);

    const foot = $("div", "sa-modal__foot");
    const cancelBtn = $("button", "sa-btn", "取消");
    cancelBtn.type = "button";
    cancelBtn.onclick = () => ctrl.closeModal();
    const previewBtn = $("button", "sa-btn", "预览txt文件");
    previewBtn.type = "button";
    const saveBtn = $("button", "sa-btn sa-btn--primary", "保存为TXT");
    saveBtn.type = "button";
    foot.append(cancelBtn, previewBtn, saveBtn);
    modal.appendChild(foot);

    const setStatus = (msg, tone = "") => {
      status.textContent = msg || "";
      status.className = "sa-modal__status" + (tone ? " is-" + tone : "");
    };

    saveBtn.onclick = async () => {
      const folder = folderInput.value.trim();
      if (!folder) {
        setStatus("请先填写自定义保存文件夹路径", "error");
        folderInput.focus();
        return;
      }
      saveBtn.disabled = true;
      setStatus("正在保存…");
      try {
        const d = await apiPost("/save", { folder, title: titleInput.value.trim(), text: preview.value || "" });
        try { localStorage.setItem(LS_FOLDER_KEY, d.folder || folder); } catch (e) { /* ignore */ }
        folderInput.value = d.folder || folder;
        setStatus("✓ 已保存：" + d.path + "（" + fmtSize(d.bytes) + "）", "ok");
        ctrl.toast("已保存 " + d.name, "ok");
        const old = saveBtn.textContent;
        saveBtn.textContent = "✓ 已保存";
        setTimeout(() => { if (saveBtn.isConnected) saveBtn.textContent = old; }, 1500);
      } catch (e) {
        setStatus("保存失败：" + (e.message || String(e)), "error");
      } finally {
        saveBtn.disabled = false;
      }
    };

    previewBtn.onclick = () => {
      const folder = folderInput.value.trim();
      if (!folder) {
        setStatus("请先填写自定义保存文件夹路径", "error");
        folderInput.focus();
        return;
      }
      try { localStorage.setItem(LS_FOLDER_KEY, folder); } catch (e) { /* ignore */ }
      ctrl.openTxtPage(folder, preview.value || "");
    };

    mask.appendChild(modal);
    mask.addEventListener("mousedown", (e) => { if (e.target === mask) ctrl.closeModal(); });
    document.body.appendChild(mask);
    this.modal = mask;
    setTimeout(() => folderInput.focus(), 40);
  }

  // ------------------------------------------------ 三级页面：TXT 完整预览
  openTxtPage(folder, fallbackText) {
    injectCSS();
    // 二级窗口保留在下面，先隐藏；返回时恢复
    if (this.modal) this.modal.hidden = true;
    if (this.page) { this.page.remove(); this.page = null; }
    const ctrl = this;

    const page = $("div", "sa-page");
    const panel = $("div", "sa-page__panel");

    const head = $("div", "sa-page__head");
    const headText = $("div");
    headText.appendChild($("div", "sa-page__title", "素材库 · TXT 预览"));
    const pathEl = $("div", "sa-page__path", folder);
    headText.appendChild(pathEl);
    head.appendChild(headText);
    const closeBtn = $("button", "sa-icon-btn", "✕");
    closeBtn.type = "button";
    closeBtn.title = "关闭";
    closeBtn.onclick = () => ctrl.closeModal();
    head.appendChild(closeBtn);

    const body = $("div", "sa-page__body");
    const fileList = $("div", "sa-files");
    const viewerWrap = $("div", "sa-viewer-wrap");
    const viewer = $("pre", "sa-viewer");
    viewerWrap.appendChild(viewer);
    body.append(fileList, viewerWrap);

    const foot = $("div", "sa-page__foot");
    const status = $("div", "sa-page__status");
    const btns = $("div", "sa-page__btns");
    const refreshBtn = $("button", "sa-btn", "↻ 刷新列表");
    const backBtn = $("button", "sa-btn", "↩ 返回");
    const applyBtn = $("button", "sa-btn sa-btn--primary", "覆盖到文本节点");
    for (const b of [refreshBtn, backBtn, applyBtn]) b.type = "button";
    btns.append(refreshBtn, backBtn, applyBtn);
    foot.append(status, btns);

    panel.append(head, body, foot);
    page.appendChild(panel);
    document.body.appendChild(page);
    this.page = page;

    let files = [];
    let activeName = "";
    let currentText = "";
    let usingFallback = false;

    const setStatus = (msg, tone = "") => {
      status.textContent = msg || "";
      status.className = "sa-page__status" + (tone ? " is-" + tone : "");
    };

    const renderList = () => {
      fileList.replaceChildren();
      if (!files.length) {
        fileList.appendChild($("div", "sa-files__empty", "该文件夹暂无 txt 文件。\n先点「保存为TXT」写入后再来预览。"));
        return;
      }
      for (const f of files) {
        const row = $("div", "sa-file" + (f.name === activeName ? " is-active" : ""));
        row.title = "单击预览，双击重命名";
        const nameEl = $("div", "sa-file__name", f.name);
        row.appendChild(nameEl);
        row.appendChild($("div", "sa-file__meta", fmtSize(f.size) + " · " + fmtTime(f.mtime)));
        row.onclick = () => {
          if (row.querySelector(".sa-file__rename")) return; // 正在重命名时不切换
          selectFile(f.name);
        };
        row.ondblclick = (e) => {
          if (row.querySelector(".sa-file__rename")) return;
          e.stopPropagation();
          startRename(f, row, nameEl);
        };
        fileList.appendChild(row);
      }
    };

    // 双击文件名 → 行内改名（回车/失焦保存，Esc 取消）
    const startRename = (f, row, nameEl) => {
      const base0 = f.name.replace(/\.txt$/i, "");
      const inp = $("input", "sa-file__rename");
      inp.type = "text";
      inp.value = base0;
      inp.maxLength = 80;
      inp.spellcheck = false;
      inp.autocomplete = "off";
      inp.title = "回车保存，Esc 取消";
      nameEl.replaceWith(inp);
      inp.focus();
      inp.select();
      let done = false;
      const cancel = () => { if (done) return; done = true; renderList(); };
      const commit = async () => {
        if (done) return;
        done = true;
        const next = inp.value.trim();
        if (!next || next.replace(/\.txt$/i, "").trim() === base0.trim()) { renderList(); return; }
        setStatus("正在重命名 " + f.name + " …");
        try {
          const d = await apiPost("/rename", { folder, name: f.name, newName: next });
          if (activeName === f.name) activeName = d.name;
          f.name = d.name;
          renderList();
          setStatus("已重命名为：" + d.name, "ok");
        } catch (e) {
          renderList();
          setStatus("重命名失败：" + (e.message || String(e)), "error");
        }
      };
      inp.onclick = (e) => e.stopPropagation();
      inp.ondblclick = (e) => e.stopPropagation();
      inp.onmousedown = (e) => e.stopPropagation();
      inp.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); commit(); }
        else if (e.key === "Escape") { e.preventDefault(); cancel(); }
      };
      inp.onblur = () => { commit(); };
    };

    const showText = (text, msg, tone) => {
      currentText = text || "";
      viewer.textContent = currentText;
      viewerWrap.scrollTop = 0;
      applyBtn.disabled = !currentText.trim();
      setStatus(msg || "", tone || "");
    };

    // 只切换高亮，不重建列表 DOM：否则单击选中时会把行元素换掉，双击的第二下落到新元素上，dblclick 就触发不了改名
    const markActive = () => {
      [...fileList.querySelectorAll(".sa-file")].forEach((el, i) => {
        const f = files[i];
        el.classList.toggle("is-active", !!f && f.name === activeName);
      });
    };

    const selectFile = async (name) => {
      activeName = name;
      usingFallback = false;
      markActive();
      setStatus("正在读取 " + name + " …");
      try {
        const d = await apiGet("/read?folder=" + encodeURIComponent(folder) + "&name=" + encodeURIComponent(name));
        showText(d.text, "已加载：" + d.name + "（" + fmtSize(d.size) + " · 完整内容）", "ok");
      } catch (e) {
        showText("", "读取失败：" + (e.message || String(e)), "error");
      }
    };

    const load = async () => {
      setStatus("正在读取文件夹…");
      renderList();
      try {
        const d = await apiGet("/list?folder=" + encodeURIComponent(folder));
        pathEl.textContent = d.folder || folder;
        files = d.files || [];
        if (!files.length) {
          usingFallback = true;
          activeName = "";
          renderList();
          showText(fallbackText, "该文件夹暂无 txt 文件，当前预览的是待保存的文本（未写入文件）");
          return;
        }
        const keep = files.find((f) => f.name === activeName);
        activeName = keep ? keep.name : files[0].name;
        renderList();
        await selectFile(activeName);
      } catch (e) {
        files = [];
        renderList();
        showText(fallbackText, "读取文件夹失败：" + (e.message || String(e)), "error");
      }
    };

    refreshBtn.onclick = () => load();
    backBtn.onclick = () => ctrl.closePage(true);
    applyBtn.onclick = () => {
      const txt = currentText || "";
      if (!txt.trim()) { setStatus("没有可覆盖的内容", "error"); return; }
      ctrl.setText(txt);
      ctrl.toast("已覆盖到 sai资产文本", "ok");
      ctrl.closeModal();
    };
    applyBtn.disabled = true;

    load();
  }

  destroy() {
    document.removeEventListener("keydown", this._escHandler);
    this.closeModal();
  }
}

// ================================================================ 挂载 & 扩展

function mountAssetText(node) {
  if (node.__sa) return;
  injectCSS();
  const root = document.createElement("div");

  const hasSavedSize = Array.isArray(node.size) && (node.size[0] !== 0 || node.size[1] !== 0);
  if (!hasSavedSize) node.setSize([...DEFAULT_SIZE]);

  const widget = node.addDOMWidget("sai_asset_panel", "div", root, {
    serialize: false,
    hideOnZoom: true,
    margin: 0,
    getMinHeight: () => MIN_SIZE[1],
    getValue: () => "",
    setValue: () => {},
  });
  if (!widget) return;

  // 缩放角命中时不让 DOM widget 抢占（否则鼠标拖角被 DOM 拦截，节点缩不了）
  if (!node.__saResizePatched) {
    node.__saResizePatched = true;
    const prevGetWidgetOnPos = node.getWidgetOnPos;
    node.getWidgetOnPos = function (x, y) {
      if (this.findResizeDirection?.(x, y)) return undefined;
      return prevGetWidgetOnPos?.apply(this, arguments);
    };
  }

  const prevCompute = node.computeSize;
  node.computeSize = function (out) {
    const s = prevCompute ? prevCompute.apply(this, arguments) : DEFAULT_SIZE;
    return [
      Math.max(MIN_SIZE[0], Number(s && s[0]) || MIN_SIZE[0]),
      Math.max(MIN_SIZE[1], Number(s && s[1]) || MIN_SIZE[1]),
    ];
  };

  const prevResize = node.onResize;
  node.onResize = function (size) {
    const r = prevResize ? prevResize.apply(this, arguments) : undefined;
    const clamp = (arr) => {
      if (!arr || typeof arr !== "object") return;
      const w = Math.max(MIN_SIZE[0], Number(arr[0]) || 0);
      const h = Math.max(MIN_SIZE[1], Number(arr[1]) || 0);
      if (arr[0] !== w) arr[0] = w;
      if (arr[1] !== h) arr[1] = h;
    };
    clamp(size);
    clamp(this.size);
    return r;
  };

  const ctrl = new AssetTextController(node, root);
  node.__sa = ctrl;
  ctrl.mount();
}

app.registerExtension({
  name: "comfy.sai.assettext",
  async init() {
    injectCSS();
    // 运行后同步文本：后端把最终文本放在 ui.asset_text
    api.addEventListener("executed", (e) => {
      const d = (e && e.detail) || {};
      const out = d.output || {};
      const arr = out.asset_text || out.text;
      if (!arr) return;
      const val = Array.isArray(arr) ? String(arr[0] == null ? "" : arr[0]) : String(arr);
      const graph = app.graph;
      const nid = d.display_node != null ? d.display_node : d.node;
      const node = graph?.getNodeById?.(nid) || graph?._nodes_by_id?.[nid] || graph?._nodes_by_id?.[d.node];
      if (!node || node.comfyClass !== NODE_TYPE) return;
      const ctrl = node.__sa;
      if (!ctrl || !ctrl.textarea) return;
      if (ctrl.textarea.value !== val) ctrl.setText(val, { fromRun: true });
    });
  },
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_TYPE) return;
    const origCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = origCreated ? origCreated.apply(this, arguments) : undefined;
      mountAssetText(this);
      return r;
    };
    const origConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      const r = origConfigure ? origConfigure.apply(this, arguments) : undefined;
      if (this.__sa) this.__sa.syncFromWidget();
      return r;
    };
    const origRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      if (this.__sa) this.__sa.destroy();
      return origRemoved ? origRemoved.apply(this, arguments) : undefined;
    };
  },
  nodeCreated(node) {
    if (node?.comfyClass === NODE_TYPE && !node.__sa) mountAssetText(node);
  },
});
