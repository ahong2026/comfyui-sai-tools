import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// SAI 视频加载器：节点内视频预览 + 双滑块裁剪条 + 二级弹窗选视频。
// 裁剪条的起止与 start_frame / end_frame 两个参数**双向同步**；
// 预览播放范围跟随裁剪结果（播到 end 自动跳回 start）。
// 面板高度固定（动态跟随在该前端环境会自激，节点会自己变形），宽度跟随节点。
console.log("[SAI] videoloader.js v2026-11-30-0450 已加载");

const PANEL_H = 440;

// 滑块 thumb 只能靠样式表设置，这里注入一次
(function injectStyle() {
  if (document.getElementById("sai-vtrim-style")) return;
  const s = document.createElement("style");
  s.id = "sai-vtrim-style";
  s.textContent = `
.sai-vtrim { position:relative; height:26px; flex:0 0 auto; margin:2px 0; }
.sai-vtrim .vt-track { position:absolute; left:7px; right:7px; top:11px; height:4px; background:#33363f; border-radius:2px; }
.sai-vtrim .vt-fill { position:absolute; top:11px; height:4px; background:#6c8cff; border-radius:2px; }
.sai-vtrim .vt-thumb {
  position:absolute; top:5px; width:14px; height:14px; border-radius:50%;
  background:#e8f0ff; border:2px solid #6c8cff; box-shadow:0 1px 4px rgba(0,0,0,.6);
  cursor:ew-resize; box-sizing:border-box; touch-action:none;
}
`;
  document.head.appendChild(s);
})();

