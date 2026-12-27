# -*- coding: utf-8 -*-
"""sai资产文本 — 提示词文本框 + 素材库 txt 存取（本地自定义文件夹）。"""

from __future__ import annotations

import os
import re
import time


class SAIAssetText:
    """sai资产文本：提示词文本框（复制/粘贴/清空/加入素材库），可保存为自定义文件夹下的 txt 并预览回填。"""

    _last_seen: dict = {}

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"default": "", "multiline": True, "dynamicPrompts": False}),
            },
            "optional": {
                "input_text": ("STRING", {"forceInput": True}),
            },
            "hidden": {"unique_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "run"
    CATEGORY = "sai/文本"
    OUTPUT_NODE = False

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # 永远重新执行：否则节点命中缓存时 ComfyUI 不发 executed 事件，前端就拿不到 ui.asset_text
        return float("nan")

    def run(self, text: str = "", input_text=None, unique_id=None):
        uid = str(unique_id) if unique_id is not None else ""
        prev = SAIAssetText._last_seen.get(uid)
        cur = str(text or "")
        upstream = "" if input_text is None else str(input_text)
        if upstream.strip():
            # 上游连了文本：上游内容变化时才刷新文本框（覆盖当前内容）；
            # 上游没变时优先保留用户在文本框里编辑/回填后的内容
            changed = prev is None or prev.get("upstream", "") != upstream
            out = upstream if changed else (cur if cur.strip() else upstream)
        else:
            out = cur
        if uid:
            SAIAssetText._last_seen[uid] = {"upstream": upstream, "text": out}
        return {"ui": {"asset_text": [out]}, "result": (out,)}


NODE_CLASS_MAPPINGS = {"SAIAssetText": SAIAssetText}
NODE_DISPLAY_NAME_MAPPINGS = {"SAIAssetText": "sai资产文本"}


# ---------------------------------------------------------------- 素材库 txt 存取

def _asset_safe_name(raw: str) -> str:
    name = str(raw or "").strip()
    if name.lower().endswith(".txt"):
        name = name[:-4]
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    return name[:120]


def _asset_folder(raw: str) -> str:
    folder = os.path.expanduser(str(raw or "").strip().strip('"'))
    if not folder:
        raise ValueError("请填写自定义保存文件夹路径")
    return os.path.abspath(folder)


def _asset_save(folder_raw: str, title: str, text: str) -> dict:
    folder = _asset_folder(folder_raw)
    os.makedirs(folder, exist_ok=True)
    base = _asset_safe_name(title)
    if not base:
        base = "sai_prompt_" + time.strftime("%Y%m%d_%H%M%S")
    path = os.path.join(folder, base + ".txt")
    if os.path.exists(path):
        i = 2
        while os.path.exists(os.path.join(folder, "%s_%d.txt" % (base, i))):
            i += 1
        path = os.path.join(folder, "%s_%d.txt" % (base, i))
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(str(text or ""))
    return {"ok": True, "path": path, "folder": folder, "name": os.path.basename(path), "bytes": os.path.getsize(path)}


def _asset_list(folder_raw: str) -> dict:
    folder = _asset_folder(folder_raw)
    if not os.path.isdir(folder):
        return {"ok": True, "folder": folder, "exists": False, "files": []}
    files = []
    for fn in os.listdir(folder):
        p = os.path.join(folder, fn)
        if not os.path.isfile(p) or not fn.lower().endswith(".txt"):
            continue
        st = os.stat(p)
        files.append({"name": fn, "size": st.st_size, "mtime": int(st.st_mtime)})
    files.sort(key=lambda x: (-x["mtime"], x["name"]))
    return {"ok": True, "folder": folder, "exists": True, "files": files}


def _asset_read(folder_raw: str, name_raw: str) -> dict:
    folder = _asset_folder(folder_raw)
    name = str(name_raw or "").strip()
    if not name or os.path.basename(name) != name or not name.lower().endswith(".txt"):
        raise ValueError("文件名不合法")
    path = os.path.join(folder, name)
    if not os.path.isfile(path):
        raise FileNotFoundError("文件不存在：" + name)
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        content = f.read()
    return {"ok": True, "folder": folder, "name": name, "text": content, "size": os.path.getsize(path)}


def _asset_rename(folder_raw: str, name_raw: str, new_raw: str) -> dict:
    folder = _asset_folder(folder_raw)
    old = str(name_raw or "").strip()
    if not old or os.path.basename(old) != old or not old.lower().endswith(".txt"):
        raise ValueError("原文件名不合法")
    old_path = os.path.join(folder, old)
    if not os.path.isfile(old_path):
        raise FileNotFoundError("文件不存在：" + old)
    base = _asset_safe_name(new_raw)
    if not base:
        raise ValueError("新文件名不能为空")
    new = base + ".txt"
    if new == old:
        return {"ok": True, "name": old, "folder": folder, "path": old_path, "unchanged": True}
    new_path = os.path.join(folder, new)
    if os.path.exists(new_path):
        raise FileExistsError("已存在同名文件：" + new)
    os.rename(old_path, new_path)
    return {"ok": True, "name": new, "folder": folder, "path": new_path}


# ---------------------------------------------------------------- aiohttp 路由

def register_routes(prompt_server) -> None:
    from aiohttp import web

    routes = prompt_server.routes

    # ---- sai资产文本 · 素材库（本地自定义文件夹 txt 存取）
    @routes.post("/sai-asset/save")
    async def _asset_save_route(request):
        try:
            body = await request.json()
        except Exception:
            body = {}
        try:
            return web.json_response(_asset_save(body.get("folder", ""), body.get("title", ""), body.get("text", "")))
        except Exception as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=400)

    @routes.get("/sai-asset/list")
    async def _asset_list_route(request):
        try:
            return web.json_response(_asset_list(request.query.get("folder", "")))
        except Exception as exc:
            return web.json_response({"ok": False, "error": str(exc), "files": []}, status=400)

    @routes.get("/sai-asset/read")
    async def _asset_read_route(request):
        try:
            return web.json_response(_asset_read(request.query.get("folder", ""), request.query.get("name", "")))
        except Exception as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=400)

    @routes.post("/sai-asset/rename")
    async def _asset_rename_route(request):
        try:
            body = await request.json()
        except Exception:
            body = {}
        try:
            return web.json_response(_asset_rename(body.get("folder", ""), body.get("name", ""), body.get("newName", "")))
        except Exception as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=400)
