"""SAI 图像加载（目录 / 图库）

- 支持 output / input / temp 三个默认目录，也支持任意自定义绝对路径
- 节点内按钮打开图库：搜索 / 缩略图缩放 / 删除到系统回收站
- 输出 IMAGE、MASK、文件名、完整路径、宽、高
"""

import os
import re
import json
import base64
import hashlib
import locale
import time

_HERE = os.path.dirname(os.path.abspath(__file__))
_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp")
_THUMB_CACHE = os.path.join(_HERE, ".thumbcache")
_STATE_DIR = os.path.join(_HERE, ".state")

SOURCE_CUSTOM = "自定义目录"

# 中文按 Windows 的拼音排序规则（失败则退回 Unicode 码位）
_LOCALE_READY = False


def _init_locale():
    global _LOCALE_READY
    if _LOCALE_READY:
        return
    for loc in ("Chinese_China.936", "Chinese", "zh_CN.UTF-8", "zh_CN"):
        try:
            locale.setlocale(locale.LC_COLLATE, loc)
            _LOCALE_READY = True
            return
        except Exception:
            continue


def _collate(text):
    try:
        return locale.strxfrm(text)
    except Exception:
        return text


def _name_key(name):
    """自然排序键：数字按数值比较，中文按拼音。"""
    parts = re.split(r"(\d+)", str(name).lower())
    key = []
    for part in parts:
        if not part:
            continue
        if part.isdigit():
            key.append((0, int(part), ""))
        else:
            key.append((1, 0, _collate(part)))
    return key


# ---------------------------------------------------------------- 目录处理

def _roots():
    try:
        import folder_paths
        return {
            "output": os.path.abspath(folder_paths.get_output_directory()),
            "input": os.path.abspath(folder_paths.get_input_directory()),
            "temp": os.path.abspath(folder_paths.get_temp_directory()),
        }
    except Exception:
        # 兜底：从包位置反推 ComfyUI 根目录（custom_nodes/<pkg> → 上两级）
        base = os.path.dirname(os.path.dirname(_HERE))
        return {
            "output": os.path.join(base, "output"),
            "input": os.path.join(base, "input"),
            "temp": os.path.join(base, "temp"),
        }


def _base_dir(source, directory=""):
    src = str(source or "output").strip()
    if src == SOURCE_CUSTOM:
        d = str(directory or "").strip().strip('"')
        if d and os.path.isdir(d):
            return os.path.abspath(d)
        return ""
    return _roots().get(src, _roots()["output"])


def _is_image(name):
    return str(name).lower().endswith(_IMAGE_EXTS)


def _scan(base, recursive=False, query="", sort="最新优先", limit=4000):
    """扫描目录下的图片，返回 [{name, path, size, mtime}]"""
    if not base or not os.path.isdir(base):
        return []
    q = str(query or "").strip().lower()
    items = []

    def add(dirpath, name):
        if not _is_image(name):
            return
        if q and q not in name.lower():
            return
        fp = os.path.join(dirpath, name)
        try:
            st = os.stat(fp)
        except OSError:
            return
        items.append({
            "name": name,
            "path": fp,
            "size": st.st_size,
            "mtime": st.st_mtime,
        })

    if recursive:
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d != "__pycache__"]
            for fn in filenames:
                add(dirpath, fn)
                if len(items) >= limit:
                    break
            if len(items) >= limit:
                break
    else:
        try:
            for entry in os.scandir(base):
                if entry.is_file():
                    add(base, entry.name)
                    if len(items) >= limit:
                        break
        except OSError:
            return []

    _init_locale()
    if q:
        # 搜索时：匹配位置靠前的排前面（"你是小孩" 优先于 "我才不是小孩"）
        items.sort(key=lambda x: (x["name"].lower().find(q), _name_key(x["name"])))
    elif sort == "最旧优先":
        items.sort(key=lambda x: x["mtime"])
    elif sort in ("自然排序", "文件名"):
        items.sort(key=lambda x: _name_key(x["name"]))
    else:
        items.sort(key=lambda x: -x["mtime"])
    return items


def _resolve(image, source, directory):
    """把 image 值解析成真实路径：绝对路径优先，否则按目录拼。"""
    v = str(image or "").strip().strip('"')
    if not v:
        return None
    if os.path.isabs(v) and os.path.isfile(v):
        return v
    base = _base_dir(source, directory)
    if not base:
        return None
    p = os.path.join(base, v)
    return p if os.path.isfile(p) else None


def _pick_by_round(node_id, pool_paths):
    """洗牌抽签：一轮内每张只抽一次，抽完自动进入下一轮。

    状态按「节点 id + 当前池指纹」保存，换目录/换排序/换递归会自动重开一轮。
    """
    import hashlib
    import random as _random

    pool = list(pool_paths)
    if not pool:
        return None, 1, 0, 0
    try:
        os.makedirs(_STATE_DIR, exist_ok=True)
    except Exception:
        pass

    sig = hashlib.md5("|".join(pool).encode("utf-8", "ignore")).hexdigest()[:16]
    path = os.path.join(_STATE_DIR, f"rand_{node_id or '0'}.json")

    st = None
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                st = json.load(f)
        except Exception:
            st = None

    if not st or st.get("sig") != sig:
        st = {"sig": sig, "round": 1, "remaining": pool[:], "total": len(pool)}
        _random.Random().shuffle(st["remaining"])

    if not st["remaining"]:
        st["round"] = int(st.get("round", 1)) + 1
        st["remaining"] = pool[:]
        _random.Random().shuffle(st["remaining"])

    pick = st["remaining"].pop(0)
    st["last"] = pick
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(st, f, ensure_ascii=False)
    except Exception:
        pass
    return pick, st["round"], len(st["remaining"]), st["total"]


# ---------------------------------------------------------------- 图像读取

def _to_tensor(path):
    from PIL import Image, ImageOps
    import numpy as np
    import torch

    img = Image.open(path)
    img = ImageOps.exif_transpose(img)
    if img.mode == "RGBA":
        alpha = np.array(img.getchannel("A")).astype(np.float32) / 255.0
        mask = 1.0 - alpha
        img = img.convert("RGB")
    else:
        img = img.convert("RGB")
        mask = np.zeros((img.height, img.width), dtype=np.float32)

    arr = np.array(img).astype(np.float32) / 255.0
    return torch.from_numpy(arr)[None, ], torch.from_numpy(mask)[None, ]