// 量出面板顶部相对节点顶部的偏移（逻辑像素）。只在尺寸变化时调用。
function measureTop(node, wrap) {
  // 只用画布坐标换算（和其他三个节点完全一致）。
  // 不要用 offsetTop：它的参照物不一定是节点容器，值会飘，会形成正反馈把节点越撑越大。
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

function widgetOf(node, name) {
  return (node.widgets || []).find((w) => w.name === name);
}
function widgetVal(node, name) {
  const w = widgetOf(node, name);
  return w ? w.value : "";
}
function setWidgetVal(node, name, v) {
  const w = widgetOf(node, name);
  if (!w) return;
  w.value = v;
  try { if (w.callback) w.callback(v); } catch (e) { /* 忽略 */ }
  node.setDirtyCanvas(true, true);
}

function fmtSecs(s) {
  const n = Number(s) || 0;
  if (n < 60) return n.toFixed(1) + " 秒";
  return Math.floor(n / 60) + " 分 " + Math.round(n % 60) + " 秒";
}
function fmtSize(b) {
  const n = Number(b) || 0;
  if (n >= 1024 * 1024 * 1024) return (n / 1073741824).toFixed(2) + " GB";
  if (n >= 1024 * 1024) return (n / 1048576).toFixed(1) + " MB";
  return Math.round(n / 1024) + " KB";
}

// 当前起止帧（已按总帧数夹紧）
function curRange(node) {
  const st = node.__saiVid;
  const total = st && st.meta ? st.meta.frames : 0;
  let s = Math.max(0, Number(widgetVal(node, "start_frame")) || 0);
  let e = Number(widgetVal(node, "end_frame")) || 0;
  if (total > 0) {
    // 这里按**真实物理范围**算（0 ~ 末帧），不加首尾让位：
    // 手动把 start_frame 填 0 时仍能取满整片，面板数字必须跟后端一致。
    // 首尾让一帧只约束**滑块的可拖动范围**（见 syncSliders 的 lo/hi）。
    s = Math.min(s, total - 1);
    if (e <= 0 || e >= total) e = total - 1;
    if (e < s) e = s;
  }
  return { s, e, total };
}

// 固定取帧数：>0 时拖动裁剪是"整段平移"，长度锁死；0 = 前后自由
function applyFixedLen(node, anchor) {
  const fl = Number(widgetVal(node, "fixed_len")) || 0;
  if (fl <= 0) return;
  const st = node.__saiVid;
  if (!st || !st.meta) return;
  const total = st.meta.frames;
  // 完整范围（0 ~ 末帧），不再为滑块让出首尾
  const lo = 0;
  const hi = Math.max(0, total - 1);
  let s = Math.max(lo, Number(widgetVal(node, "start_frame")) || 0);
  let e = Number(widgetVal(node, "end_frame")) || 0;
  if (anchor === "start") {
    // 拖起点：尾巴跟着走
    e = s + fl - 1;
    if (e > hi) { e = hi; s = Math.max(lo, e - fl + 1); }
  } else {
    // 拖终点：头跟着走
    s = e - fl + 1;
    if (s < lo) { s = lo; e = Math.min(hi, s + fl - 1); }
  }
  setWidgetVal(node, "start_frame", s);
  setWidgetVal(node, "end_frame", e);
}

// 输出尺寸（用于文字提示）
function outSize(node) {
  const st = node.__saiVid;
  const meta = st ? st.meta : null;
  if (!meta) return { W: 0, H: 0, keep: true };
  let W = Number(widgetVal(node, "out_w")) || 0;
  let H = Number(widgetVal(node, "out_h")) || 0;
  const keep = !!widgetVal(node, "keep_aspect");
  if (keep) {
    if (W > 0 && H <= 0) H = Math.round(meta.h * W / meta.w);
    else if (H > 0 && W <= 0) W = Math.round(meta.w * H / meta.h);
    else if (W > 0 && H > 0) H = Math.round(meta.h * W / meta.w);
    else { W = meta.w; H = meta.h; }
  } else {
    W = W || meta.w;
    H = H || meta.h;
  }
  return { W, H, keep };
}

// 把视频播放位置夹到裁剪区间内
function clampVideo(node) {
  const st = node.__saiVid;
  const v = st && st.video;
  if (!v || !st.meta || !st.meta.fps) return;
  const { s, e } = curRange(node);
  const fps = st.meta.fps;
  const t0 = s / fps;
  const t1 = (e + 1) / fps;
  if (v.currentTime < t0 - 0.05 || v.currentTime > t1 + 0.05) {
    try { v.currentTime = t0; } catch (e2) { /* 忽略 */ }
  }
}

function syncSliders(node) {
  const st = node.__saiVid;
  if (!st || !st.h1 || !st.meta) return;
  const total = st.meta.frames;
  // 完整范围（0 ~ 末帧），不再为滑块让出首尾
  const lo = 0;
  const hi = Math.max(0, total - 1);
  const span = Math.max(1, hi - lo);
  const { s, e } = curRange(node);
  // 换算成 0..1 的比例（超出滑块范围时夹紧，只影响显示位置）
  const a = Math.min(1, Math.max(0, (s - lo) / span));
  const b = Math.min(1, Math.max(0, (e - lo) / span));
  st.h1.style.left = "calc((100% - 14px) * " + a + ")";
  st.h2.style.left = "calc((100% - 14px) * " + b + ")";
  const fillL = Math.min(a, b);
  const fillW = Math.abs(b - a);
  st.fill.style.left = "calc(7px + (100% - 14px) * " + fillL + ")";
  st.fill.style.width = "calc((100% - 14px) * " + fillW + ")";
}

function renderPanel(node) {
  const st = node.__saiVid;
  if (!st) return;
  const meta = st.meta;

  if (!meta) {
    st.head.textContent = "当前视频：未选择";
    st.body.innerHTML = '<div style="color:#8a93a3;font-size:12px;padding:4px 2px;">'
      + "还没选视频 —— 点上面「选择视频」打开列表</div>";
    if (st.video) { st.video.removeAttribute("src"); st.video.load(); st.video.style.display = "none"; }
    if (st.trim) st.trim.style.display = "none";
    return;
  }

  st.head.textContent = "当前视频：" + meta.name;
  const { s, e } = curRange(node);
  const step = Math.max(1, Number(widgetVal(node, "step")) || 1);
  const count = Math.floor((e - s) / step) + 1;
  const { W, H, keep } = outSize(node);
  const mb = (count * H * W * 3 * 4) / 1048576;
  const warn = mb > 3000
    ? '<span style="color:#e5a13a;">⚠ 约 ' + Math.round(mb) + " MB，可能爆内存</span>"
    : "";

  st.body.innerHTML =
    '<div style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:#cfd6e2;">' +
      "<span>" + meta.w + "×" + meta.h + "</span>" +
      "<span>" + meta.fps.toFixed(2) + " fps</span>" +
      '<span>总 <b style="color:#7fd4ff;">' + meta.frames + "</b> 帧</span>" +
      "<span>" + fmtSecs(meta.duration) + "</span>" +
      "<span>" + fmtSize(meta.size) + "</span>" +
      warn +
    "</div>" +
    '<div style="margin-top:2px;font-size:12px;color:#9fb4cc;">' +
      "取 <b style='color:#ffd479;'>" + s + " ~ " + e + "</b> → " +
      "<b style='color:#8ce0a8;'>" + count + "</b> 帧，输出 " +
      "<b style='color:#8ce0a8;'>" + W + "×" + H + "</b>" +
      (keep ? "" : "（拉伸）") +
    "</div>";

  if (st.trim) st.trim.style.display = "";
  syncSliders(node);

  // 视频源
  if (st.video && st.meta) {
    const want = "/sai-video/file?path=" + encodeURIComponent(meta.path) + "&v=" + Date.now();
    if (st.video.dataset.src !== meta.path) {
      st.video.dataset.src = meta.path;
      st.video.src = want;
      st.video.style.display = "block";
      st.video.muted = true;
      try {
        const p = st.video.play();
        if (p && p.catch) p.catch(() => { /* 浏览器可能拦截自动播放，忽略 */ });
      } catch (e) { /* 忽略 */ }
    }
  }
  clampVideo(node);
}

function buildTrim(node) {
  const wrap = document.createElement("div");
  wrap.className = "sai-vtrim";
  wrap.style.display = "none";

  const track = document.createElement("div");
  track.className = "vt-track";
  const fill = document.createElement("div");
  fill.className = "vt-fill";
  const h1 = document.createElement("div");   // 起始圆点
  h1.className = "vt-thumb";
  h1.title = "起始帧（裁掉前面）";
  h1.style.zIndex = "3";                      // 重叠时起始在上，保证能抓
  const h2 = document.createElement("div");   // 结束圆点
  h2.className = "vt-thumb";
  h2.title = "结束帧（裁掉后面）";
  h2.style.zIndex = "2";

  const bounds = () => {
    const total = node.__saiVid && node.__saiVid.meta ? node.__saiVid.meta.frames : 0;
    if (!total) return null;
    const lo = total > 3 ? 1 : 0;
    const hi = total > 3 ? total - 2 : total - 1;
    return { lo, hi, span: Math.max(1, hi - lo) };
  };

  // 用轨道区域把鼠标 x 换算成帧号
  const posToFrame = (clientX, b) => {
    const r = wrap.getBoundingClientRect();
    const usable = Math.max(1, r.width - 14);        // 左右各留 7px 给圆点半径
    const x = Math.min(Math.max(clientX - r.left - 7, 0), usable);
    return Math.round(b.lo + (x / usable) * b.span);
  };

  const bindDrag = (which) => (ev) => {
    const st = node.__saiVid;
    if (!st || !st.meta) return;
    const b = bounds();
    if (!b) return;
    ev.preventDefault();
    ev.stopPropagation();

    const move = (e) => {
      const val = posToFrame(e.clientX, b);
      console.log("[SAI] 拖动 " + which + " -> 帧 " + val);
      const cur = curRange(node);
      if (which === "start") {
        setWidgetVal(node, "start_frame", Math.min(val, cur.e));
        applyFixedLen(node, "start");
      } else {
        setWidgetVal(node, "end_frame", Math.max(val, cur.s));
        applyFixedLen(node, "end");
      }
      renderPanel(node);
      console.log("[SAI] 写回后 start=" + widgetVal(node, "start_frame") +
                  " end=" + widgetVal(node, "end_frame"));
      if (which === "start") {
        try { st.video.currentTime = Math.min(val, cur.e) / (st.meta.fps || 24); } catch (e2) { /* 忽略 */ }
      }
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
    move(ev);   // 点一下就立刻跳到该位置
  };

  h1.addEventListener("mousedown", bindDrag("start"));
  h2.addEventListener("mousedown", bindDrag("end"));

  wrap.append(track, fill, h1, h2);
  node.__saiVid.h1 = h1;
  node.__saiVid.h2 = h2;
  node.__saiVid.fill = fill;
  node.__saiVid.trim = wrap;
  return wrap;
}

// 把本机视频上传到 ComfyUI 的 input 目录（浏览器拿不到本地绝对路径，只能走上传）。
// 返回 {name, subfolder}，并支持进度回调。
function uploadVideoFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const url = (typeof api.apiURL === "function") ? api.apiURL("/upload/image") : "/upload/image";
    const fd = new FormData();
    fd.append("image", file, file.name);   // ComfyUI /upload/image 的字段名固定是 image
    fd.append("overwrite", "true");

    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let d = {};
      try { d = JSON.parse(xhr.responseText || "{}"); } catch (e) { /* 忽略 */ }
      if (xhr.status >= 200 && xhr.status < 300 && d && d.name) resolve(d);
      else reject(new Error((d && (d.error || d.message)) || ("HTTP " + xhr.status)));
    };
    xhr.onerror = () => reject(new Error("网络错误"));
    xhr.send(fd);
  });
}

function buildUI(node) {
  const box = document.createElement("div");
  box.style.cssText =
    "display:flex;flex-direction:column;gap:5px;width:100%;height:100%;" +
    "padding:8px;background:#141419;border:1px solid #2c2c35;border-radius:6px;" +
    "box-sizing:border-box;overflow:hidden;" +
    "font:12px/1.45 'Segoe UI','Microsoft YaHei',sans-serif;";

  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;gap:8px;flex:0 0 auto;";

  const mkBtn = (label, bg, bd) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "background:" + bg + ";border:1px solid " + bd + ";color:#fff;border-radius:5px;" +
      "padding:5px 12px;font-size:12px;cursor:pointer;white-space:nowrap;";
    return b;
  };
  const btnPick = mkBtn("选择视频", "#2f4a7a", "#6c8cff");
  const btnReload = mkBtn("重新读取", "#2e7d46", "#4caf6d");
  // 直接弹 Windows 文件对话框，不用先开列表。
  // 浏览器拿不到本地绝对路径，所以选完会把文件上传一份到 ComfyUI 的 input 目录。
  const btnOpen = mkBtn("打开视频", "#3d3a63", "#7a6fd0");
  btnOpen.style.flex = "1";
  btnOpen.style.minWidth = "0";
  btnOpen.title = "从本机选视频文件（会复制一份到 ComfyUI 的 input 目录）";
  bar.append(btnPick, btnReload, btnOpen);

  const fileInp = document.createElement("input");
  fileInp.type = "file";
  fileInp.accept = "video/*,.mp4,.webm,.mov,.mkv,.avi,.m4v";
  fileInp.style.display = "none";
  box.appendChild(fileInp);

  const head = document.createElement("div");
  head.style.cssText = "color:#e6e8ee;font-size:12.5px;font-weight:600;flex:0 0 auto;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";

  // 视频预览区
  const vwrap = document.createElement("div");
  vwrap.style.cssText =
    "flex:1;min-height:120px;display:flex;align-items:center;justify-content:center;" +
    "background:#0a0a0d;border:1px solid #2a2a32;border-radius:5px;overflow:hidden;";
  const video = document.createElement("video");
  video.style.cssText = "max-width:100%;max-height:100%;object-fit:contain;display:none;";
  video.muted = true;
  video.loop = true;          // 全场时靠原生循环
  video.playsInline = true;
  video.controls = true;
  vwrap.appendChild(video);

  const body = document.createElement("div");
  body.style.cssText = "flex:0 0 auto;";

  node.__saiVid = { meta: null, head: head, body: body, box: box, video: video };

  const trim = buildTrim(node);

  box.append(bar, head, vwrap, trim, body);

  btnPick.onclick = () => openPicker(node);
  btnReload.onclick = () => refreshMeta(node, true);

  // 「打开视频」：直接弹系统文件对话框 → 上传 → 选中并加载
  btnOpen.onclick = () => fileInp.click();
  fileInp.onchange = async () => {
    const f = fileInp.files && fileInp.files[0];
    if (!f) return;
    btnOpen.disabled = true;
    btnOpen.style.opacity = "0.75";
    btnOpen.textContent = "上传 0%";
    try {
      const d = await uploadVideoFile(f, (p) => {
        btnOpen.textContent = "上传 " + Math.round(p * 100) + "%";
      });
      const full = d.subfolder ? (d.subfolder + "/" + d.name) : d.name;
      setWidgetVal(node, "video_path", "");     // 用 input 里的副本，清掉自定义路径
      const w = widgetOf(node, "video");
      if (w) {
        try {
          const vals = w.options && w.options.values;
          if (Array.isArray(vals) && vals.indexOf(full) < 0) vals.push(full);
        } catch (e) { /* 忽略 */ }
        w.value = full;
        try { if (w.callback) w.callback(full); } catch (e) { /* 忽略 */ }
      }
      fileInp.value = "";
      setTimeout(() => { try { refreshMeta(node, true); } catch (e) { /* 忽略 */ } }, 80);
    } catch (e) {
      btnOpen.textContent = "上传失败";
      console.error("[SAI] 上传失败", e);
    } finally {
      btnOpen.disabled = false;
      btnOpen.style.opacity = "1";
      setTimeout(() => { btnOpen.textContent = "打开视频"; }, 1200);
    }
  };

  // 播放时只在裁剪区间内循环。
  // 不用 timeupdate：它每秒触发几次，和拖拽滑块的事件混在一起容易互相打架；
  // 改成 rAF 轮询，节奏稳、只在真正越界时才改 currentTime。
  const loopTick = () => {
    const st = node.__saiVid;
    if (st && st.meta && video && !video.paused && !video.ended && video.readyState >= 2) {
      const fps = st.meta.fps || 24;
      const { s: s0, e: e0 } = curRange(node);
      const t1 = (e0 + 1) / fps;
      if (video.currentTime >= t1) {
        try { video.currentTime = s0 / fps; } catch (err) { /* 忽略 */ }
      }
    }
    node.__saiRaf = requestAnimationFrame(loopTick);
  };
  node.__saiRaf = requestAnimationFrame(loopTick);

  video.addEventListener("loadedmetadata", () => {
    try { clampVideo(node); } catch (e) { /* 忽略 */ }
    // 换视频后自动开播
    try {
      const p = video.play();
      if (p && p.catch) p.catch(() => { /* 浏览器可能拦截，忽略 */ });
    } catch (e) { /* 忽略 */ }
  });

  return box;
}