def _placeholder():
    import numpy as np
    import torch
    arr = np.full((1, 64, 64, 3), 0.5, dtype=np.float32)
    m = np.zeros((1, 64, 64), dtype=np.float32)
    return torch.from_numpy(arr), torch.from_numpy(m)


# ---------------------------------------------------------------- 元数据

_META_KEYS = ("prompt", "workflow", "parameters", "Description", "Software", "Comment")


def _read_metadata(path):
    """读取 PNG/JPEG 内嵌的生成参数，返回 JSON 字符串（没有则空串）。"""
    try:
        from PIL import Image
        with Image.open(path) as im:
            info = dict(im.info or {})
    except Exception:
        return ""

    out = {}
    for k in _META_KEYS:
        if k in info:
            v = info[k]
            if isinstance(v, (bytes, bytearray)):
                v = v.decode("utf-8", "ignore")
            out[k] = v

    if not out:
        # 兜底：把能序列化的字段都带上
        for k, v in info.items():
            if isinstance(v, (bytes, bytearray)):
                try:
                    v = v.decode("utf-8", "ignore")
                except Exception:
                    continue
            try:
                json.dumps(v)
            except Exception:
                continue
            out[k] = v

    if not out:
        return ""

    # prompt 若是 JSON 字符串，顺便解析成对象，方便下游按 key 读取
    for key in ("prompt", "workflow"):
        if isinstance(out.get(key), str):
            try:
                out[key] = json.loads(out[key])
            except Exception:
                pass
    return json.dumps(out, ensure_ascii=False)


# ---------------------------------------------------------------- 详情栏元数据

_EXT_MOD = None
_EXT_TRIED = False


def _ext_mod():
    """取 extract.py 模块（里面有完整的提示词链接解析，支持 PJTextCombine / CharDB 等）。"""
    global _EXT_MOD, _EXT_TRIED
    if not _EXT_TRIED:
        _EXT_TRIED = True
        m = globals().get("_mod")
        if m is not None and hasattr(m, "Resolver"):
            _EXT_MOD = m
        else:
            try:
                import importlib.util as _ilu
                spec = _ilu.spec_from_file_location("sai_extract_meta", os.path.join(_HERE, "extract.py"))
                mm = _ilu.module_from_spec(spec)
                spec.loader.exec_module(mm)
                _EXT_MOD = mm
            except Exception as e:
                print("[SAI] 元数据解析器加载失败:", e)
    return _EXT_MOD