async function loadList(dir) {
  try {
    const qs = dir ? "?dir=" + encodeURIComponent(dir) : "";
    const r = await api.fetchApi("/sai-video/list" + qs);
    const d = await r.json();
    return { files: d.files || [], dirs: d.dirs || [], dir: d.dir || "",
             error: d.ok ? "" : (d.error || "读取失败") };
  } catch (e) {
    return { files: [], dirs: [], dir: "", error: String(e && e.message ? e.message : e) };
  }
}

function openPicker(node) {
  const st = node.__saiVid;
  const curPath = String(widgetVal(node, "video_path") || "").trim();
  const curName = String(widgetVal(node, "video") || "");

  // 打开时默认定位到"当前视频所在目录"，否则 input 目录
  let startDir = "";
  if (curPath) {
    const k = Math.max(curPath.lastIndexOf("\\"), curPath.lastIndexOf("/"));
    if (k > 0) startDir = curPath.slice(0, k);
  }

  const ov = document.createElement("div");
  ov.style.cssText =
    "position:fixed;inset:0;background:rgba(0,0,0,.72);z-index:99999;" +
    "display:flex;align-items:center;justify-content:center;";

  const card = document.createElement("div");
  card.style.cssText =
    "width:min(860px,92vw);max-height:84vh;background:#1b1b21;border:1px solid #2f2f39;" +
    "border-radius:10px;display:flex;flex-direction:column;overflow:hidden;" +
    "box-shadow:0 18px 60px rgba(0,0,0,.6);font:13px/1.5 'Segoe UI','Microsoft YaHei',sans-serif;";

  const head = document.createElement("div");
  head.style.cssText =
    "display:flex;align-items:center;padding:12px 16px;border-bottom:1px solid #2c2c35;" +
    "color:#e6e8ee;font-size:14px;font-weight:600;";
  head.textContent = "选择视频";

  const close = document.createElement("button");
  close.textContent = "×";
  close.style.cssText =
    "margin-left:auto;background:transparent;border:none;color:#9aa2b1;font-size:20px;" +
    "cursor:pointer;line-height:1;padding:0 4px;";
  close.onclick = () => ov.remove();
  head.appendChild(close);

  // 目录栏：可以填任意盘
  const dirBar = document.createElement("div");
  dirBar.style.cssText = "display:flex;gap:8px;padding:10px 14px 2px;";
  const dirInp = document.createElement("input");
  dirInp.type = "text";
  dirInp.value = startDir;
  dirInp.placeholder = "目录，留空 = ComfyUI 的 input 目录；例如 D:/videos";
  dirInp.style.cssText =
    "flex:1;min-width:0;background:#14141a;border:1px solid #35353e;color:#d8dbe2;" +
    "border-radius:6px;padding:6px 10px;font-size:12.5px;outline:none;";
  const btnGo = document.createElement("button");
  btnGo.textContent = "浏览";
  btnGo.style.cssText =
    "background:#2f4a7a;border:1px solid #6c8cff;color:#fff;border-radius:6px;" +
    "padding:6px 14px;font-size:12.5px;cursor:pointer;white-space:nowrap;";
  const btnUp = document.createElement("button");
  btnUp.textContent = "浏览电脑";
  btnUp.title = "从本机选文件（会上传到 ComfyUI 的 input 目录）";
  btnUp.style.cssText =
    "background:#3d3a63;border:1px solid #7a6fd0;color:#fff;border-radius:6px;" +
    "padding:6px 14px;font-size:12.5px;cursor:pointer;white-space:nowrap;";

  // 浏览器唯一能"打开本机文件对话框"的方式：隐藏的 file input
  const fileInp = document.createElement("input");
  fileInp.type = "file";
  fileInp.accept = "video/*,.mp4,.webm,.mov,.mkv,.avi,.m4v";
  fileInp.style.display = "none";
  btnUp.onclick = () => fileInp.click();

  dirBar.append(dirInp, btnGo, btnUp, fileInp);

  fileInp.onchange = async () => {
    const f = fileInp.files && fileInp.files[0];
    if (!f) return;
    body.innerHTML = '<div style="padding:16px;color:#8a93a3;">上传中… '
      + fmtSize(f.size) + "，大文件需要一会儿</div>";
    try {
      const fd = new FormData();
      fd.append("image", f, f.name);     // ComfyUI /upload/image 的字段名固定是 image
      fd.append("overwrite", "true");
      const r = await api.fetchApi("/upload/image", { method: "POST", body: fd });
      const d = await r.json();
      if (!d || !d.name) throw new Error((d && (d.error || d.message)) || "上传失败");
      const full = d.subfolder ? d.subfolder + "/" + d.name : d.name;

      setWidgetVal(node, "video_path", "");     // 用 input 里的副本
      const w = widgetOf(node, "video");
      if (w) {
        try {
          const vals = w.options && w.options.values;
          if (Array.isArray(vals) && vals.indexOf(full) < 0) vals.push(full);
        } catch (e) { /* 忽略 */ }
        w.value = full;
        try { if (w.callback) w.callback(full); } catch (e) { /* 忽略 */ }
      }
      fileInp.value = "";
      ov.remove();
      setTimeout(() => { try { refreshMeta(node, true); } catch (e) { /* 忽略 */ } }, 80);
    } catch (e) {
      body.innerHTML = '<div style="padding:16px;color:#ff8a8a;">上传失败：'
        + (e && e.message ? e.message : e) + "</div>";
    }
  };

  const body = document.createElement("div");
  body.style.cssText = "overflow:auto;padding:6px 8px 10px;min-height:180px;";

  card.append(head, dirBar, body);
  ov.appendChild(card);
  ov.addEventListener("click", (e) => { if (e.target === ov) ov.remove(); });
  document.body.appendChild(ov);

  const pick = (f) => {
    // 统一写成绝对路径，后端优先用它（不在 input 目录也能用）
    setWidgetVal(node, "video_path", f.path);
    // 如果正好是 input 目录里的文件，顺手同步下拉，方便下次直接选
    try {
      const w = widgetOf(node, "video");
      if (w) {
        const vals = w.options && w.options.values;
        if (Array.isArray(vals) && vals.indexOf(f.name) >= 0) w.value = f.name;
      }
    } catch (e) { /* 忽略 */ }
    node.__saiVid.meta = f;
    setWidgetVal(node, "start_frame", 0);
    setWidgetVal(node, "end_frame", 0);
    renderPanel(node);
    node.setDirtyCanvas(true, true);
    ov.remove();
  };

  const load = async () => {
    const dir = dirInp.value.trim();
    body.innerHTML = '<div style="padding:16px;color:#8a93a3;">读取中…</div>';
    const res = await loadList(dir);
    body.innerHTML = "";
    if (res.error) {
      const e = document.createElement("div");
      e.style.cssText = "padding:12px 10px;color:#ff9a9a;font-size:12.5px;line-height:1.6;";
      e.textContent = "读取失败：" + res.error;
      body.appendChild(e);
    }

    const mkRow = (label, desc, onClick, isDir, active) => {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:6px;" +
        "cursor:pointer;margin:2px 0;" +
        (active ? "background:#1e3350;border:1px solid #3d6fa8;" : "border:1px solid transparent;");
      if (!active) {
        row.onmouseenter = () => { row.style.background = "#23232b"; };
        row.onmouseleave = () => { row.style.background = "transparent"; };
      }
      const nm = document.createElement("div");
      nm.textContent = label;
      nm.style.cssText = "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;" +
        "white-space:nowrap;color:" + (isDir ? "#8fc3ff" : "#dfe4ec") + ";";
      row.appendChild(nm);
      if (desc) {
        const meta = document.createElement("div");
        meta.textContent = desc;
        meta.style.cssText = "flex:0 0 auto;color:#8a93a3;font-size:12px;";
        row.appendChild(meta);
      }
      row.onclick = onClick;
      body.appendChild(row);
    };

    const base = String(res.dir || "");
    const sep = base && !/[\\/]$/.test(base) ? "\\" : "";

    // 上一级
    const trimmed = base.replace(/[\\/]+$/, "");
    const k = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    if (k > 0) {
      mkRow("⬆ 上一级", trimmed.slice(0, k), () => {
        dirInp.value = trimmed.slice(0, k);
        load();
      }, true, false);
    }
    // 子目录
    for (const name of (res.dirs || [])) {
      mkRow("📁 " + name, "", () => {
        dirInp.value = base + sep + name;
        load();
      }, true, false);
    }
    // 视频
    const files = res.files || [];
    if (!files.length && !(res.dirs || []).length && !k) {
      body.innerHTML = '<div style="padding:16px;color:#8a93a3;">这个目录里没有视频'
        + (base ? "（" + base + "）" : "") + "</div>";
      return;
    }
    for (const f of files) {
      const active = f.path === curPath || (!curPath && f.name === curName);
      mkRow(f.name,
            f.w + "×" + f.h + " · " + f.fps.toFixed(2) + "fps · " + f.frames + " 帧 · " +
            fmtSecs(f.duration) + " · " + fmtSize(f.size),
            () => pick(f), false, active);
    }
  };

  btnGo.onclick = load;
  dirInp.addEventListener("keydown", (e) => { if (e.key === "Enter") load(); });
  load();
}