def _parse_meta(path):
    """给图库详情栏用的结构化元数据（提示词 / 采样参数 / LoRA）。"""
    out = {
        "ok": True,
        "comment": "",
        "negative": "",
        "seed": "",
        "steps": "",
        "cfg": "",
        "sampler": "",
        "scheduler": "",
        "denoise": "",
        "loras": [],
        "dims": "",
        "note": "",
    }

    # 图片真实尺寸（不解码，只读头）
    try:
        from PIL import Image
        with Image.open(path) as im:
            out["dims"] = "%d x %d" % (im.size[0], im.size[1])
    except Exception:
        pass

    raw = _read_metadata(path)
    if not raw:
        out["note"] = "这张图没有生成信息（不是 ComfyUI 出的，或者元数据被洗过）"
        return out
    try:
        meta = json.loads(raw)
    except Exception:
        out["note"] = "元数据不是合法 JSON"
        return out

    prompt = meta.get("prompt") if isinstance(meta, dict) else None
    if isinstance(prompt, str):
        try:
            prompt = json.loads(prompt)
        except Exception:
            prompt = None
    if not isinstance(prompt, dict):
        # A1111 / 其他格式：把 parameters 之类的纯文本直接当提示词
        if isinstance(meta, dict):
            for k in ("parameters", "Comment", "Description"):
                v = meta.get(k)
                if isinstance(v, str) and v.strip():
                    out["comment"] = v
                    out["note"] = "非 ComfyUI 格式，只显示原始参数文本"
                    break
        return out

    def find(ct):
        for n in prompt.values():
            if isinstance(n, dict) and n.get("class_type") == ct:
                return n
        return None

    # 多个采样器时，优先挑真正接 latent 的那个（放大/细化用的采样器也会叫 KSampler）
    sampler = None
    fallback = None
    for n in prompt.values():
        if not isinstance(n, dict):
            continue
        if n.get("class_type") in ("KSampler", "KSamplerAdvanced"):
            if fallback is None:
                fallback = n
            if "latent_image" in (n.get("inputs") or {}):
                sampler = n
                break
    sampler = sampler or fallback
    ins = (sampler or {}).get("inputs") or {}

    def val(v, want=None, depth=0):
        """参数可能是个节点链接（PrimitiveFloat / easy int 之类），顺着取真实值。
        want = 期望的字段名，优先取同名 key，避免从多字段节点里拿错。"""
        if depth > 6:
            return v
        if isinstance(v, (list, tuple)) and v and isinstance(v[0], str):
            n = prompt.get(v[0])
            if isinstance(n, dict):
                i2 = n.get("inputs") or {}
                wants = want if isinstance(want, (list, tuple)) else ([want] if want else [])
                for w in wants:
                    if w in i2:
                        return val(i2[w], want, depth + 1)
                for k in ("value", "seed", "steps", "cfg", "sampler_name", "scheduler",
                          "denoise", "number", "int", "float"):
                    if k in i2:
                        return val(i2[k], want, depth + 1)
        return v

    for key in ("seed", "noise_seed"):
        v = val(ins.get(key), "seed")
        if isinstance(v, (int, float)):
            out["seed"] = str(int(v))
            break
    for key, dst in (("steps", "steps"), ("cfg", "cfg"), ("sampler_name", "sampler"),
                     ("scheduler", "scheduler"), ("denoise", "denoise")):
        v = val(ins.get(key), (key, "sampler") if key == "sampler_name" else key)
        if isinstance(v, (int, float)) or (isinstance(v, str) and v):
            out[dst] = str(v)

    def text_of(link, depth=0):
        """顺着链接找文本节点的 text。SAI 提示词节点接了 text_in 时，优先取上游（最后一级）。"""
        if depth > 8 or not isinstance(link, (list, tuple)) or not link:
            return ""
        n = prompt.get(str(link[0]))
        if not isinstance(n, dict):
            return ""
        i2 = n.get("inputs") or {}
        # SAI 提示词 / 负面提示词：text_in 连了线就用上游的，没连才用自己的文本
        if n.get("class_type") in ("SAIPromptText", "SAINegativePrompt"):
            tin = i2.get("text_in")
            if isinstance(tin, (list, tuple)) and tin:
                r = text_of(tin, depth + 1)
                if r:
                    return r
        for key in ("text", "Text", "prompt", "Prompt", "string", "String", "value", "Value"):
            t = i2.get(key)
            if isinstance(t, str) and t.strip():
                return t
        for v in i2.values():
            if isinstance(v, (list, tuple)) and v and isinstance(v[0], str):
                r = text_of(v, depth + 1)
                if r:
                    return r
        return ""

    out["comment"] = text_of(ins.get("positive"))
    out["negative"] = text_of(ins.get("negative"))

    # 优先用 extract.py 的完整解析器：能拼 PJTextCombine、能查 CharDB 素材、能穿 GoohaiDisplayAny
    ext = _ext_mod()
    if ext:
        try:
            rr = ext.Resolver(prompt, "en")
            for key, dst in (("positive", "comment"), ("negative", "negative")):
                lk = ins.get(key)
                if isinstance(lk, (list, tuple)) and lk:
                    t = rr.resolve(lk[0], lk[1])
                    if isinstance(t, str) and t.strip():
                        out[dst] = t
        except Exception:
            pass

    # 有些工作流把 <lora:...> 写在 CLIPTextEncode 里，真正的提示词在通配符节点
    def only_lora(s):
        return bool(s) and bool(re.fullmatch(r"(?:\s*<lora:[^>]+>\s*)+", s))

    if only_lora(out["comment"]):
        for n in prompt.values():
            if isinstance(n, dict) and n.get("class_type") in (
                    "ImpactWildcardProcessor", "ImpactWildcardEncode"):
                t = (n.get("inputs") or {}).get("populated_text")
                if isinstance(t, str) and t.strip() and not only_lora(t):
                    out["comment"] = t
                    break

    loras = []
    for n in prompt.values():
        if not isinstance(n, dict):
            continue
        ct = n.get("class_type", "")
        i2 = n.get("inputs") or {}
        if ct in ("LoraLoader", "LoraLoaderModelOnly"):
            nm = i2.get("lora_name")
            if isinstance(nm, str) and nm:
                loras.append("%s (%s)" % (os.path.basename(nm), i2.get("strength_model")))
        elif ct == "Power Lora Loader (rgthree)":
            for k, v in i2.items():
                if k.startswith("lora_") and isinstance(v, dict) and v.get("lora") and v.get("on"):
                    loras.append("%s (%s)" % (os.path.basename(str(v["lora"])), v.get("strength")))
        elif ct == "Lora Loader (LoraManager)":
            raw = i2.get("loras")
            try:
                arr = json.loads(raw) if isinstance(raw, str) else raw
            except Exception:
                arr = None
            if isinstance(arr, list):
                for x in arr:
                    if isinstance(x, dict):
                        nm = x.get("name") or x.get("lora")
                        if nm:
                            loras.append("%s (%s)" % (os.path.basename(str(nm)), x.get("strength", 1)))
    out["loras"] = loras

    if not out["dims"]:
        for ct in ("EmptyLatentImage", "EmptySD3LatentImage"):
            n = find(ct)
            if n:
                i3 = n.get("inputs") or {}
                w, h = i3.get("width"), i3.get("height")
                if w and h:
                    out["dims"] = "%s x %s" % (w, h)
                    break
    return out


# ---------------------------------------------------------------- 回收站

def _to_recycle_bin(path):
    """Windows：调用 SHFileOperationW 删除到回收站；其他平台退化为删除。"""
    path = os.path.abspath(path)
    if not os.path.exists(path):
        raise FileNotFoundError(path)

    if os.name != "nt":
        os.remove(path)
        return "deleted"

    import ctypes
    from ctypes import wintypes

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND),
            ("wFunc", wintypes.UINT),
            ("pFrom", wintypes.LPCWSTR),
            ("pTo", wintypes.LPCWSTR),
            ("fFlags", ctypes.c_uint16),
            ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    FO_DELETE = 3
    FOF_SILENT = 0x0004
    FOF_NOCONFIRMATION = 0x0010
    FOF_ALLOWUNDO = 0x0040
    FOF_NOERRORUI = 0x0400

    op = SHFILEOPSTRUCTW()
    op.hwnd = None
    op.wFunc = FO_DELETE
    op.pFrom = path + "\0"
    op.pTo = None
    op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI

    res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if res != 0:
        raise OSError(f"删除到回收站失败（code={res}）")
    return "recycled"


# ---------------------------------------------------------------- 缩略图

def _thumb_path(path, width):
    try:
        st = os.stat(path)
    except OSError:
        return None
    key = f"{path}|{st.st_mtime_ns}|{st.st_size}|{width}"
    h = hashlib.md5(key.encode("utf-8", "ignore")).hexdigest()
    os.makedirs(_THUMB_CACHE, exist_ok=True)
    return os.path.join(_THUMB_CACHE, h + ".jpg")


def _make_thumb(path, width):
    dst = _thumb_path(path, width)
    if dst and os.path.exists(dst):
        return dst
    from PIL import Image, ImageOps
    img = Image.open(path)
    img = ImageOps.exif_transpose(img).convert("RGB")
    w, h = img.size
    width = max(32, min(int(width), 1024))
    if w > width:
        img = img.resize((width, max(1, round(h * width / w))), Image.LANCZOS)
    img.save(dst, "JPEG", quality=82)
    return dst


# ---------------------------------------------------------------- 节点