async function refreshMeta(node, force) {
  const st = node.__saiVid;
  if (!st) return;
  const custom = String(widgetVal(node, "video_path") || "").trim().replace(/^"|"$/g, "");
  const name = String(widgetVal(node, "video") || "");
  if (!custom && !name) {
    st.meta = null;
    renderPanel(node);
    return;
  }

  const same = st.meta && ((custom && st.meta.path === custom) ||
                           (!custom && st.meta.name === name));
  if (!force && same) { renderPanel(node); return; }

  if (custom) {
    const k = Math.max(custom.lastIndexOf("\\"), custom.lastIndexOf("/"));
    const dir = k > 0 ? custom.slice(0, k) : "";
    const res = await loadList(dir);
    st.meta = (res.files || []).find((f) => f.path === custom) || null;
  } else {
    const res = await loadList("");
    st.meta = (res.files || []).find((f) => f.name === name) || null;
  }
  renderPanel(node);
}

app.registerExtension({
  name: "comfy.sai.videoloader",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "SAIVideoLoader") return;

    const oc = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = oc ? oc.apply(this, arguments) : undefined;
      const node = this;

      // ComfyUI 会因为节点输出 IMAGE 自动在节点下方再铺一份预览，
      // 我们面板里已经有视频了，关掉以免重复。
      // 不同前端版本认的字段不一样，全部清一遍，并且延迟重设（创建过程中会被覆盖）。
      const killPreview = (n) => {
        try {
          n.hideOutputImages = true;
          n.imgs = null;
          n.images = null;
        } catch (e) { /* 忽略 */ }
      };
      killPreview(node);
      setTimeout(() => killPreview(node), 50);
      setTimeout(() => killPreview(node), 500);
      setTimeout(() => killPreview(node), 1500);

      // 诊断：把页面上所有 video 元素列出来，方便判断多出来的那个是谁渲染的
      setTimeout(() => {
        try {
          const vs = document.querySelectorAll("video");
          console.log("[SAI] 页面上 video 元素数量: " + vs.length);
          vs.forEach((v, i) => {
            const p = v.parentElement;
            console.log("  [" + i + "] 父级class=" + (p ? p.className : "?") +
                        " | 尺寸=" + v.clientWidth + "×" + v.clientHeight +
                        " | src=" + String(v.src || "").slice(0, 70));
          });
        } catch (e) { /* 忽略 */ }
      }, 2500);

      if (typeof node.addDOMWidget === "function") {
        const box = buildUI(node);
        const w = node.addDOMWidget("sai_video_info", "div", box, { serialize: false });
        if (w) w.__h = 0;
        if (w) {
          // 固定高度：动态跟随会自激（节点自己变形），这里保稳
          w.computeSize = function (width) {
            return [Math.max(200, width || node.size[0]), w.__h || PANEL_H];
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
            console.log("[SAI] 面板高度 top=" + Math.round(t) + " 节点高=" +
                        Math.round(node.size[1]) + " -> " + h);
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
          return rr;
        };

        // 参数变了 → 更新面板（滑块 / 文字 / 视频范围）
        for (const nm of ["start_frame", "end_frame", "out_w", "out_h", "keep_aspect", "step"]) {
          const dw = widgetOf(node, nm);
          if (!dw) continue;
          const prev = dw.callback;
          dw.callback = function () {
            if (prev) prev.apply(this, arguments);
            setTimeout(() => { try { renderPanel(node); } catch (e) { /* 忽略 */ } }, 0);
          };
        }
        // 固定长度变了：立刻按新长度重算裁剪区间
        const fw = widgetOf(node, "fixed_len");
        if (fw) {
          const prev = fw.callback;
          fw.callback = function () {
            if (prev) prev.apply(this, arguments);
            setTimeout(() => {
              try {
                applyFixedLen(node, "start");
                renderPanel(node);
              } catch (e) { /* 忽略 */ }
            }, 0);
          };
        }

        const pw = widgetOf(node, "video_path");
        if (pw) {
          const prev = pw.callback;
          pw.callback = function () {
            if (prev) prev.apply(this, arguments);
            setTimeout(() => { try { refreshMeta(node, true); } catch (e) { /* 忽略 */ } }, 30);
          };
        }

        const vw = widgetOf(node, "video");
        if (vw) {
          const prev = vw.callback;
          vw.callback = function () {
            if (prev) prev.apply(this, arguments);
            // 用下拉 / ◀ ▶ 切换时，清掉自定义路径，否则路径优先会让切换看起来无效
            try {
              if (String(widgetVal(node, "video_path") || "").trim()) {
                const pw2 = widgetOf(node, "video_path");
                if (pw2) pw2.value = "";   // 直接改值，不触发它自己的 callback
              }
            } catch (e) { /* 忽略 */ }
            setTimeout(() => { try { refreshMeta(node, true); } catch (e) { /* 忽略 */ } }, 30);
          };
        }

        let lastW = node.size[0];
        let lastH = node.size[1];
        node.__saiTimer = setInterval(() => {
          try {
            if (node.size[0] !== lastW) {
              lastW = node.size[0];
              syncW();
            }
            if (node.size[1] !== lastH || !(w && w.__h)) {
              lastH = node.size[1];
              fitH();
            }
          } catch (e) { /* 忽略 */ }
        }, 300);
        const orm = node.onRemoved;
        node.onRemoved = function () {
          try { clearInterval(node.__saiTimer); } catch (e) { /* 忽略 */ }
          try { cancelAnimationFrame(node.__saiRaf); } catch (e) { /* 忽略 */ }
          const rr = orm ? orm.apply(this, arguments) : undefined;
          return rr;
        };

        setTimeout(() => { try { syncW(); refreshMeta(node, false); } catch (e) { /* 忽略 */ } }, 200);
        setTimeout(syncW, 700);
      }
      return r;
    };

    // 执行完前端可能又把输出预览填回来，这里再清一次
    const oe = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const rr = oe ? oe.apply(this, arguments) : undefined;
      try {
        this.hideOutputImages = true;
        this.imgs = null;
        this.images = null;
      } catch (e) { /* 忽略 */ }
      return rr;
    };

    const ocfg = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      const r = ocfg ? ocfg.apply(this, arguments) : undefined;
      const node = this;
      setTimeout(() => { try { refreshMeta(node, true); } catch (e) { /* 忽略 */ } }, 240);
      return r;
    };
  },
});