class SAIImageLoader:
    """加载本地图片，支持自定义目录与图库浏览。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("STRING", {"default": "", "multiline": False}),
            },
            "optional": {
                "source": (["output", "input", "temp", SOURCE_CUSTOM], {"default": "output"}),
                "directory": ("STRING", {"default": "", "multiline": False}),
                "sort": (["自然排序", "最新优先", "最旧优先"], {"default": "自然排序"}),
                "recursive": ("BOOLEAN", {"default": False}),
                "random": ("BOOLEAN", {"default": False}),
                # 顺序：每点一次运行自动跳到目录里的下一张
                "sequential": ("BOOLEAN", {"default": False}),
            },
            "hidden": {"node_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ("IMAGE", "MASK", "STRING", "STRING", "STRING")
    RETURN_NAMES = ("图像", "遮罩", "文件名", "完整路径", "元数据")
    FUNCTION = "load"
    CATEGORY = "SAI"
    DESCRIPTION = "加载本地图片：支持 output/input/temp 与自定义目录，带图库(搜索/缩放/删除到回收站)"

    @classmethod
    def IS_CHANGED(cls, image="", source="output", directory="", sort="自然排序",
                   recursive=False, random=False, **kwargs):
        # 随机模式：返回 NaN 让 ComfyUI 每次都重新执行（否则会命中缓存不抽签）
        if random:
            return float("NaN")
        p = _resolve(image, source, directory)
        try:
            return os.path.getmtime(p) if p else 0
        except Exception:
            return 0

    def load(self, image="", source="output", directory="", sort="自然排序",
             recursive=False, random=False, sequential=False, node_id=""):
        src = str(source)
        if src == SOURCE_CUSTOM and not str(directory or "").strip():
            # 自定义目录没填时退回 output，避免直接报错
            src = "output"

        # 随机：从当前目录的图片池里洗牌抽一张
        if random:
            base = _base_dir(src, directory)
            items = _scan(base, recursive=bool(recursive), sort=str(sort), limit=20000)
            pick, _r, _l, _t = _pick_by_round(node_id, [it["path"] for it in items])
            if pick:
                image = pick

        # 顺序：每次执行自动跳到目录里的下一张（和 random 一样，在执行时才决定）
        seq_pick = ""
        if sequential and not random:
            base = _base_dir(src, directory)
            items = _scan(base, recursive=bool(recursive), sort=str(sort), limit=20000)
            names = [it["path"] for it in items]
            if names:
                cur = _resolve(image, src, directory) or ""
                try:
                    idx = names.index(cur)
                except ValueError:
                    idx = -1
                seq_pick = names[(idx + 1) % len(names)]
                if seq_pick:
                    image = seq_pick

        path = _resolve(image, src, directory)
        if not path:
            # 没选图时给一张占位，不让工作流中断
            img, mask = _placeholder()
            return (img, mask, "", "", "")

        img, mask = _to_tensor(path)
        base = _base_dir(src, directory)
        rel = os.path.basename(path)
        if base:
            try:
                rel = os.path.relpath(path, base).replace("\\", "/")
            except Exception:
                rel = os.path.basename(path)

        res = (img, mask, rel, path, _read_metadata(path))
        if seq_pick:
            # 把下一张回传给前端，让 image 框跟着更新
            return {"ui": {"sai_seq": [seq_pick]}, "result": res}
        return {"ui": {}, "result": res}


NODE_CLASS_MAPPINGS = {"SAIImageLoader": SAIImageLoader}
NODE_DISPLAY_NAME_MAPPINGS = {"SAIImageLoader": "SAI 图像加载（目录 / 图库）"}

# 合并「提示词提取」节点（同包独立文件，加载失败不影响加载器）
try:
    import importlib.util as _ilu
    _spec = _ilu.spec_from_file_location("sai_extract", os.path.join(_HERE, "extract.py"))
    _mod = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    NODE_CLASS_MAPPINGS.update(_mod.NODE_CLASS_MAPPINGS)
    NODE_DISPLAY_NAME_MAPPINGS.update(_mod.NODE_DISPLAY_NAME_MAPPINGS)
except Exception as _e:
    print("[SAI] 提示词提取节点加载失败:", _e)

# 合并「快捷参数」节点（提示词 / 尺寸 / 采样器 / 调度器 / 种子）
try:
    import importlib.util as _ilu2
    _spec2 = _ilu2.spec_from_file_location("sai_quick", os.path.join(_HERE, "quick_nodes.py"))
    _qmod = _ilu2.module_from_spec(_spec2)
    _spec2.loader.exec_module(_qmod)
    NODE_CLASS_MAPPINGS.update(_qmod.NODE_CLASS_MAPPINGS)
    NODE_DISPLAY_NAME_MAPPINGS.update(_qmod.NODE_DISPLAY_NAME_MAPPINGS)
except Exception as _e:
    print("[SAI] 快捷参数节点加载失败:", _e)

# 合并「皮肤调色」节点（人像分割 + 肤色蒙版 + HSL 调色）
try:
    _spec3 = _ilu.spec_from_file_location("sai_skin", os.path.join(_HERE, "skin_nodes.py"))
    _smod = _ilu.module_from_spec(_spec3)
    _spec3.loader.exec_module(_smod)
    NODE_CLASS_MAPPINGS.update(_smod.NODE_CLASS_MAPPINGS)
    NODE_DISPLAY_NAME_MAPPINGS.update(_smod.NODE_DISPLAY_NAME_MAPPINGS)
except Exception as _e:
    print("[SAI] 皮肤调色节点加载失败:", _e)

# 合并「sai资产文本」节点（提示词文本框 + 素材库）
try:
    _spec4 = _ilu.spec_from_file_location("sai_asset_node", os.path.join(_HERE, "sai_asset_node.py"))
    _gmod = _ilu.module_from_spec(_spec4)
    _spec4.loader.exec_module(_gmod)
    NODE_CLASS_MAPPINGS.update(_gmod.NODE_CLASS_MAPPINGS)
    NODE_DISPLAY_NAME_MAPPINGS.update(_gmod.NODE_DISPLAY_NAME_MAPPINGS)
except Exception as _e:
    print("[SAI] 资产文本节点加载失败:", _e)

WEB_DIRECTORY = "./web"


# ---------------------------------------------------------------- 路由

try:
    from aiohttp import web as _web
    from server import PromptServer as _PS

    @_PS.instance.routes.get("/sai-img/gallery")
    async def _gallery(request):
        return _web.FileResponse(os.path.join(_HERE, "web", "gallery.html"))

    @_PS.instance.routes.get("/sai-img/state")
    async def _state(request):
        nid = request.query.get("node") or "0"
        path = os.path.join(_STATE_DIR, f"rand_{nid}.json")
        if not os.path.exists(path):
            return _web.json_response({"round": 1, "left": 0, "total": 0, "last": "", "dims": ""})
        try:
            with open(path, "r", encoding="utf-8") as f:
                st = json.load(f)
            rem = st.get("remaining") or []
            last = st.get("last", "")
            dims = ""
            if last and os.path.isfile(last):
                try:
                    from PIL import Image
                    with Image.open(last) as im:
                        dims = "%d × %d" % (im.size[0], im.size[1])
                except Exception:
                    pass
            return _web.json_response({
                "round": st.get("round", 1),
                "left": len(rem),
                "total": st.get("total", 0),
                "last": last,
                "next": rem[0] if rem else "",
                "dims": dims,
            })
        except Exception:
            return _web.json_response({"round": 1, "left": 0, "total": 0, "last": ""})

    @_PS.instance.routes.get("/sai-img/roots")
    async def _roots_api(request):
        r = _roots()
        return _web.json_response({"roots": r, "custom": SOURCE_CUSTOM})

    @_PS.instance.routes.get("/sai-img/list")
    async def _list(request):
        q = request.query
        source = q.get("source") or "output"
        directory = q.get("dir") or ""
        base = _base_dir(source, directory)
        if not base:
            return _web.json_response({"base": "", "count": 0, "items": [],
                                       "error": "目录不存在或没填"})
        items = _scan(
            base,
            recursive=str(q.get("recursive") or "").lower() in ("1", "true", "on"),
            query=q.get("q") or "",
            sort=q.get("sort") or "最新优先",
        )
        return _web.json_response({"base": base, "count": len(items), "items": items})

    @_PS.instance.routes.get("/sai-img/thumb")
    async def _thumb(request):
        p = request.query.get("p") or ""
        try:
            w = int(request.query.get("w") or 160)
        except ValueError:
            w = 160
        if not p or not os.path.isfile(p) or not _is_image(p):
            raise _web.HTTPNotFound()
        try:
            dst = _make_thumb(p, w)
            return _web.FileResponse(dst)
        except Exception:
            raise _web.HTTPNotFound()

    @_PS.instance.routes.post("/sai-img/delete")
    async def _delete(request):
        try:
            data = await request.json()
        except Exception:
            data = {}
        p = str(data.get("path") or "").strip()
        if not p or not os.path.isfile(p) or not _is_image(p):
            return _web.json_response({"ok": False, "error": "文件不存在"}, status=400)
        try:
            how = _to_recycle_bin(p)
            return _web.json_response({"ok": True, "path": p, "how": how})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.get("/sai-img/resolve")
    async def _resolve_api(request):
        q = request.query
        v = q.get("image") or ""
        source = q.get("source") or "output"
        directory = q.get("dir") or ""
        path = _resolve(v, source, directory)
        if not path:
            return _web.json_response({"ok": False, "error": "找不到图片"})
        try:
            from PIL import Image
            with Image.open(path) as im:
                w, h = im.size
        except Exception:
            w = h = 0
        return _web.json_response({
            "ok": True, "path": path, "name": os.path.basename(path),
            "w": w, "h": h, "size": os.path.getsize(path),
        })

    @_PS.instance.routes.post("/sai-img/reveal")
    async def _reveal(request):
        try:
            data = await request.json()
        except Exception:
            data = {}
        p = str(data.get("path") or "").strip()
        if not p or not os.path.exists(p):
            return _web.json_response({"ok": False, "error": "文件不存在"}, status=400)
        try:
            import subprocess
            if os.name == "nt":
                subprocess.Popen(["explorer", "/select,", os.path.normpath(p)])
            else:
                subprocess.Popen(["xdg-open", os.path.dirname(p)])
            return _web.json_response({"ok": True})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.post("/sai-img/paste")
    async def _paste(request):
        try:
            data = await request.json()
        except Exception:
            data = {}
        raw_b64 = str(data.get("data") or "")
        if "," in raw_b64:
            raw_b64 = raw_b64.split(",", 1)[1]
        ext = str(data.get("ext") or "png").lower().lstrip(".")
        if ext in ("jpeg", "jpg"):
            ext = "jpg"
        if ext not in ("png", "jpg", "webp", "bmp"):
            ext = "png"
        try:
            raw = base64.b64decode(raw_b64)
        except Exception:
            return _web.json_response({"ok": False, "error": "图片数据解析失败"}, status=400)
        if not raw:
            return _web.json_response({"ok": False, "error": "空图片"}, status=400)

        target = _base_dir(data.get("source") or "input", data.get("dir") or "")
        if not target or not os.path.isdir(target):
            target = _roots().get("input") or os.path.join(_HERE, "pasted")
        try:
            os.makedirs(target, exist_ok=True)
        except Exception:
            target = _HERE

        name = f"sai_paste_{int(time.time() * 1000)}.{ext}"
        path = os.path.join(target, name)
        try:
            with open(path, "wb") as f:
                f.write(raw)
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)
        return _web.json_response({"ok": True, "path": path, "name": name})

    @_PS.instance.routes.get("/sai-img/raw")
    async def _raw(request):
        p = request.query.get("p") or ""
        if not p or not os.path.isfile(p) or not _is_image(p):
            raise _web.HTTPNotFound()
        return _web.FileResponse(p)

    @_PS.instance.routes.post("/sai-img/mkdir")
    async def _mkdir(request):
        try:
            data = await request.json()
        except Exception:
            data = {}
        p = str(data.get("path") or "").strip()
        if not p:
            return _web.json_response({"ok": False, "error": "路径为空"}, status=400)
        try:
            os.makedirs(p, exist_ok=True)
            return _web.json_response({"ok": True, "path": p})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.get("/sai-img/meta")
    async def _meta(request):
        p = request.query.get("p") or ""
        if not p or not os.path.isfile(p):
            return _web.json_response({"ok": False, "error": "文件不存在"}, status=404)
        try:
            import asyncio
            loop = asyncio.get_event_loop()
            d = await loop.run_in_executor(None, _parse_meta, p)
            st = os.stat(p)
            d["size"] = st.st_size
            d["mtime"] = st.st_mtime
            d["name"] = os.path.basename(p)
            d["path"] = p
            return _web.json_response(d)
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.post("/sai-img/dims")
    async def _dims(request):
        """批量取图片尺寸，最多 400 个，避免逐张请求。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        paths = data.get("paths") or []
        if not isinstance(paths, list):
            paths = []

        def work():
            res = {}
            from PIL import Image
            for p in paths[:400]:
                if not isinstance(p, str) or not os.path.isfile(p):
                    continue
                try:
                    with Image.open(p) as im:
                        res[p] = [im.size[0], im.size[1]]
                except Exception:
                    continue
            return res

        try:
            import asyncio
            loop = asyncio.get_event_loop()
            return _web.json_response({"dims": await loop.run_in_executor(None, work)})
        except Exception as e:
            return _web.json_response({"dims": {}, "error": str(e)}, status=500)

    @_PS.instance.routes.post("/sai-img/stat")
    async def _stat(request):
        """批量取尺寸 + 大小 + 修改时间（会话视图用）。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        paths = data.get("paths") or []
        if not isinstance(paths, list):
            paths = []

        def work():
            res = {}
            from PIL import Image
            for p in paths[:400]:
                if not isinstance(p, str) or not os.path.isfile(p):
                    continue
                try:
                    st = os.stat(p)
                    with Image.open(p) as im:
                        res[p] = {
                            "w": im.size[0], "h": im.size[1],
                            "size": st.st_size, "mtime": st.st_mtime,
                        }
                except Exception:
                    continue
            return res

        try:
            import asyncio
            loop = asyncio.get_event_loop()
            return _web.json_response({"stats": await loop.run_in_executor(None, work)})
        except Exception as e:
            return _web.json_response({"stats": {}, "error": str(e)}, status=500)

    @_PS.instance.routes.get("/sai-img/workflow")
    async def _workflow(request):
        """把图片里内嵌的 workflow JSON 交出来（导出工作流用）。"""
        p = request.query.get("p") or ""
        if not p or not os.path.isfile(p):
            return _web.json_response({"ok": False, "error": "文件不存在"}, status=404)
        try:
            from PIL import Image
            with Image.open(p) as im:
                info = dict(im.info or {})
            wf = info.get("workflow")
            if isinstance(wf, (bytes, bytearray)):
                wf = wf.decode("utf-8", "ignore")
            if not wf:
                return _web.json_response({"ok": False, "error": "这张图里没有工作流（可能被洗过元数据）"})
            if isinstance(wf, str):
                wf = json.loads(wf)
            return _web.json_response({"ok": True, "workflow": wf})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.post("/sai-img/to-input")
    async def _to_input(request):
        """把图复制进 input 目录，供 LoadImage 使用（LoadImage 只认 input 里的文件名）。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        p = str(data.get("path") or "").strip()
        if not p or not os.path.isfile(p):
            return _web.json_response({"ok": False, "error": "文件不存在"}, status=404)
        try:
            import shutil as _sh
            import folder_paths
            inp = folder_paths.get_input_directory()
            name = os.path.basename(p)
            dst = os.path.join(inp, name)
            if os.path.abspath(p) != os.path.abspath(dst):
                if os.path.exists(dst):
                    stem, ext = os.path.splitext(name)
                    dst = os.path.join(inp, "%s_sai%s" % (stem, ext))
                _sh.copy2(p, dst)
            return _web.json_response({"ok": True, "name": os.path.basename(dst)})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.post("/sai-preview/save")
    async def _preview_save(request):
        """把 SAI 预览节点当前显示的原图存到指定目录。
        filename 是 temp 预览图名；save_dir 留空则存 output 根目录。
        带完整 workflow / prompt 元数据（若前端传了）。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        name = str(data.get("filename") or "").strip()
        prefix = str(data.get("prefix") or "SAI_预览").strip() or "SAI_预览"
        save_dir = str(data.get("save_dir") or "")
        if not name:
            return _web.json_response({"ok": False, "error": "没有可保存的图片"}, status=400)
        try:
            import folder_paths
            src = os.path.join(folder_paths.get_temp_directory(), os.path.basename(name))
            if not os.path.isfile(src):
                return _web.json_response({"ok": False, "error": "预览图已失效，请重新运行节点"}, status=404)

            qm = globals().get("_qmod")
            if qm is None:
                return _web.json_response({"ok": False, "error": "节点模块未加载"}, status=500)

            out_dir, _outside = qm._resolve_out_dir(save_dir)
            os.makedirs(out_dir, exist_ok=True)

            from PIL import Image as PILImage
            from PIL import PngImagePlugin
            with PILImage.open(src) as im:
                u8 = im.convert("RGB")
                # 优先用 temp 图自带的元数据 = 生成这张图那一刻的 workflow/prompt；
                # 前端传来的 data 是「点保存那一刻」的画布（改过提示词就不准了），只作兜底。
                src_meta = dict(im.info or {})

                pinfo = PngImagePlugin.PngInfo()
                wf = src_meta.get("workflow") or data.get("workflow")
                pr = src_meta.get("prompt") or data.get("prompt")
                if wf:
                    # SAISeed 存真实种子并固定，拖回 UI 时 seed 才读得到
                    try:
                        wf = qm._fix_workflow_seed(wf)
                    except Exception:
                        pass
                    pinfo.add_text("workflow", json.dumps(wf, ensure_ascii=False) if not isinstance(wf, str) else wf)
                if pr:
                    # 把 SAISeed 的 -1 换成运行时真实随机种子（和运行时保存一致）
                    try:
                        pr = qm._fix_prompt_seed(pr)
                    except Exception:
                        pass
                    pinfo.add_text("prompt", json.dumps(pr, ensure_ascii=False) if not isinstance(pr, str) else pr)

                fname = qm._next_free(out_dir, prefix, "png")
                dst = os.path.join(out_dir, fname)
                u8.save(dst, pnginfo=pinfo, compress_level=4)

            return _web.json_response({"ok": True, "filename": fname, "path": dst})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.post("/sai-grid/save")
    async def _grid_save(request):
        """把拼图节点当前显示的结果存到自定义路径（可其他盘）。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        name = str(data.get("filename") or "").strip()
        prefix = str(data.get("prefix") or "SAI_拼图").strip() or "SAI_拼图"
        save_dir = str(data.get("save_dir") or "")
        if not name:
            return _web.json_response({"ok": False, "error": "没有可保存的拼图"}, status=400)
        try:
            import folder_paths
            src = os.path.join(folder_paths.get_temp_directory(), os.path.basename(name))
            if not os.path.isfile(src):
                return _web.json_response({"ok": False, "error": "拼图预览已失效，请重新运行节点"}, status=404)
            qm = globals().get("_qmod")
            if qm is None:
                return _web.json_response({"ok": False, "error": "节点模块未加载"}, status=500)
            out_dir, _outside = qm._resolve_out_dir(save_dir)
            os.makedirs(out_dir, exist_ok=True)
            from PIL import Image as PILImage
            with PILImage.open(src) as im:
                fname = qm._next_free(out_dir, prefix, "png")
                dst = os.path.join(out_dir, fname)
                im.convert("RGB").save(dst, compress_level=4)
            return _web.json_response({"ok": True, "filename": fname, "path": dst})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.get("/sai-wildcard/list")
    async def _wildcard_list(request):
        """给「SAI 通配符提示词矩阵」节点列出文件夹里的 txt。"""
        folder = (request.query.get("dir") or "").strip()
        rec = (request.query.get("recursive") or "").lower() in ("1", "true", "yes")
        qm = globals().get("_qmod")
        if qm is None:
            return _web.json_response({"ok": False, "error": "节点模块未加载", "files": []})
        if not folder or not os.path.isdir(folder):
            return _web.json_response({"ok": False, "error": "目录不存在", "files": []})
        try:
            files = qm._wildcard_scan(folder, rec)
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e), "files": []})
        return _web.json_response({"ok": True, "dir": folder, "files": files})

    @_PS.instance.routes.get("/sai-gif/list")
    async def _sai_gif_list(request):
        """给「SAI GIF 加载器」列出文件夹里的 gif（带帧数/尺寸）。"""
        folder = (request.query.get("dir") or "").strip()
        rec = (request.query.get("recursive") or "").lower() in ("1", "true", "yes")
        qm = globals().get("_qmod")
        if qm is None:
            return _web.json_response({"ok": False, "error": "节点模块未加载", "files": []})
        if not folder or not os.path.isdir(folder):
            return _web.json_response({"ok": False, "error": "目录不存在", "files": []})
        try:
            files = qm._gif_scan(folder, rec)
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e), "files": []})
        return _web.json_response({"ok": True, "dir": folder, "files": files})

    @_PS.instance.routes.get("/sai-gif/raw")
    async def _sai_gif_raw(request):
        """把本地 gif 原样吐给页面，用于列表里的动图缩略图。"""
        p = (request.query.get("path") or "").strip()
        if not p or not p.lower().endswith(".gif") or not os.path.isfile(p):
            return _web.json_response({"ok": False, "error": "文件不存在"}, status=404)
        try:
            return _web.FileResponse(p, headers={"Cache-Control": "no-cache"})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.get("/sai-video/list")
    async def _sai_video_list(request):
        """给「SAI 视频加载器」的弹窗列 input 目录里的视频（带总帧数/时长/分辨率）。"""
        qm = globals().get("_qmod")
        if qm is None:
            return _web.json_response({"ok": False, "error": "节点模块未加载", "files": []})
        # dir 给了就扫那个目录（支持其他盘），不给就扫默认 input 目录
        d = (request.query.get("dir") or "").strip()
        if not d:
            try:
                import folder_paths
                d = folder_paths.get_input_directory()
            except Exception as e:
                return _web.json_response({"ok": False, "error": str(e), "files": []})
        if not os.path.isdir(d):
            return _web.json_response({"ok": False, "error": "目录不存在：" + d, "files": []})
        _exts = (".mp4", ".webm", ".mov", ".mkv", ".avi", ".m4v")
        # 元数据按 路径+mtime 缓存，避免每次弹窗都重新解码一遍
        cache = globals().setdefault("_sai_vid_cache", {})
        files = []
        dirs = []
        try:
            for n in sorted(os.listdir(d)):
                p = os.path.join(d, n)
                if os.path.isdir(p):
                    dirs.append(n)
                    continue
                if not n.lower().endswith(_exts):
                    continue
                try:
                    st = os.stat(p)
                    key = "%s|%d|%d" % (p, int(st.st_mtime), st.st_size)
                    if key in cache:
                        item = cache[key]
                    else:
                        m = qm._video_meta(p)
                        item = {
                            "name": n,
                            "path": p,
                            "frames": m.get("frames", 0),
                            "fps": round(float(m.get("fps") or 0), 3),
                            "w": m.get("width", 0),
                            "h": m.get("height", 0),
                            "duration": round(float(m.get("duration") or 0), 2),
                            "size": st.st_size,
                        }
                        cache[key] = item
                    files.append(item)
                except Exception:
                    continue
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e), "files": []})
        files.sort(key=lambda x: x["name"].lower())
        dirs.sort(key=lambda x: x.lower())
        return _web.json_response({"ok": True, "files": files, "dirs": dirs, "dir": d})

    @_PS.instance.routes.get("/sai-video/file")
    async def _sai_video_file(request):
        """把 input 目录里的视频原样吐给页面（支持 Range，前端 <video> 能拖进度）。"""
        p = (request.query.get("path") or "").strip()
        if not p or not os.path.isfile(p):
            return _web.json_response({"ok": False, "error": "文件不存在"}, status=404)
        # 允许任意盘的视频（只校验扩展名，避免被当成任意文件读取器）
        if not p.lower().endswith((".mp4", ".webm", ".mov", ".mkv", ".avi", ".m4v")):
            return _web.json_response({"ok": False, "error": "不是视频文件"}, status=403)
        try:
            return _web.FileResponse(p)
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    @_PS.instance.routes.get("/sai-wildcard/loras")
    async def _wildcard_loras(request):
        """给节点列 LoRA：直接读 ComfyUI 的 loras 目录，和加载器下拉里的列表一致。"""
        try:
            import folder_paths
            names = list(folder_paths.get_filename_list("loras"))
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e), "files": []})
        files = []
        for n in names:
            stem = os.path.splitext(n)[0]
            # 统一成 Windows 反斜杠，和常见的 <lora:子目录\名字> 写法一致
            rel = stem.replace("/", "\\")
            files.append({"name": os.path.basename(stem), "rel": rel})
        files.sort(key=lambda x: x["rel"].lower())
        return _web.json_response({"ok": True, "files": files})

    @_PS.instance.routes.post("/sai-wildcard/delete")
    async def _wildcard_delete(request):
        """删除「SAI 删除提示词行」节点定位到的那一行：原文件不留空行，删掉的内容另存。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        qm = globals().get("_qmod")
        if qm is None:
            return _web.json_response({"ok": False, "error": "节点模块未加载"})
        ctx = (qm._DELETE_CTX or {}).get(str(data.get("node") or ""))
        if not ctx:
            return _web.json_response({"ok": False, "error": "请先运行一次工作流，再点删除"})
        if ctx.get("used"):
            return _web.json_response({"ok": False, "error": "这条已经删过了，请重新运行工作流再删"})
        path = ctx.get("path") or ""
        if not path or not os.path.isfile(path):
            return _web.json_response({"ok": False, "error": "文件不存在：%s" % path})
        try:
            deleted, remain, row = qm._wildcard_delete_row(path, ctx["seed"], ctx["order"])
        except Exception as e:  # noqa: BLE001
            return _web.json_response({"ok": False, "error": str(e)})
        if row < 1:
            return _web.json_response({"ok": False, "error": "没找到要删的行"})

        rec = ""
        try:
            out_dir, _outside = qm._resolve_out_dir(ctx.get("save_dir") or "")
            os.makedirs(out_dir, exist_ok=True)
            base = qm._prompt_base(ctx.get("name") or "已删除")
            limit = int(ctx.get("limit") or 0)
            if limit > 0:
                shards = qm._prompt_shards(out_dir, base, "txt")
                rec = shards[-1]
                if qm._count_file_lines(rec) >= limit:
                    rec = os.path.join(out_dir, "%s_%d.txt" % (base, len(shards) + 1))
            else:
                rec = os.path.join(out_dir, base + ".txt")
            existing = set()
            if os.path.exists(rec):
                with open(rec, "r", encoding="utf-8", errors="ignore") as f:
                    existing = {ln.strip() for ln in f if ln.strip()}
            if deleted.strip() and deleted.strip() not in existing:
                with open(rec, "a", encoding="utf-8") as f:
                    f.write(deleted.strip() + "\n")
        except Exception as e:  # noqa: BLE001
            print("[SAI] 删除记录保存失败:", e)

        # 标记已用：同一次运行只能删一次，防止连续点击不断删行
        ctx["used"] = True
        return _web.json_response({
            "ok": True, "deleted": deleted, "row": row, "remain": remain,
            "file": path, "record": rec,
        })

    @_PS.instance.routes.get("/sai-wall/files")
    async def _wall_files(request):
        """只读返回某个图片墙节点当前的清单，不执行任何工作流。"""
        nid = str(request.query.get("node") or "")
        qm = globals().get("_qmod")
        lst = list(qm._WALL_FILES.get(nid, [])) if qm is not None else []
        return _web.json_response({"ok": True, "items": lst})

    @_PS.instance.routes.post("/sai-wall/remove")
    async def _wall_remove(request):
        """从图片墙清单里按文件名移除一张，拼图就不会再拼它。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        nid = str(data.get("node") or "")
        fn = str(data.get("filename") or "")
        sub = str(data.get("subfolder") or "")
        qm = globals().get("_qmod")
        if qm is None:
            return _web.json_response({"ok": False, "error": "节点模块未加载"}, status=500)
        lst = list(qm._WALL_FILES.get(nid, []))
        left = [x for x in lst
                if not (x.get("filename") == fn and (x.get("subfolder") or "") == sub)]
        qm._WALL_FILES[nid] = left
        return _web.json_response({"ok": True, "left": len(left)})

    @_PS.instance.routes.post("/sai-wall/clear")
    async def _wall_clear(request):
        """从图片墙前面清掉 N 张（前后端一起清，拼图的清单也跟着少）。"""
        try:
            data = await request.json()
        except Exception:
            data = {}
        nid = str(data.get("node") or "")
        try:
            n = int(data.get("count") or 0)
        except Exception:
            n = 0
        qm = globals().get("_qmod")
        if qm is None:
            return _web.json_response({"ok": False, "error": "节点模块未加载"}, status=500)
        lst = list(qm._WALL_FILES.get(nid, []))
        if n > 0:
            lst = lst[n:]
        qm._WALL_FILES[nid] = lst
        return _web.json_response({"ok": True, "left": len(lst)})

    @_PS.instance.routes.post("/sai-img/clear-cache")
    async def _clear_cache(request):
        """清空缩略图缓存目录。"""
        n = 0
        freed = 0
        failed = 0
        try:
            if os.path.isdir(_THUMB_CACHE):
                for fn in os.listdir(_THUMB_CACHE):
                    fp = os.path.join(_THUMB_CACHE, fn)
                    try:
                        if os.path.isfile(fp):
                            freed += os.path.getsize(fp)
                            os.remove(fp)
                            n += 1
                    except Exception:
                        failed += 1
            return _web.json_response({"ok": True, "files": n, "freed": freed, "failed": failed})
        except Exception as e:
            return _web.json_response({"ok": False, "error": str(e)}, status=500)

    # sai资产文本 · 素材库路由
    try:
        _gmod.register_routes(_PS.instance)
    except Exception as _e:
        print("[SAI] 素材库路由注册跳过:", _e)

except Exception as _e:  # 不在 ComfyUI 环境时跳过路由
    print("[SAI] 路由注册跳过:", _e)
