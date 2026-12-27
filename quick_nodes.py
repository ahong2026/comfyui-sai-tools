"""SAI 快捷参数节点

五个轻量节点，配合 SAI 图库的「应用到节点」使用：
图库里选中一张图，一键把提示词 / 尺寸 / 采样器 / 调度器 / 种子写回画布。

- SAI 提示词     大文本框，可一键贴入 / 复制剪贴板，接了 CLIP 顺便输出条件
- SAI 尺寸       width / height / batch，直接输出 Latent
- SAI 采样器     sampler_name 下拉，输出 STRING
- SAI 调度器     scheduler 下拉，输出 STRING
- SAI 随机种子   seed，前端自带「每次随机」控件
"""

try:
    import torch
except Exception:  # 不在 ComfyUI 环境时（比如单独跑脚本）不报错
    torch = None

import json
import os
import random
import secrets


def _samplers():
    try:
        import comfy.samplers
        return list(comfy.samplers.KSampler.SAMPLERS)
    except Exception:
        return ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_sde",
                "dpmpp_3m_sde", "ddim", "uni_pc", "lms", "heun"]


def _schedulers():
    try:
        import comfy.samplers
        return list(comfy.samplers.KSampler.SCHEDULERS)
    except Exception:
        return ["normal", "karras", "exponential", "sgm_uniform", "simple",
                "ddim_uniform", "beta", "linear_quadratic", "kl_optimal"]


class _DynamicTypes:
    """RETURN_TYPES 延迟求值。

    RES4LYF / PPMSchedulers 这类插件会在之后往 KSampler.SAMPLERS 里追加采样器，
    如果在 import 时就把列表写死，后端校验时会因为「少几项」判定类型不匹配。
    用描述符让 ComfyUI 每次读 RETURN_TYPES 时现取一次，永远和 KSampler 同步。
    """

    def __init__(self, getter):
        self._getter = getter

    def __get__(self, obj, objtype=None):
        try:
            return self._getter()
        except Exception:
            return ("STRING",)


_SEED_CACHE = {}   # SAISeed 节点 id -> 这次实际用的种子


def _fix_prompt_seed(prompt):
    """把 prompt 里 seed 为 -1、来源是 SAISeed 的，换成这次实际用的种子。
    这样存出来的 PNG 元数据里就是真实种子，图库不用再显示 -1。"""
    if not isinstance(prompt, dict):
        return prompt
    import copy
    try:
        p2 = copy.deepcopy(prompt)
    except Exception:
        return prompt
    for n in p2.values():
        if not isinstance(n, dict):
            continue
        if n.get("class_type") not in ("KSampler", "KSamplerAdvanced"):
            continue
        ins = n.get("inputs")
        if not isinstance(ins, dict):
            continue
        sv = ins.get("seed")
        if isinstance(sv, list) and len(sv) >= 2:
            src_id = str(sv[0])
            src = p2.get(src_id) or {}
            if src.get("class_type") == "SAISeed":
                actual = _SEED_CACHE.get(src_id)
                if actual is not None:
                    ins["seed"] = actual
    return p2


def _fix_workflow_seed(wf):
    """把 workflow 里 SAISeed 节点的 seed 换成这次真正用的种子，并把「生成后控制」
    设为 fixed。这样把保存的 PNG 拖回 UI 时，SAI 随机种子节点会直接显示这个种子
    并固定住（原生 KSampler 的 PNG 也是存真实种子）。
    """
    if not wf:
        return wf
    import copy
    try:
        w = json.loads(wf) if isinstance(wf, str) else copy.deepcopy(wf)
    except Exception:
        return wf
    if not isinstance(w, dict):
        return wf
    for n in (w.get("nodes") or []):
        if not isinstance(n, dict) or n.get("type") != "SAISeed":
            continue
        actual = _SEED_CACHE.get(str(n.get("id")))
        if actual is None:
            continue
        wv = n.get("widgets_values")
        if isinstance(wv, list) and wv:
            wv[0] = int(actual)
            # widgets_values 结构：[seed, control_after_generate]
            if len(wv) >= 2:
                wv[1] = "fixed"
            else:
                wv.append("fixed")
    return w


class SAIPromptText:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"default": "", "multiline": True, "dynamicPrompts": False}),
            },
            "optional": {
                "clip": ("CLIP",),
                # 可接上游字符串（拼接节点 / 文本节点），接了就以它为准，忽略上面的文本框
                "text_in": ("STRING", {"default": "", "multiline": True, "forceInput": True}),
            },
        }

    RETURN_TYPES = ("STRING", "CONDITIONING")
    RETURN_NAMES = ("提示词", "条件")
    FUNCTION = "run"
    CATEGORY = "SAI"
    DESCRIPTION = "大文本框，也可以把上游字符串接进 text_in；接了 CLIP 就顺便输出条件"

    def run(self, text, clip=None, text_in=""):
        t_in = str(text_in or "").strip()
        text = t_in if t_in else str(text or "").strip()
        if clip is None:
            return (text, [])
        try:
            tokens = clip.tokenize(text)
            cond = clip.encode_from_tokens_scheduled(tokens)
            return (text, cond)
        except Exception:
            return (text, [])


class SAINegativePrompt:
    """负面提示词：逻辑和 SAI 提示词一样，只是标题分开，避免正负搞混。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"default": "", "multiline": True, "dynamicPrompts": False}),
            },
            "optional": {
                "clip": ("CLIP",),
                "text_in": ("STRING", {"default": "", "multiline": True, "forceInput": True}),
            },
        }

    RETURN_TYPES = ("STRING", "CONDITIONING")
    RETURN_NAMES = ("负面提示词", "条件")
    FUNCTION = "run"
    CATEGORY = "SAI"
    DESCRIPTION = "负面提示词专用，用法和「SAI 提示词」一样，别接错到正面"

    def run(self, text, clip=None, text_in=""):
        t_in = str(text_in or "").strip()
        text = t_in if t_in else str(text or "").strip()
        if clip is None:
            return (text, [])
        try:
            tokens = clip.tokenize(text)
            cond = clip.encode_from_tokens_scheduled(tokens)
            return (text, cond)
        except Exception:
            return (text, [])


class SAISize:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "width": ("INT", {"default": 1088, "min": 16, "max": 16384, "step": 1}),
                "height": ("INT", {"default": 1936, "min": 16, "max": 16384, "step": 1}),
                "batch_size": ("INT", {"default": 1, "min": 1, "max": 64}),
            }
        }

    RETURN_TYPES = ("LATENT", "INT", "INT")
    RETURN_NAMES = ("Latent", "宽度", "高度")
    FUNCTION = "run"
    CATEGORY = "SAI"
    DESCRIPTION = "宽度 / 高度 / 批量，直接输出空 Latent"

    def run(self, width, height, batch_size):
        # 输入框允许任意整数；latent 本身只能是 8 的倍数，这里向下取整到 8 的倍数
        w = max(16, int(width) // 8 * 8)
        h = max(16, int(height) // 8 * 8)
        b = max(1, int(batch_size))
        # 直接调用 ComfyUI 原生的「空Latent图像」实现，
        # 保证和它一模一样（尺寸、通道、dtype 全部一致），避免任何偏差
        try:
            import nodes as _comfy_nodes
            (lat,) = _comfy_nodes.EmptyLatentImage().generate(w, h, b)
            return (lat, w, h)
        except Exception:
            if torch is None:
                return ({"samples": None}, w, h)
            return ({"samples": torch.zeros([b, 4, h // 8, w // 8])}, w, h)


class SAISampler:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "sampler_name": (_samplers(), {"default": "euler"}),
            }
        }

    # 关键：把选项列表本身当返回类型（和 comfy-image-saver 的「采样器选择」同款写法），
    # 且必须延迟到运行时求值，否则会缺掉其他插件追加的采样器
    RETURN_TYPES = _DynamicTypes(lambda: (_samplers(), "STRING"))
    RETURN_NAMES = ("采样器", "文本")
    FUNCTION = "run"
    CATEGORY = "SAI"
    DESCRIPTION = "选采样器；「采样器」输出直接接 KSampler，「文本」输出给字符串类输入"

    def run(self, sampler_name):
        v = str(sampler_name)
        return (v, v)


class SAIScheduler:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "scheduler": (_schedulers(), {"default": "simple"}),
            }
        }

    RETURN_TYPES = _DynamicTypes(lambda: (_schedulers(), "STRING"))
    RETURN_NAMES = ("调度器", "文本")
    FUNCTION = "run"
    CATEGORY = "SAI"
    DESCRIPTION = "选调度器；「调度器」输出直接接 KSampler，「文本」输出给字符串类输入"

    def run(self, scheduler):
        v = str(scheduler)
        return (v, v)


class SAISeed:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # control_after_generate：让 ComfyUI 加「固定/递增/随机」下拉，
                # 前端提交前会把 -1 换成真正的随机数，PNG 里才记得住实际种子
                "seed": ("INT", {"default": -1, "min": -1, "max": 0xFFFFFFFFFFFFFFFF,
                                 "control_after_generate": True}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("INT",)
    RETURN_NAMES = ("随机种",)
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True   # 这样每次执行都会回报实际用的种子，前端才能「固定到上次」
    DESCRIPTION = "随机种子：每次随机（显示 -1）/ 新固定随机 / 用上次执行的种子（同 rgthree）"

    @classmethod
    def IS_CHANGED(cls, seed, **kwargs):
        # 永远重新执行。否则两个 seed 都是 -1 的节点输入完全相同，
        # ComfyUI 会命中同一份缓存，第二个直接复用第一个的种子。
        return float("NaN")

    def run(self, seed, unique_id=None):
        v = int(seed)
        # seed 为负 = 随机。用 secrets 而不是 random：
        # ComfyUI 每次执行前会 set_random_seed()，random 的全局状态被固定，
        # 同一批次里多个种子节点会掷出同一个数。
        if v < 0:
            # 必须限制在 JS 安全整数范围（2^53）以内。
            # 超过这个数，前端 JSON.parse 会丢精度，
            # 图库显示的种子和节点上显示的就不是同一个数了。
            v = secrets.randbelow(1 << 53)
        # 记下来，保存节点会把元数据里的 -1 替换成这个真实值
        if unique_id is not None:
            _SEED_CACHE[str(unique_id)] = v
        return {"ui": {"seed": [v]}, "result": (v,)}


_WALL_FILES = {}   # 节点 id -> 这面墙当前包含的图片文件清单


class SAIImageWall:
    """图片墙：接了 IMAGE 就在节点里铺缩略图网格，点击看原图。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "save": ("BOOLEAN", {"default": False,
                                     "label_on": "保存到 output",
                                     "label_off": "只存临时图"}),
                "thumb_size": ("INT", {"default": 160, "min": 64, "max": 400, "step": 8}),
                "columns": ("INT", {"default": 0, "min": 0, "max": 12, "step": 1}),
                "align": (["左对齐", "居中"], {"default": "左对齐"}),
                "keep": ("BOOLEAN", {"default": False,
                                     "label_on": "保留历史",
                                     "label_off": "只显示本次"}),
                "clear_count": ("INT", {"default": 10, "min": 0, "max": 999, "step": 1}),
            },
            "optional": {
                # 不接也能跑：只输出墙上已有图的清单，方便下游拼图
                "images": ("IMAGE",),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("图像", "文件清单")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = "把 IMAGE 铺成缩略图墙；不接线也能跑，只输出已有图的清单"

    @classmethod
    def IS_CHANGED(cls, unique_id=None, **kwargs):
        """墙清单变了就让本节点失效，连带下游拼图一起重跑。
        前端删图会更新 _WALL_FILES，这里返回清单摘要；ComfyUI 用它做缓存签名。
        这样不用在前端覆盖 graphToPrompt / queuePrompt。"""
        key = str(unique_id or "")
        items = _WALL_FILES.get(key) or []
        # 只用文件名和数量做签名，稳定且轻量
        return "|".join(
            "%s/%s/%s" % (x.get("type", ""), x.get("subfolder", ""), x.get("filename", ""))
            for x in items
        )

    def run(self, save=False, thumb_size=160, columns=0, align="左对齐",
            keep=False, clear_count=10, images=None, prompt=None, extra_pnginfo=None,
            unique_id=None):
        results = []
        if images is not None:
            try:
                import folder_paths
                from nodes import SaveImage
                saver = SaveImage()
                if not save:
                    # 完全复用官方的临时保存逻辑（PreviewImage 就是这么干的）
                    saver.output_dir = folder_paths.get_temp_directory()
                    saver.type = "temp"
                    saver.prefix_append = "_temp_saiwall"
                    saver.compress_level = 1
                out = saver.save_images(images, "SAI_图片墙", prompt, extra_pnginfo)
                results = out.get("ui", {}).get("images", [])
            except Exception as e:
                print("[SAI] 图片墙保存失败:", e)

        # 维护这面墙的文件清单（keep 时把历史的一起带上，供拼图使用）
        key = str(unique_id or "")
        old = list(_WALL_FILES.get(key, []))
        if images is None:
            merged = old                       # 没接输入：原样保留墙上的图
        elif keep:
            merged = list(results)
            for x in old:
                if not any(x.get("filename") == y.get("filename") and
                           (x.get("subfolder") or "") == (y.get("subfolder") or "")
                           for y in merged):
                    merged.append(x)
        else:
            merged = list(results)
        _WALL_FILES[key] = merged

        out_img = images
        if out_img is None:
            try:
                out_img = torch.zeros([1, 8, 8, 3])
            except Exception:
                out_img = None

        return {
            # 故意不用 "images" 这个 key：ComfyUI 新版前端看到它就会自己再铺一层原图预览，
            # 和我们的网格打架。换成自定义 key，只有 wall.js 认。
            "ui": {"sai_images": results,
                   "wall": [{"thumb_size": int(thumb_size), "saved": bool(save),
                             "columns": int(columns), "align": str(align),
                             "keep": bool(keep)}]},
            "result": (out_img, json.dumps(merged, ensure_ascii=False)),
        }


def _fit_grid(n):
    """给 n 张图找不留空白的网格：取因数对里最接近方形的一对（平局偏横排）。
    例：4→2×2、6→3×2、9→3×3、5→5×1、7→7×1。"""
    n = max(1, int(n))
    best = None
    a = 1
    while a * a <= n:
        if n % a == 0:
            b = n // a
            for cc, rr in ((b, a), (a, b)):
                score = abs(cc - rr)
                if best is None or score < best[0]:
                    best = (score, cc, rr)
        a += 1
    return (best[1], best[2]) if best else (n, 1)


class SAIImageGrid:
    """把一批图拼成一张大图（原图等比缩放，不裁切、不画文件名）。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "width": ("INT", {"default": 2048, "min": 256, "max": 8192, "step": 1}),
                # 0 = 按图片比例自动算高度，拼出来没有黑边
                "height": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 1}),
                "cols": ("INT", {"default": 4, "min": 1, "max": 12, "step": 1}),
                "rows": ("INT", {"default": 2, "min": 1, "max": 12, "step": 1}),
                "prefix": ("STRING", {"default": "SAI_拼图"}),
                "background": (["黑", "白", "透明"], {"default": "黑"}),
                # 放在最后：旧工作流加载时参数不会顶错位
                "page": ("INT", {"default": 1, "min": 1, "max": 999, "step": 1}),
                # 完整显示会按比例缩放、格子内留边；裁切填满则铺满格子，没有间隙
                "fit": (["完整显示（留边）", "裁切填满（无边框）"], {"default": "裁切填满（无边框）"}),
                # 默认不保存；要存文件就用节点上的绿色按钮，或打开这个开关运行时自动存
                "save": ("BOOLEAN", {"default": False,
                                     "label_on": "保存到文件",
                                     "label_off": "只预览"}),
                # 自定义路径：支持绝对路径（如 D:\拼图）；留空存 output 根目录
                "save_dir": ("STRING", {"default": ""}),
            },
            "optional": {
                "images": ("IMAGE",),
                # 接图片墙的「文件清单」，能把墙上累积的全部原图拼进来
                "files": ("STRING", {"default": "", "multiline": True, "forceInput": True}),
            },
            "hidden": {
                "prompt": "PROMPT",
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("拼图",)
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = "把多张原图按行列拼成一张大图；接「文件清单」可合并图片墙上累积的全部原图"

    def run(self, width, height, cols, rows, prefix="SAI_拼图", background="黑", page=1,
            fit="裁切填满（无边框）", save=False, save_dir="",
            images=None, files="", prompt=None, unique_id=None):
        import numpy as np
        from PIL import Image as PILImage

        W = max(64, int(width))
        c = max(1, int(cols))
        r = max(1, int(rows))

        # 图源：优先按「文件清单」读原图（可含图片墙累积的历史图），否则用 IMAGE 输入
        # 关键：若 files 连着图片墙，直接读后端 _WALL_FILES 的实时清单。
        # 这样删图后即使墙节点被 ComfyUI 缓存跳过、不重跑，拼图也能拿到最新清单，
        # 不需要在前端覆盖 app.graphToPrompt。
        raw = str(files or "").strip()
        wall_id = None
        if isinstance(prompt, dict):
            me = str(unique_id or "")
            node_def = prompt.get(me) or {}
            in_files = ((node_def.get("inputs") or {}).get("files") or [])
            if in_files and isinstance(in_files, list):
                # ComfyUI prompt 里 inputs.files = [上游节点id, 输出槽]
                cand = str(in_files[0])
                upstream = prompt.get(cand) or {}
                # 只认图片墙，避免误读别的 STRING 源
                if upstream.get("class_type") == "SAIImageWall":
                    wall_id = cand
        if wall_id and wall_id in _WALL_FILES:
            live = _WALL_FILES.get(wall_id) or []
            raw = json.dumps(live, ensure_ascii=False)

        src_paths = []
        if raw:
            try:
                import folder_paths
                for it in json.loads(raw):
                    if not isinstance(it, dict) or not it.get("filename"):
                        continue
                    base = folder_paths.get_directory_by_type(it.get("type") or "output")
                    if not base:
                        continue
                    fp = os.path.join(base, it.get("subfolder") or "", it["filename"])
                    if os.path.isfile(fp):
                        src_paths.append(fp)
            except Exception as e:
                print("[SAI] 读取文件清单失败:", e)

        use_paths = bool(src_paths)
        if use_paths:
            count = len(src_paths)
        elif images is not None:
            count = int(images.shape[0])
        else:
            count = 0

        # 先切片：确定这一页实际有几张
        per = c * r
        pg = max(1, int(page))
        start_idx = (pg - 1) * per
        n = min(max(0, count - start_idx), per)

        # 布局：满页用用户设定的 cols×rows；最后一页不足时按实际张数重排，
        # 让格子数 = 图片数，整张拼图不留空白（4 张→2×2、6 张→3×2、5 张→5×1）
        if 0 < n < per:
            c, r = _fit_grid(n)
        rows_used = max(1, (n + c - 1) // c) if n else 1
        cellW = max(1, W // c)

        # 高度：0 = 按第一张图的比例自动算，格子刚好贴合，没有黑边
        if int(height) <= 0:
            ratio = 1.5
            try:
                if use_paths:
                    with PILImage.open(src_paths[0]) as _p:
                        ratio = _p.height / max(1, _p.width)
                elif images is not None:
                    ratio = float(images.shape[1]) / max(1.0, float(images.shape[2]))
            except Exception:
                pass
            cellH = max(1, int(round(cellW * ratio)))
            H = cellH * rows_used
        else:
            H = max(64, int(height))
            cellH = max(1, H // rows_used)

        if background == "白":
            mode, bg = "RGB", (255, 255, 255)
        elif background == "透明":
            mode, bg = "RGBA", (0, 0, 0, 0)
        else:
            mode, bg = "RGB", (0, 0, 0)

        canvas = PILImage.new(mode, (W, H), bg)

        for k in range(n):
            i = start_idx + k
            if use_paths:
                with PILImage.open(src_paths[i]) as _src:
                    im = _src.convert("RGBA" if mode == "RGBA" else "RGB")
            else:
                arr = images[i].cpu().numpy()
                arr = np.clip(255.0 * arr, 0, 255).round().astype(np.uint8)
                im = PILImage.fromarray(arr)
                if mode == "RGB" and im.mode == "RGBA":
                    im = im.convert("RGB")

            cover = "裁切" in str(fit)
            if cover:
                # 铺满格子：短边填满，长边裁掉超出的部分，图与图之间没有缝
                s = max(cellW / im.width, cellH / im.height)
            else:
                # 完整显示：整张缩到格子里，周围留边
                s = min(cellW / im.width, cellH / im.height)
            dw = max(1, int(round(im.width * s)))
            dh = max(1, int(round(im.height * s)))
            if (dw, dh) != (im.width, im.height):
                im = im.resize((dw, dh), PILImage.LANCZOS)

            if cover:
                # 居中裁出格子大小，超出部分丢掉（否则会盖到相邻格子）
                left = max(0, (dw - cellW) // 2)
                top = max(0, (dh - cellH) // 2)
                im = im.crop((left, top, left + cellW, top + cellH))
                cx = (k % c) * cellW
                cy = (k // c) * cellH
            else:
                cx = (k % c) * cellW + (cellW - dw) // 2
                cy = (k // c) * cellH + (cellH - dh) // 2
            if mode == "RGBA":
                canvas.paste(im, (cx, cy), im if im.mode == "RGBA" else None)
            else:
                canvas.paste(im, (cx, cy))

        # 默认只预览：存 temp 供节点显示；save 开关开时才存到自定义路径
        results = []
        try:
            import folder_paths
            safe = str(prefix or "SAI_拼图").strip() or "SAI_拼图"
            if save:
                out_dir, _outside = _resolve_out_dir(save_dir)
                os.makedirs(out_dir, exist_ok=True)
                fname = _next_free(out_dir, safe, "png")
                canvas.save(os.path.join(out_dir, fname), compress_level=4)
                if not _outside:
                    sub = os.path.relpath(out_dir, folder_paths.get_output_directory()).replace("\\", "/")
                    results.append({"filename": fname, "subfolder": "" if sub == "." else sub, "type": "output"})
                else:
                    # 存到外部盘时，另存一份 temp 供节点显示（/view 读不到 output 之外的文件）
                    tmp_dir = folder_paths.get_temp_directory()
                    pf = _next_free(tmp_dir, "SAI_grid_pv", "png")
                    canvas.save(os.path.join(tmp_dir, pf), compress_level=1)
                    results.append({"filename": pf, "subfolder": "", "type": "temp"})
            else:
                # 只预览：存 temp，节点靠它显示
                tmp_dir = folder_paths.get_temp_directory()
                pf = _next_free(tmp_dir, "SAI_grid_pv", "png")
                canvas.save(os.path.join(tmp_dir, pf), compress_level=1)
                results.append({"filename": pf, "subfolder": "", "type": "temp"})
        except Exception as e:
            print("[SAI] 拼图保存失败:", e)

        out = np.array(canvas.convert("RGB")).astype(np.float32) / 255.0
        tensor = torch.from_numpy(out)[None,]
        return {"ui": {"images": results}, "result": (tensor,)}


def _to_u8(arr):
    """float[0,1] → uint8。必须 round，直接 astype 是截断，会把 123 变成 122，
    破坏最低位（工作流的密文就藏在最低位里）。"""
    import numpy as np
    return np.clip(arr * 255.0, 0, 255).round().astype(np.uint8)


def _resolve_out_dir(save_dir):
    """返回 (输出目录绝对路径, 是否在 output 之外)。"""
    d = str(save_dir or "").strip()
    # 绝对路径（含其他盘符）直接用，不需要 ComfyUI 的 output 目录
    if d and (os.path.isabs(d) or (len(d) > 1 and d[1] == ":")):
        return d, True
    import folder_paths
    parts = []
    for x in d.replace("\\", "/").split("/"):
        x = x.strip()
        if x and x not in (".", ".."):
            parts.append(x)
    base = folder_paths.get_output_directory()
    return (os.path.join(base, *parts) if parts else base), False


def _next_free(out_dir, prefix, ext):
    n = 1
    while True:
        fname = "%s_%05d.%s" % (prefix, n, ext)
        if not os.path.exists(os.path.join(out_dir, fname)):
            return fname
        n += 1


class SAIPreview:
    """单图预览：点开放大缩小拖拽；保存时写入完整 workflow。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "save": ("BOOLEAN", {"default": False,
                                     "label_on": "保存到文件",
                                     "label_off": "只预览"}),
                "prefix": ("STRING", {"default": "SAI_预览"}),
                "save_dir": ("STRING", {"default": "SAI_预览"}),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("图像",)
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = "单张预览，点击可放大/缩小/拖动；保存时自动写入 workflow，拖回 ComfyUI 能加载"

    def run(self, images, save=False, prefix="SAI_预览", save_dir="SAI_预览",
            prompt=None, extra_pnginfo=None):
        import numpy as np
        from PIL import Image as PILImage
        from PIL import PngImagePlugin

        results = []
        try:
            import folder_paths
            tmp_dir = folder_paths.get_temp_directory()

            out_dir = None
            pre = ""
            if save:
                out_dir, _outside = _resolve_out_dir(save_dir)
                os.makedirs(out_dir, exist_ok=True)
                pre = str(prefix or "SAI_预览").strip() or "SAI_预览"

            for i in range(int(images.shape[0])):
                u8 = _to_u8(images[i].cpu().numpy())

                # 1) 正式保存到用户指定目录（可其他盘），带完整元数据
                if save and out_dir:
                    fname = _next_free(out_dir, pre, "png")
                    pinfo = PngImagePlugin.PngInfo()
                    if isinstance(extra_pnginfo, dict) and extra_pnginfo.get("workflow"):
                        wf_fixed = _fix_workflow_seed(extra_pnginfo["workflow"])
                        pinfo.add_text("workflow", json.dumps(wf_fixed, ensure_ascii=False))
                    if prompt:
                        pinfo.add_text("prompt", json.dumps(_fix_prompt_seed(prompt), ensure_ascii=False))
                    PILImage.fromarray(u8).save(os.path.join(out_dir, fname),
                                                pnginfo=pinfo, compress_level=4)

                # 2) 预览副本：永远存 temp，节点内靠它显示（output 之外 /view 读不到）
                #    同时写入「生成时」的 workflow/prompt：绿色按钮保存时会优先读这张图的元数据，
                #    这样即使之后改过画布提示词，保存出来的仍是出这张图时的参数。
                pf = _next_free(tmp_dir, "SAI_pv", "png")
                pinfo2 = PngImagePlugin.PngInfo()
                if isinstance(extra_pnginfo, dict) and extra_pnginfo.get("workflow"):
                    pinfo2.add_text(
                        "workflow",
                        json.dumps(_fix_workflow_seed(extra_pnginfo["workflow"]), ensure_ascii=False))
                if prompt:
                    pinfo2.add_text("prompt", json.dumps(_fix_prompt_seed(prompt), ensure_ascii=False))
                PILImage.fromarray(u8).save(os.path.join(tmp_dir, pf),
                                            pnginfo=pinfo2, compress_level=1)
                results.append({"filename": pf, "subfolder": "", "type": "temp"})
        except Exception as e:
            print("[SAI] 预览保存失败:", e)

        return {"ui": {"sai_preview": results}, "result": (images,)}


class _SAIGroupBase:
    """组开关：纯控制面板，不参与执行。界面和逻辑都在 web/group.js 里。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}}

    RETURN_TYPES = ()
    FUNCTION = "noop"
    CATEGORY = "SAI"
    OUTPUT_NODE = False

    def noop(self):
        return ()


class SAIGroupMute(_SAIGroupBase):
    """把勾选的组静音（等同 Ctrl+M）：节点不执行，下游缺输入。"""


class SAIGroupBypass(_SAIGroupBase):
    """把勾选的组旁路（等同 Ctrl+B）：节点不执行，输入尽量直通到输出。"""


def _strip_prompt_spaces(s):
    """提示词去空格：换行/制表符压成空格保证单行，只删标点后紧跟的空格，
    词与词之间的空格保留。
    例：'你   好，    我    很   好，' -> '你   好，我    很   好，'"""
    import re
    s = str(s or "")
    s = re.sub(r"[\r\n\t]+", " ", s)
    s = re.sub(r"([，,。.！!？?；;：:、])\s+", r"\1", s)
    return s.strip()


def _prompt_file_name(base, ext, out_dir, unique=False):
    """把「命名」变成文件名。
    - 命名里自带 .txt/.json/.md 的，先去掉，再按当前格式加后缀
    - unique=True（独立文本）：每次新建文件。纯数字 1→2→3；其它 你→你1、a→a1
    """
    base = str(base or "").strip() or "1"
    low = base.lower()
    for e in ("txt", "json", "md"):
        if low.endswith("." + e):
            base = base[:-(len(e) + 1)]
            break
    suf = "." + ext
    if not unique:
        return base + suf
    if not os.path.exists(os.path.join(out_dir, base + suf)):
        return base + suf
    if base.isdigit():
        n = int(base)
        while os.path.exists(os.path.join(out_dir, "%d%s" % (n, suf))):
            n += 1
        return "%d%s" % (n, suf)
    i = 1
    while os.path.exists(os.path.join(out_dir, "%s%d%s" % (base, i, suf))):
        i += 1
    return "%s%d%s" % (base, i, suf)


def _prompt_base(name):
    """命名去掉 .txt/.json/.md 后缀，用于生成分片文件名。"""
    base = str(name or "").strip() or "1"
    low = base.lower()
    for e in ("txt", "json", "md"):
        if low.endswith("." + e):
            base = base[:-(len(e) + 1)]
            break
    return base


def _prompt_shards(out_dir, base, ext):
    """已有分片：base.ext、base_2.ext、base_3.ext…（连续编号）。"""
    paths = [os.path.join(out_dir, "%s.%s" % (base, ext))]
    i = 2
    while True:
        p = os.path.join(out_dir, "%s_%d.%s" % (base, i, ext))
        if not os.path.exists(p):
            break
        paths.append(p)
        i += 1
    return paths


def _count_file_lines(path):
    """数非空行，用于判断当前分片是否写满。"""
    n = 0
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for ln in f:
                if ln.strip():
                    n += 1
    except Exception:
        pass
    return n


class SAIPromptSave:
    """把提示词保存成 txt / json / md。
    通用符：追加到同一个文件，每行一条（可直接给通配符用）；
    独立文本：每次运行新建一个文件，名字自动往后排。
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # 顺序按用户要求：命名 → 自定义路径 → 文本格式 → 保存类型
                "name": ("STRING", {"default": "1"}),
                "save_dir": ("STRING", {"default": ""}),
                "fmt": (["txt", "json", "md"], {"default": "txt"}),
                "mode": (["通用符", "独立文本"], {"default": "通用符"}),
                # 只删标点后的空格，单词间空格保留；换行压成一行
                "strip_space": ("BOOLEAN", {"default": True,
                                            "label_on": "去除空格", "label_off": "原样保留"}),
                "append": ("BOOLEAN", {"default": True,
                                       "label_on": "追加", "label_off": "覆盖"}),
                # 每个 txt 最多多少行；0 = 不分片，写满自动新建 name_2.txt / name_3.txt
                "limit": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
            },
            "optional": {
                "text": ("STRING", {"default": "", "multiline": True, "forceInput": True}),
            },
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("文件",)
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = ("保存提示词：通用符模式追加到同一文件、每行一条；"
                   "独立文本模式每次生成新文件（1→2→3、你→你1、a→a1）")

    def run(self, name, save_dir, fmt, mode, strip_space=True, append=True, limit=0, text=""):
        t = str(text or "")
        if strip_space:
            t = _strip_prompt_spaces(t)
        t = t.strip()
        if not t:
            return ("",)

        ext = str(fmt or "txt").lower().strip(".")
        if ext not in ("txt", "json", "md"):
            ext = "txt"
        unique = (mode == "独立文本")

        try:
            out_dir, _outside = _resolve_out_dir(save_dir)
            os.makedirs(out_dir, exist_ok=True)
        except Exception as e:
            print("[SAI] 提示词保存目录失败:", e)
            return ("",)

        base = _prompt_base(name)
        if unique:
            fn = _prompt_file_name(base, ext, out_dir, unique=True)
            path = os.path.join(out_dir, fn)
        elif int(limit) > 0 and append:
            # 分片：当前最后一片写满就新建 name_2.ext / name_3.ext…
            shards = _prompt_shards(out_dir, base, ext)
            path = shards[-1]
            if _count_file_lines(path) >= int(limit):
                path = os.path.join(out_dir, "%s_%d.%s" % (base, len(shards) + 1, ext))
            fn = os.path.basename(path)
        else:
            fn = "%s.%s" % (base, ext)
            path = os.path.join(out_dir, fn)

        # 组装要写的一行内容
        if ext == "json":
            import time
            line = json.dumps({
                "prompt": t,
                "name": os.path.splitext(fn)[0],
                "time": time.strftime("%Y-%m-%d %H:%M:%S"),
            }, ensure_ascii=False)
        elif ext == "md":
            line = t if unique else "- " + t
        else:
            line = t

        try:
            if unique:
                # 独立文本：每次新文件，不追加
                with open(path, "w", encoding="utf-8") as f:
                    f.write(line + "\n")
            else:
                # 每条末尾已带 \n；只有当文件末尾缺换行（手工改过）时才补一个，避免多出空行
                need_nl = False
                if append and os.path.exists(path) and os.path.getsize(path) > 0:
                    try:
                        with open(path, "rb") as f:
                            f.seek(-1, os.SEEK_END)
                            need_nl = f.read(1) != b"\n"
                    except Exception:
                        pass
                with open(path, "a" if append else "w", encoding="utf-8") as f:
                    if need_nl:
                        f.write("\n")
                    f.write(line + "\n")
        except Exception as e:
            print("[SAI] 提示词保存失败:", e)
            return ("",)

        print("[SAI] 提示词已保存:", path)
        return (path,)


def _wildcard_scan(folder, recursive=False):
    """扫描文件夹里的 txt，返回 [{name, rel, lines}]（name=文件名去扩展名）。"""
    out = []
    try:
        import glob as _glob
        pat = os.path.join(folder, "**", "*.txt") if recursive else os.path.join(folder, "*.txt")
        paths = _glob.glob(pat, recursive=bool(recursive))
    except Exception:
        return out
    for p in sorted(paths):
        try:
            n = 0
            with open(p, "r", encoding="utf-8", errors="ignore") as f:
                for ln in f:
                    if ln.strip():
                        n += 1
        except Exception:
            continue
        rel = os.path.relpath(p, folder).replace("\\", "/")
        out.append({"name": os.path.splitext(os.path.basename(p))[0],
                    "rel": rel, "lines": n})
    return out


def _wildcard_files(folder, recursive=False):
    """{文件名: {"lines": [非空行], "path": 完整路径}}，用于展开和定位行。"""
    out = {}
    for it in _wildcard_scan(folder, recursive):
        p = os.path.join(folder, it["rel"].replace("/", os.sep))
        try:
            with open(p, "r", encoding="utf-8", errors="ignore") as f:
                lines = [ln.strip() for ln in f if ln.strip()]
        except Exception:
            continue
        if lines:
            out[it["name"]] = {"lines": lines, "path": p}
    return out


def _wildcard_norm(stem):
    """文件名 -> 通配符名字：去掉首尾下划线。
    文件 __001_.txt / 001.txt / 1.txt 分别对应文本里的 __001__ / __001__ / __1__。"""
    return str(stem or "").strip().strip("_")


def _wildcard_tokens(files):
    """[(token, lines, path)]，token 形如 __001__；按长度降序，长的先换，避免 __1__ 抢 __1_2__。"""
    out = []
    for stem, info in files.items():
        nm = _wildcard_norm(stem)
        lines = info.get("lines") or []
        if nm and lines:
            out.append((f"__{nm}__", lines, info.get("path") or ""))
    out.sort(key=lambda x: len(x[0]), reverse=True)
    return out


def _wildcard_pick(lines, seed, order, key=""):
    """取一行。
    - 顺序：按 seed 取模，依次取。
    - 随机（抽卡）：把文件所有行当成一副牌，每轮做一次确定性洗牌；
      一轮内按 seed 位置依次取、不重复；抽完 n 张后自动进入下一轮、重新洗牌。
    """
    n = len(lines)
    if not n:
        return ""
    # seed 按「第几行/第几张」从 1 开始算：seed=1 -> 第1行，seed=5 -> 第5行
    s = max(1, int(seed)) - 1
    if str(order) == "顺序":
        return lines[s % n]
    # 抽卡：round_no = 第几轮，pos = 这轮第几张
    import zlib
    round_no = s // n
    pos = s % n
    base = zlib.crc32(("%s|%d" % (key, round_no)).encode("utf-8"))
    deck = list(range(n))
    random.Random(base).shuffle(deck)
    return lines[deck[pos]]


def _wildcard_expand(text, files, seed=0, order="随机"):
    """返回 (展开后的文本, 本次用到的文件路径列表)。只替换一轮，结果不再二次展开。"""
    out = str(text or "")
    used = []
    for token, lines, path in _wildcard_tokens(files):
        if token in out:
            out = out.replace(token, _wildcard_pick(lines, seed, order, token))
            if path:
                used.append(path)
    return out, used


def _wildcard_total(text, files):
    """可能性总数 = 每个 __名字__（出现次数 × 行数）的乘积。"""
    total = 1
    t = str(text or "")
    for token, lines, _path in _wildcard_tokens(files):
        c = t.count(token)
        if c:
            total *= (len(lines) ** c)
            if total > 10 ** 15:
                return total
    return total


class SAIWildcardMatrix:
    """通配符提示词矩阵：从指定文件夹读取 txt，把文本里的通配符展开成其中一行。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"default": "", "multiline": True}),
                "dir": ("STRING", {"default": ""}),
                "recursive": ("BOOLEAN", {"default": False,
                                          "label_on": "含子目录", "label_off": "仅当前目录"}),
                # 随机 = 每个通配符等概率抽一行；顺序 = 按 seed 取模，依次取
                "order": (["随机", "顺序"], {"default": "随机"}),
                "seed": ("INT", {"default": 1, "min": 1, "max": 0xFFFFFFFFFFFFFFFF,
                                 "control_after_generate": True}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                # 保存图片时 PNG 元数据要用展开后的提示词，这里需要本次执行的 prompt
                "prompt": "PROMPT",
            },
        }

    RETURN_TYPES = ("STRING", "INT", "INT", "STRING")
    RETURN_NAMES = ("提示词", "可能性总数", "种子", "文件路径")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = False
    DESCRIPTION = ("通配符提示词矩阵：读取文件夹里的 txt，把文本中的通配符替换成其中一行；"
                   "随机=抽卡，顺序=按偏移量依次取；附带可能性总数、本次种子、命中的 txt 路径")

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # 随机展开，每次都要重新跑
        return float("NaN")

    def run(self, text, dir, recursive, order="随机", seed=1,
            prompt=None, unique_id=None, **kwargs):
        # **kwargs 吸收其余 hidden 参数，避免 ComfyUI 传进来时 TypeError
        folder = str(dir or "").strip()
        if not folder or not os.path.isdir(folder):
            return (str(text or ""), 0, int(seed), "")
        files = _wildcard_files(folder, bool(recursive))
        if not files:
            return (str(text or ""), 0, int(seed), "")
        total = _wildcard_total(text, files)
        out, used = _wildcard_expand(text, files, seed, order)
        file_path = used[0] if used else ""

        # 把展开结果写进下游 SAI 提示词节点的 inputs.text。
        # PNG 元数据里的 prompt 只是一份配置快照（text 还是模板 __1__），
        # 不写这一笔，保存出来的图就只能读到节点里的旧文本。
        # 只改 text_in 直连本节点的提示词节点；运行结果不受影响（text_in 优先于 text）。
        if isinstance(prompt, dict) and unique_id is not None:
            me = str(unique_id)
            for nd in prompt.values():
                if not isinstance(nd, dict):
                    continue
                if nd.get("class_type") not in ("SAIPromptText", "SAINegativePrompt"):
                    continue
                ins = nd.get("inputs")
                if not isinstance(ins, dict):
                    continue
                tin = ins.get("text_in")
                if isinstance(tin, list) and len(tin) >= 2 and str(tin[0]) == me:
                    ins["text"] = out

        return (out, total, int(seed), file_path)


# 前端「删除」按钮点击时，从最近一次执行里取 seed/path
# （widget 连线后前端读不到实际值，只能靠 run 时缓存）
_DELETE_CTX = {}


def _wildcard_row_index(lines, seed, order, token):
    """和 _wildcard_pick 完全一致：返回 seed 对应行在 lines 里的下标（seed 从 1 开始）。"""
    n = len(lines)
    if not n:
        return -1
    s = max(1, int(seed)) - 1
    if str(order) == "顺序":
        return s % n
    import zlib
    round_no = s // n
    pos = s % n
    base = zlib.crc32(("%s|%d" % (token, round_no)).encode("utf-8"))
    deck = list(range(n))
    random.Random(base).shuffle(deck)
    return deck[pos]


def _wildcard_delete_row(path, seed, order):
    """删掉 seed 对应的那一行：原文件不留空行，返回 (被删内容, 剩余非空行数, 原始行号)。"""
    stem = os.path.splitext(os.path.basename(path))[0]
    token = "__" + _wildcard_norm(stem) + "__"
    with open(path, "r", encoding="utf-8", errors="ignore") as f:
        raw = f.read().splitlines()
    # 和矩阵一致：只把非空行算进行号
    idx_map = [i for i, ln in enumerate(raw) if ln.strip()]
    if not idx_map:
        return "", 0, -1
    lines = [raw[i] for i in idx_map]
    row = _wildcard_row_index(lines, seed, order, token)
    if row < 0 or row >= len(idx_map):
        return "", len(lines), -1
    raw_idx = idx_map[row]
    deleted = raw[raw_idx]
    del raw[raw_idx]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(raw))
        if raw:
            f.write("\n")
    return deleted, len([ln for ln in raw if ln.strip()]), raw_idx + 1


class SAIWildcardDelete:
    """删除抽到的那行提示词：同步回原 txt（不留空行），删掉的内容另存到新文件。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # 接矩阵的「种子」和「文件路径」输出，用来定位是哪一行
                "seed": ("INT", {"default": 1, "min": 1, "max": 0xFFFFFFFFFFFFFFFF}),
                "path": ("STRING", {"default": ""}),
                "order": (["随机", "顺序"], {"default": "随机"}),
                # 删掉的内容存到 save_dir/name.txt
                "name": ("STRING", {"default": "已删除"}),
                "save_dir": ("STRING", {"default": ""}),
                # 每个记录文件最多多少行；0 = 不分片，满了自动新建 name_2.txt / name_3.txt
                "limit": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("状态",)
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = ("点节点上的「删除这行提示词」按钮：删掉 seed 对应的那行，"
                   "原 txt 不留空行，删掉的内容另存到 <名称>.txt")

    def run(self, seed, path, order="随机", name="已删除", save_dir="", limit=0,
            unique_id=None, **kwargs):
        # 只缓存上下文；真正删除由前端按钮调 /sai-wildcard/delete 触发。
        # used=False 表示这次执行还没删过；删一次后后端置 True，防止连点重复删。
        _DELETE_CTX[str(unique_id or "")] = {
            "seed": int(seed),
            "path": str(path or ""),
            "order": str(order),
            "name": str(name or "已删除"),
            "save_dir": str(save_dir or ""),
            "limit": int(limit),
            "used": False,
        }
        # 带 ui 输出，前端 onExecuted 才会触发（用来把按钮文字恢复）
        return {"ui": {"sai_del": ["就绪"]},
                "result": ("就绪（点节点上的删除按钮）",)}


def _gif_scan(folder, recursive=False):
    """列出文件夹里的 gif：[{rel, name, path, frames, w, h, size}]。"""
    out = []
    root = str(folder or "").strip()
    if not root or not os.path.isdir(root):
        return out
    import glob as _glob
    pat = (os.path.join(root, "**", "*.gif") if recursive
           else os.path.join(root, "*.gif"))
    for p in sorted(_glob.glob(pat, recursive=bool(recursive))):
        try:
            st = os.stat(p)
        except Exception:
            continue
        frames, w, h = 0, 0, 0
        try:
            from PIL import Image as PILImage
            with PILImage.open(p) as im:
                frames = int(getattr(im, "n_frames", 1) or 1)
                w, h = im.size
        except Exception:
            pass
        out.append({
            "rel": os.path.relpath(p, root).replace("\\", "/"),
            "name": os.path.basename(p),
            "path": os.path.abspath(p),
            "frames": frames,
            "w": w,
            "h": h,
            "size": int(st.st_size),
        })
    return out


class SAIGifPicker:
    """GIF 加载器：在节点里搜索 / 多选 GIF，输出路径列表给「GIF 图片墙」。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "dir": ("STRING", {"default": ""}),
                "recursive": ("BOOLEAN", {"default": False,
                                          "label_on": "含子目录", "label_off": "仅当前目录"}),
                # 节点里的勾选结果写回这里（每行一个绝对路径）；也可以手填
                "picked": ("STRING", {"default": "", "multiline": True}),
                # 显示方式：列表带文件名/帧数/体积；缩略图墙只看图
                "view": (["列表（带信息）", "缩略图墙"], {"default": "列表（带信息）"}),
                # 缩略图墙每行几张；格子随节点宽度自动缩放
                "columns": ("INT", {"default": 4, "min": 1, "max": 12, "step": 1}),
            },
        }

    RETURN_TYPES = ("STRING", "INT")
    RETURN_NAMES = ("GIF 路径", "数量")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = False
    DESCRIPTION = ("GIF 加载器：在节点内搜索/多选 GIF，输出路径列表（接「GIF 图片墙」的 gifs）；"
                   "picked 留空时退化为扫描整个文件夹")

    def run(self, dir, recursive=False, picked="", view="列表（带信息）", columns=4):
        paths = []
        for ln in str(picked or "").splitlines():
            p = ln.strip().strip('"')
            if p and p.lower().endswith(".gif") and os.path.isfile(p) and p not in paths:
                paths.append(p)
        if not paths:
            paths = [it["path"] for it in _gif_scan(str(dir or "").strip(), bool(recursive))]
        return ("\n".join(paths), len(paths))


def _read_gif_frames(path):
    """读一个 GIF 的所有帧（RGBA）。"""
    from PIL import Image as PILImage, ImageSequence
    frames = []
    with PILImage.open(path) as im:
        for fr in ImageSequence.Iterator(im):
            frames.append(fr.convert("RGBA"))
    return frames


def _gif_paths(gifs, dir, recursive=False):
    """收集 GIF 路径：gifs 优先；dir 若填的是路径列表也兼容（防止线连错口）。
    只有 dir 看起来是文件夹时，才去扫目录。"""
    for src in (gifs, dir):
        txt = str(src or "").strip()
        if not txt:
            continue
        if "\n" in txt or txt.lower().endswith(".gif"):
            paths = []
            for ln in txt.splitlines():
                p = ln.strip().strip('"')
                if p and p.lower().endswith(".gif") and os.path.isfile(p) and p not in paths:
                    paths.append(p)
            if paths:
                return paths
    return [it["path"] for it in _gif_scan(str(dir or "").strip(), bool(recursive))]


def _gif_trim_frames(frames, thresh=16):
    """裁掉一组帧四周的纯黑边（用所有帧的并集边界，保证裁完不抖）。

    有些 gif 原图自带大片黑边（比如竖屏内容塞在方形画布里），
    拼图会原样保留，看起来就像"拼图加了黑块"。
    """
    import numpy as np
    from PIL import Image as PILImage
    n = len(frames)
    if not n:
        return frames
    idxs = sorted(set([0, n // 4, n // 2, (3 * n) // 4, n - 1] + list(range(min(6, n)))))
    L = T = 10 ** 9
    R = B = -1
    for i in idxs:
        arr = np.asarray(frames[i].convert("RGB"))
        mask = arr.max(axis=2) >= thresh
        ys, xs = np.where(mask)
        if xs.size == 0:
            continue
        L = min(L, int(xs.min()))
        R = max(R, int(xs.max()))
        T = min(T, int(ys.min()))
        B = max(B, int(ys.max()))
    w, h = frames[0].size
    if R < 0 or (L <= 1 and T <= 1 and R >= w - 2 and B >= h - 2):
        return frames  # 没有可裁的黑边
    box = (max(0, L - 2), max(0, T - 2), min(w, R + 3), min(h, B + 3))
    if box[2] - box[0] < 8 or box[3] - box[1] < 8:
        return frames
    return [f.crop(box) for f in frames]


def _save_gif_ffmpeg(rgbs, dst, fps, loop, timeout=180, colors=256):
    """用 ffmpeg 生成 GIF（标准结构，兼容性比 PIL 好）。成功返回 True。

    走 rawvideo 管道，不落临时文件；调色板用 palettegen stats_mode=full + sierra2_4a 抖动，质量最好。
    """
    if not rgbs:
        return False
    try:
        import subprocess
        from imageio_ffmpeg import get_ffmpeg_exe
        exe = get_ffmpeg_exe()
    except Exception as e:
        print("[SAI] 没有可用的 ffmpeg，回退 PIL:", e)
        return False

    w, h = rgbs[0].size
    cmd = [
        exe, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-s", "%dx%d" % (w, h), "-r", "%.6f" % max(1.0, float(fps)), "-i", "-",
        "-vf", ("split[a][b];[a]palettegen=max_colors=%d:stats_mode=full[p];"
                "[b][p]paletteuse=dither=sierra2_4a" % max(16, min(256, int(colors)))),
        "-loop", str(int(loop)), dst,
    ]
    try:
        p = subprocess.Popen(cmd, stdin=subprocess.PIPE,
                             stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        for f in rgbs:
            p.stdin.write(f.convert("RGB").tobytes())
        p.stdin.close()
        err = p.stderr.read()
        p.wait(timeout=timeout)
        if p.returncode != 0:
            print("[SAI] ffmpeg 生成 GIF 失败:", err.decode("utf-8", "ignore")[-300:])
            return False
        return os.path.isfile(dst) and os.path.getsize(dst) > 0
    except Exception as e:
        print("[SAI] ffmpeg 生成 GIF 异常:", e)
        return False


def _split_total(total, n):
    """把 total 分成 n 段，除不尽的余数分给前几段，保证各段之和精确等于 total。"""
    total = max(1, int(total))
    n = max(1, int(n))
    base = total // n
    rem = total % n
    return [base + (1 if i < rem else 0) for i in range(n)]


def _gif_frames_to_p(rgbs, bg):
    """把每帧转成 P，并把调色板里最接近背景色的那一格换到索引 0。

    为什么要这么做：GIF 保存时 PIL 做帧差分，会把"和上一帧相同"的像素写成透明，
    播放器再按全局背景索引（默认 0）还原这些像素。如果索引 0 不是背景色，
    设了白底也会显示成黑块 —— 黑边/黑底就是这么来的。
    """
    from PIL import Image as PILImage
    tgt = tuple(bg[:3])
    out = []
    for f in rgbs:
        p = f.convert("P", palette=PILImage.ADAPTIVE, colors=256)
        pal = list(p.getpalette() or [])
        n = min(256, len(pal) // 3)
        best, bi = None, 0
        for i in range(n):
            c = pal[i * 3:i * 3 + 3]
            d = (c[0] - tgt[0]) ** 2 + (c[1] - tgt[1]) ** 2 + (c[2] - tgt[2]) ** 2
            if best is None or d < best:
                best, bi = d, i
        # 只有"本来就非常接近背景色"时才把它精确化成纯色。
        # 无条件改会毁掉一个真实颜色：纯色帧（比如整帧纯红）会被整帧改成背景色。
        if best is not None and best <= 1600:
            pal[bi * 3:bi * 3 + 3] = list(tgt)
        if bi != 0:
            # 交换调色板条目，再用 LUT 把像素索引一起换过来，颜色不变
            pal[0:3], pal[bi * 3:bi * 3 + 3] = pal[bi * 3:bi * 3 + 3], pal[0:3]
            p.putpalette(pal)
            lut = list(range(256))
            lut[0], lut[bi] = bi, 0
            p = p.point(lut)
            p.putpalette(pal)
        else:
            p.putpalette(pal)
        out.append(p)
    return out


_GIF_WALL_ACC_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                 "_gif_wall_accum.json")
_GIF_WALL_ACC = None


def _acc_load():
    """读累积历史（节点 id -> 路径列表）。文件不存在就返回空。"""
    global _GIF_WALL_ACC
    if _GIF_WALL_ACC is not None:
        return _GIF_WALL_ACC
    try:
        with open(_GIF_WALL_ACC_FILE, "r", encoding="utf-8") as f:
            _GIF_WALL_ACC = json.load(f) or {}
    except Exception:
        _GIF_WALL_ACC = {}
    return _GIF_WALL_ACC


def _acc_save(data):
    global _GIF_WALL_ACC
    _GIF_WALL_ACC = data
    try:
        with open(_GIF_WALL_ACC_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
    except Exception as e:
        print("[SAI] 保存 GIF 墙历史失败:", e)


class SAIGifWall:
    """GIF 图片墙：只在节点里铺动图网格（会动），不保存文件。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "dir": ("STRING", {"default": ""}),
                "recursive": ("BOOLEAN", {"default": False,
                                          "label_on": "含子目录", "label_off": "仅当前目录"}),
                # 每行几张；格子宽高随节点宽度自动缩放（拉大节点图就变大）
                "columns": ("INT", {"default": 3, "min": 1, "max": 12, "step": 1}),
                "align": (["左对齐", "居中"], {"default": "左对齐"}),
                # 累积模式：每次执行把新出现的 gif 追加到历史（存本地文件，重启不丢）
                "append": ("BOOLEAN", {"default": False,
                                      "label_on": "累积历史", "label_off": "每次替换"}),
            },
            "optional": {
                # 逐行填 GIF 完整路径（优先于 dir）；也可以连「SAI GIF 加载器」的「GIF 路径」
                "gifs": ("STRING", {"default": "", "multiline": True}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("STRING", "INT")
    RETURN_NAMES = ("GIF 路径", "数量")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = ("GIF 图片墙：在节点里铺动图网格（会动），只预览、不保存文件；"
                   "「GIF 路径」可接「SAI GIF 拼图」")

    def run(self, dir, recursive=False, columns=3, align="左对齐",
            append=False, gifs="", unique_id=None, **kwargs):
        # 不生成任何文件：只把路径列表交给前端铺墙，同时传给下游拼图节点
        paths = _gif_paths(gifs, dir, recursive)

        key = str(unique_id or "")
        if key:
            acc = _acc_load()
            if append:
                old = acc.get(key) or []
                seen = set(old)
                # 旧的在前面，新出现的追加到末尾并去重
                paths = old + [p for p in paths if p not in seen]
            acc[key] = list(paths)
            _acc_save(acc)

        txt = "\n".join(paths)
        return {"ui": {"sai_gifs": [txt]}, "result": (txt, len(paths))}


class SAIGifGrid:
    """GIF 拼图：按行列把多张动图拼成一张，各格保持自己的动作。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # 输出总宽（像素）；height=0 时按第一张 GIF 的比例自动算高度
                "width": ("INT", {"default": 1280, "min": 128, "max": 8192, "step": 1}),
                "height": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 1}),
                "cols": ("INT", {"default": 4, "min": 1, "max": 12, "step": 1}),
                "rows": ("INT", {"default": 2, "min": 1, "max": 12, "step": 1}),
                "prefix": ("STRING", {"default": "SAI_gif拼图"}),
                "background": (["黑", "白", "透明"], {"default": "黑"}),
                "page": ("INT", {"default": 1, "min": 1, "max": 999, "step": 1}),
                "fit": (["裁切填满（无边框）", "完整显示（留边）", "原图尺寸（不缩放）"],
                        {"default": "裁切填满（无边框）"}),
                "fps": ("INT", {"default": 12, "min": 1, "max": 60, "step": 1}),
                # 0 = 无限循环
                "loop": ("INT", {"default": 0, "min": 0, "max": 999, "step": 1}),
                "save_dir": ("STRING", {"default": ""}),
                # 有些 gif 原图自带大片黑边，打开后按内容边界裁掉
                "trim": ("BOOLEAN", {"default": False,
                                     "label_on": "裁掉黑边", "label_off": "保留原图"}),
                # 放在 required 里：ComfyUI 的输入槽区固定在 widget 区**上方**，
                # 所以这个圆点会自动出现在节点顶部（官方样式）。
                # 位置放在最后，旧工作流的参数顺序不受影响。
                "gifs": ("STRING", {"default": "", "multiline": True}),
                # 统一帧数：所有 GIF 截断到最短的帧数，不做循环补齐
                # 短 GIF 的处理方式（帧数不一致时）：
                #   短图定格末帧   = 播完停在最后，不重播
                #   循环补齐       = 播完回到开头重播（动作原速，但看起来重复）
                #   各自帧数       = 短的按比例铺满整个时长（动作变慢，但不重复）
                #   统一帧数(截到最短) = 全部截到最短的帧数（体积最小，每格都在正常播，长图尾部被砍）
                "trim_to_shortest": (["短图定格末帧", "循环补齐", "各自帧数",
                                      "统一帧数(截到最短)"],
                                     {"default": "短图定格末帧"}),
                # GIF 颜色数：256=画质最好但文件大；128/96 体积能降 30~45%，肉眼差别很小
                "gif_colors": ("INT", {"default": 256, "min": 16, "max": 256, "step": 16}),
                # 编码器：ffmpeg 体积更小更快；PIL 走 Pillow 自带编码（个别环境更稳）
                "encoder": (["ffmpeg（体积小、快）", "PIL（兼容性广）"],
                            {"default": "ffmpeg（体积小、快）"}),
                # 输出总帧数上限：0=不限。素材帧数差异大时（比如 15 帧 + 300 帧）
                # 总帧数会跟着最长的走，体积会爆；这里可以直接砍到合理长度。
                # 注意：这是"只留前 N 帧"，后面的动作会被丢掉。
                "max_frames": ("INT", {"default": 0, "min": 0, "max": 9999, "step": 1}),
                # 均匀抽帧：把超过 N 帧的素材**均匀**抽到 N 帧（保留完整动作，体积按比例下降）。
                # 与 max_frames 的区别：max_frames 砍掉尾部，这个是全程均匀采样，动作完整但略跳。
                # 0 = 不处理。抽完要同步把 fps 调低（日志会算出建议值），否则播放会变快。
                "sample_frames": ("INT", {"default": 0, "min": 0, "max": 9999, "step": 1}),
                # 间隔取帧：每个素材各自**每 N 帧取 1 帧**（1=全取）。
                # 和「视频加载器」「图像转 GIF」里的 frame_step 含义完全一致。
                # 与 sample_frames 的区别：这个按倍数减（结果=原帧数/N），sample_frames 压到固定帧数。
                "frame_step": ("INT", {"default": 1, "min": 1, "max": 100, "step": 1}),
            },
        }

    RETURN_TYPES = ("STRING", "IMAGE", "STRING")
    RETURN_NAMES = ("GIF 路径", "预览", "拼图信息")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = ("GIF 拼图：按行列把多张动图拼成一张，各格保持自己的动作；"
                   "width 控总宽（精确等于该值），最后一页不足按实际张数重排、不留空黑格")

    def run(self, width, height, cols, rows, prefix="SAI_gif拼图", background="黑",
            page=1, fit="裁切填满（无边框）", fps=12, loop=0, save_dir="",
            trim=False, gifs="", trim_to_shortest="短图定格末帧", gif_colors=256,
            encoder="ffmpeg（体积小、快）", max_frames=0, sample_frames=0,
            frame_step=1):
        from PIL import Image as PILImage

        paths = _gif_paths(gifs, "", False)
        if not paths:
            return ("没有找到 GIF（填文件夹，或接「GIF 加载器」）", None, "")

        # 1) 分页：满页按 cols×rows；最后一页不足就按实际张数重排，不留空黑格
        per = max(1, int(cols)) * max(1, int(rows))
        pg = max(1, int(page))
        start = (pg - 1) * per
        use = paths[start:start + per]
        if not use:
            return ("第 %d 页没有图（一共 %d 张）" % (pg, len(paths)), None, "")

        # 2) 读帧
        all_frames = []
        sizes = []
        names = []          # 与 all_frames 一一对应，用于日志里标出"是哪个文件的帧数最多"
        for p in use:
            try:
                frames = _read_gif_frames(p)
            except Exception as e:
                print("[SAI] 读取 GIF 失败:", p, e)
                continue
            if frames:
                if trim:
                    try:
                        frames = _gif_trim_frames(frames)
                    except Exception as e:
                        print("[SAI] 裁黑边失败:", p, e)
                all_frames.append(frames)
                sizes.append((frames[0].width, frames[0].height))
                names.append(os.path.basename(str(p)))
        if not all_frames:
            return ("没有读到任何 GIF 帧", None, "")

        _mode = str(trim_to_shortest or "")
        # 兼容旧值：True/False 会被 ComfyUI 映射成索引，这里按字符串判断
        if _mode in ("True", "1"):
            _mode = "循环补齐"
        elif _mode in ("False", "0", ""):
            _mode = "短图定格末帧"
        print("[SAI] 短图处理模式:", _mode)

        # GIF 帧时长只能 10ms 整数倍，超 26fps 多数播放器会丢帧
        if float(fps) > 26:
            print("[SAI] 提示：%.2f fps 超过 26，GIF 在多数播放器会丢帧，建议 ≤25" % float(fps))

        # 「统一帧数(截到最短)」：所有素材都截到最短的帧数。
        # 总帧数 = 最短素材 → 体积最小，且每一格都在正常播放（代价：长图尾部被砍掉）。
        _raw_lens = [len(f) for f in all_frames]     # 最原始的帧数（日志/提示用）

        # 间隔取帧：每个素材各自每 N 帧取 1 帧（和视频加载器 / 图像转 GIF 的 frame_step 完全一致）
        _fstep = max(1, int(frame_step or 1))
        if _fstep > 1:
            all_frames = [f[::_fstep] for f in all_frames]
            print("[SAI] 间隔取帧：每 %d 帧取 1 帧 → %s 帧（原 %s）"
                  % (_fstep, [len(f) for f in all_frames], _raw_lens))
            if float(fps) > 0 and _raw_lens:
                _m0 = max(_raw_lens)
                _m1 = max(len(f) for f in all_frames)
                print("[SAI] 时长：%d 帧 = %.1f 秒 → %d 帧 = %.1f 秒（均按 fps=%.2f 算）"
                      % (_m0, _m0 / float(fps), _m1, _m1 / float(fps), float(fps)))
                if _m0 > 0 and _m1 > 0:
                    print("[SAI] 想保持原来的 %.1f 秒，把 fps 改成 %.2f 即可"
                          % (_m0 / float(fps), _m1 / (_m0 / float(fps))))

        # 均匀抽帧：只压超长的素材，短的保持原样（拉长会让它看起来静止）
        if int(sample_frames or 0) > 1:
            _sf = int(sample_frames)
            _before = [len(f) for f in all_frames]
            _picked = []
            for f in all_frames:
                if len(f) > _sf:
                    _idx = [int(round(k * (len(f) - 1) / float(_sf - 1))) for k in range(_sf)]
                    _picked.append([f[min(i, len(f) - 1)] for i in _idx])
                else:
                    _picked.append(f)
            all_frames = _picked
            _nl = [len(f) for f in all_frames]
            print("[SAI] 已均匀抽帧到 ≤%d 帧：原 %s → 现 %s" % (_sf, _before, _nl))
            # 帧数变少后，同样的 fps 播放时间会变短；把两个时长都打出来，方便自己定 fps
            _mx_raw = max(_before) if _before else 0
            _mx_new = max(_nl) if _nl else 0
            if _mx_raw > 0 and _mx_new > 0 and float(fps) > 0:
                print("[SAI] 时长：抽帧前 %d 帧 = %.1f 秒 → 抽帧后 %d 帧 = %.1f 秒（均按当前 fps=%.2f 算）"
                      % (_mx_raw, _mx_raw / float(fps), _mx_new, _mx_new / float(fps), float(fps)))

        if "统一" in _mode and len(all_frames) > 1:
            _mn = min(len(f) for f in all_frames)
            if _mn > 0:
                all_frames = [f[:_mn] for f in all_frames]
                print("[SAI] 已统一帧数到 %d 帧（截到最短）" % _mn)

        n = len(all_frames)
        cc, rr = max(1, int(cols)), max(1, int(rows))
        if n < per:
            cc, rr = _fit_grid(n)

        # 3) 格子尺寸：整图宽/高**精确等于** width/height，
        #    除不尽时把余数分给前几列/行（否则 512÷5=102，5 列只有 510）
        orig = "原图尺寸" in str(fit)
        if orig:
            # 不缩放：格子取所有原图里最大的宽高；同尺寸的图拼起来就是无缝的
            cw = max(w for w, _h in sizes)
            ch = max(h for _w, h in sizes)
            col_ws = [cw] * cc
            row_hs = [ch] * rr
        else:
            W = max(64, int(width))
            col_ws = _split_total(W, cc)
            if int(height) > 0:
                row_hs = _split_total(max(64, int(height)), rr)
            else:
                # 格子比例取**所有图宽高比的中位数**，而不是只看第一张：
                # 素材大多是竖版时，按第一张横版算会让每格扁扁的、左右全是白边。
                _ratios = sorted((w / float(h)) for w, h in sizes if h > 0)
                _med = _ratios[len(_ratios) // 2] if _ratios else 1.0
                cell_h = max(1, int(round((W / float(cc)) / max(0.05, _med))))
                row_hs = [cell_h] * rr
        out_w = sum(col_ws)
        out_h = sum(row_hs)

        # 4) 背景色
        if background == "白":
            bg = (255, 255, 255, 255)
        elif background == "透明":
            bg = (0, 0, 0, 0)
        else:
            bg = (0, 0, 0, 255)

        # 5) 逐帧拼网格：总帧数默认取最长的那个
        max_n = max(len(f) for f in all_frames)

        # 打印每个素材的帧数（第一个就是决定总帧数的那个）——体积变大时一眼看出是谁
        try:
            _rows = sorted(zip(_raw_lens, names), reverse=True)
            print("[SAI] 各素材帧数（第一个决定总帧数）: " +
                  " / ".join("%s=%d" % (nm[:20], c) for c, nm in _rows))
        except Exception:
            pass

        # 总帧数上限（防止"跟着最长的走"把体积撑爆）
        if int(max_frames or 0) > 0:
            max_n = max(1, min(max_n, int(max_frames)))
            print("[SAI] 已限制总帧数到 %d" % max_n)

        # 帧数差异过大时给个提示（用原始帧数判断，截断后差异会被抹平）
        if ("各自" in _mode or "定格" in _mode) and _raw_lens and max(_raw_lens) > min(_raw_lens) * 3:
            print("[SAI] 提示：素材帧数差异较大（%s），当前模式会让短的几乎静止、体积也跟着最长的走；"
                  "建议改用「统一帧数(截到最短)」或限制 max_frames" % _raw_lens)

        out_frames = []
        for i in range(max_n):
            canvas = PILImage.new("RGBA", (out_w, out_h), bg)
            for idx, frames in enumerate(all_frames):
                cw = col_ws[idx % cc]
                ch = row_hs[idx // cc]
                # 三种模式：
                # 循环补齐 -> 取模，播完回到开头
                # 各自帧数 -> 按比例映射，短的铺满整个时长（动作变慢、不重复）
                # 定格末帧 -> 播完停在最后
                if "循环" in _mode:
                    fr = frames[i % len(frames)]
                elif "各自" in _mode:
                    _j = min(int(i * len(frames) / max_n), len(frames) - 1)
                    fr = frames[_j]
                else:
                    fr = frames[i] if i < len(frames) else frames[-1]
                x0 = sum(col_ws[:idx % cc])
                y0 = sum(row_hs[:idx // cc])
                if orig:
                    # 原样贴上去：不缩放、不裁切
                    canvas.alpha_composite(
                        fr, (x0 + (cw - fr.width) // 2, y0 + (ch - fr.height) // 2))
                    continue
                if "裁切" in str(fit):
                    s = max(cw / fr.width, ch / fr.height)
                else:
                    s = min(cw / fr.width, ch / fr.height)
                dw = max(1, int(round(fr.width * s)))
                dh = max(1, int(round(fr.height * s)))
                r = fr.resize((dw, dh), PILImage.LANCZOS)
                if "裁切" in str(fit):
                    left = max(0, (dw - cw) // 2)
                    top = max(0, (dh - ch) // 2)
                    r = r.crop((left, top, left + cw, top + ch))
                    canvas.alpha_composite(r, (x0, y0))
                else:
                    canvas.alpha_composite(
                        r, (x0 + (cw - dw) // 2, y0 + (ch - dh) // 2))
            out_frames.append(canvas)

        # 6) 保存 GIF（loop=0 无限循环）
        try:
            out_dir, _outside = _resolve_out_dir(save_dir)
            os.makedirs(out_dir, exist_ok=True)
        except Exception as e:
            return ("保存目录不可用：%s" % e,)

        base = str(prefix or "SAI_gif拼图").strip() or "SAI_gif拼图"
        fname = _next_free(out_dir, base, "gif")
        dst = os.path.join(out_dir, fname)
        duration = max(10, int(round(1000 / max(1, int(fps)))))
        try:
            rgbs = [f.convert("RGB") for f in out_frames]
            # 防 Pillow 合并"连续完全相同"的帧（Pillow #2314，官方无参数可关）：
            # 给每帧左上角 1 个像素交替 +1/-1，肉眼不可见，但能阻止去重合并。
            for _i, _f in enumerate(rgbs):
                try:
                    _px = _f.load()
                    _r, _g, _b = _px[0, 0][:3]
                    _d = 1 if (_i % 2 == 0) else -1
                    _px[0, 0] = (max(0, min(255, _r + _d)), _g, _b)
                except Exception:
                    pass
            p_frames = _gif_frames_to_p(rgbs, bg)
            if not p_frames:
                return ("生成 GIF 帧失败", None, "")
            # disposal 逐帧指定：**第一帧用 1（保留），后续才用 2（清屏）**。
            # 全局设 2 会让第一帧画完就清屏到背景色 —— 播放器会闪一下/多一次首帧，
            # 表现就是"最前面有一帧重复"（Pillow #6794 同类问题）。
            # 首选 ffmpeg：标准 GIF 结构，播放器兼容性最好（PIL 生成的容易首帧卡顿）
            _use_pil = "PIL" in str(encoder)
            if _use_pil or not _save_gif_ffmpeg(rgbs, dst, fps=fps, loop=int(loop),
                                               colors=int(gif_colors)):
                # 回退 PIL：第一帧 disposal=1（保留），后续 2（清屏）
                _n_fr = len(p_frames)
                _disp = [1] + [2] * (_n_fr - 1) if _n_fr > 1 else 1
                p_frames[0].save(dst, save_all=True, append_images=p_frames[1:],
                                 duration=duration, loop=int(loop),
                                 disposal=_disp, background=0)
        except Exception as e:
            return ("保存 GIF 失败：%s" % e,)

        # 7) 预览图（第一帧）+ 拼图信息
        prev = None
        try:
            import numpy as np
            import torch
            a0 = np.asarray(out_frames[0].convert("RGB"), dtype=np.float32) / 255.0
            prev = torch.from_numpy(a0)[None, ...]
        except Exception as e:
            print("[SAI] 预览图生成失败:", e)

        info = "%d×%d · %d 格 · %d 列 × %d 行 · %d 帧 · %d fps" % (
            out_w, out_h, n, cc, rr, len(out_frames), int(fps))

        # 诊断"第一帧重复"：把每个源 GIF 的帧数打出来对比
        print("[SAI] 拼图 %s | %d 格 | 输出 %d 帧 | 源帧数 %s"
              % (os.path.basename(dst), n, len(out_frames), [len(f) for f in all_frames]))
        return (dst, prev, info)


class SAIGifPreview:
    """GIF 预览：节点里直接看动图，同时输出第一帧 / 信息 / 路径。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # forceInput：渲染成节点顶部的输入圆点（官方样式），不再显示文本框
                "gif": ("STRING", {"forceInput": True}),
            },
        }

    RETURN_TYPES = ("IMAGE", "STRING", "STRING")
    RETURN_NAMES = ("预览", "GIF 信息", "GIF 路径")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = ("预览 GIF 动图；输出第一帧（可接预览图像）、GIF 信息（尺寸/帧数/帧率/大小）、"
                   "GIF 路径（可继续接图片墙或拼图）")

    def run(self, gif=""):
        p = str(gif or "").strip().strip('"')
        if not p:
            return {"ui": {}, "result": (None, "没有输入 GIF 路径", "")}
        # 可能接进来的是多行路径（图片墙的输出），取第一条有效 gif
        if "\n" in p:
            for ln in p.splitlines():
                ln = ln.strip().strip('"')
                if ln.lower().endswith(".gif") and os.path.isfile(ln):
                    p = ln
                    break
        if not os.path.isfile(p) or not p.lower().endswith(".gif"):
            return {"ui": {}, "result": (None, "文件不存在：" + p, p)}

        try:
            from PIL import Image as PILImage
            with PILImage.open(p) as im:
                w, h = im.size
                n = int(getattr(im, "n_frames", 1))
                dur = float(im.info.get("duration") or 0)
                im.seek(0)
                first = im.convert("RGB")
        except Exception as e:
            return {"ui": {}, "result": (None, "读取失败：" + str(e), p)}

        prev = None
        try:
            import numpy as np
            import torch
            a = np.asarray(first, dtype=np.float32) / 255.0
            prev = torch.from_numpy(a)[None, ...]
        except Exception as e:
            print("[SAI] GIF 预览图生成失败:", e)

        fps = (1000.0 / dur) if dur > 0 else 0.0
        mb = os.path.getsize(p) / (1024.0 * 1024.0)
        info = "%d×%d · %d 帧 · %.2f fps · %.2f MB" % (w, h, n, fps, mb)
        print("[SAI] GIF 预览: %s | %s" % (os.path.basename(p), info))
        # 把真实路径回传前端：gif 是 forceInput（没有 widget），前端只能从这里拿
        return {"ui": {"sai_gif_path": [p]}, "result": (prev, info, p)}

    @classmethod
    def IS_CHANGED(cls, gif):
        p = str(gif or "").strip().strip('"')
        try:
            st = os.stat(p)
            return "%s|%d|%d" % (p, int(st.st_mtime), st.st_size)
        except Exception:
            return p


class SAIImagesToGif:
    """把 IMAGE 批次（视频加载出来的多帧）合成一个 GIF 动图。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                # 没接 video_info 时用这个帧率
                "fps": ("FLOAT", {"default": 15.0, "min": 0.1, "max": 120.0, "step": 0.1}),
                # 0 = 无限循环
                "loop": ("INT", {"default": 0, "min": 0, "max": 999, "step": 1}),
                # 0 = 全部帧；大于 0 就只取前 N 帧
                "max_frames": ("INT", {"default": 0, "min": 0, "max": 9999, "step": 1}),
                "name": ("STRING", {"default": "SAI_gif"}),
                "save_dir": ("STRING", {"default": ""}),
                # 放在最后：旧工作流加载时不会被顶错位（save 一旦错位会变成 False，就不保存了）
                "save": ("BOOLEAN", {"default": True,
                                     "label_on": "保存到路径", "label_off": "只预览不保存"}),
                # 接了 video_info 时，默认用它自己的帧率（旧行为）。
                # 想用上面 fps 参数里手填的值，就把它关掉。
                "follow_video_fps": ("BOOLEAN", {"default": True,
                                                 "label_on": "跟随视频帧率",
                                                 "label_off": "用上面的 fps"}),
                # 间隔取帧：每 N 帧取 1 帧（1=全取）。和视频加载器的「间隔取帧」同一个意思，
                # 这里是在转 GIF 前再抽一次，只影响这个 GIF，不影响下游。
                "frame_step": ("INT", {"default": 1, "min": 1, "max": 100, "step": 1}),
            },
            "optional": {
                # 接「XB 视频加载器」的 video_info，自动用视频自己的帧率
                "video_info": ("VHS_VIDEOINFO",),
            },
        }

    RETURN_TYPES = ("STRING", "INT", "IMAGE", "STRING")
    RETURN_NAMES = ("GIF 路径", "帧数", "预览", "GIF 信息")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = ("把视频加载器输出的 IMAGE 批次合成 GIF 动图；"
                   "接 video_info 时默认跟随视频帧率，想用手填的 fps 就把 follow_video_fps 关掉；"
                   "frame_step = 每 N 帧取 1 帧（减体积）；「预览」可接预览图像节点")

    def run(self, images, fps=15.0, loop=0, max_frames=0, name="SAI_gif",
            save_dir="", save=True, follow_video_fps=True, frame_step=1,
            video_info=None):
        import time
        from PIL import Image as PILImage
        import numpy as np

        def _fail(msg):
            # 出错也要给 IMAGE 一个占位 + 空的 ui，否则下游预览节点会崩
            try:
                import torch
                blank = torch.zeros(1, 64, 64, 3)
            except Exception:
                blank = None
            print("[SAI] 图像转 GIF 失败:", msg)
            return {"ui": {}, "result": (msg, 0, blank, "")}

        if images is None:
            return _fail("没有输入图像")

        # 1) 帧率：跟随视频 或 用参数里手填的值（follow_video_fps 控制）
        step = max(1, int(frame_step or 1))
        real_fps = float(fps or 15.0)
        src = "fps 参数"
        followed = False
        if follow_video_fps and isinstance(video_info, dict):
            for k in ("loaded_fps", "source_fps", "fps", "frame_rate"):
                try:
                    v = float(video_info.get(k) or 0)
                    if v > 0:
                        real_fps = v
                        src = "视频帧率"
                        followed = True
                        break
                except Exception:
                    pass
        if real_fps <= 0:
            real_fps = 15.0
        # 跟随视频时，抽帧让帧数变少：帧率同步除掉 step，才能保持原来的播放速度
        if followed and step > 1:
            real_fps = max(0.1, real_fps / float(step))
        if real_fps > 26:
            print("[SAI] 提示：%.2f fps 超过 26，GIF 在多数播放器会丢帧，建议 ≤25" % real_fps)
        # 用户改了 fps 但跟随开关还开着 → 明确告诉他为什么没生效（抽帧时帧率会被自动折算，不提示）
        if followed and step == 1 and abs(float(fps or 0) - 15.0) > 0.01:
            print("[SAI] 注意：fps 填了 %.2f，但「跟随视频帧率」开着，实际用的是 %.2f fps；"
                  "想用你填的值，请把 follow_video_fps 关掉（显示为「用上面的 fps」）"
                  % (float(fps), real_fps))

        # 2) tensor -> numpy
        try:
            arr = images
            for attr in ("detach", "cpu", "numpy"):
                if hasattr(arr, attr):
                    arr = getattr(arr, attr)()
            arr = np.asarray(arr)
        except Exception as e:
            return _fail("读取图像失败：%s" % e)

        if arr.ndim == 3:
            arr = arr[None, ...]
        if arr.ndim != 4:
            return _fail("图像维度不对：%s" % (arr.shape,))

        n = int(arr.shape[0])
        # 间隔取帧：在 max_frames 截断之前做，先减帧再限长
        if step > 1:
            arr = arr[::step]
            n2 = int(arr.shape[0])
            print("[SAI] 间隔取帧：每 %d 帧取 1 帧 → %d 帧（原 %d 帧）" % (step, n2, n))
            n = n2
        if int(max_frames or 0) > 0:
            n = min(n, int(max_frames))
        if n <= 0:
            return _fail("没有可用的帧")

        # 3) 逐帧转 PIL（保持原尺寸，不缩放）
        frames = []
        for i in range(n):
            a = arr[i]
            if a.dtype != np.uint8:
                a = np.clip(a * 255.0, 0, 255).round().astype(np.uint8)
            if a.ndim == 2:
                a = np.stack([a] * 3, axis=-1)
            elif a.shape[2] >= 4:
                a = a[:, :, :3]
            frames.append(PILImage.fromarray(a, "RGB"))

        # 4) 决定存到哪：save=True 存 save_dir；关掉就只存 temp 供预览
        base = str(name or "SAI_gif").strip() or "SAI_gif"
        duration = max(10, int(round(1000.0 / real_fps)))

        try:
            import folder_paths
            tmp_dir = folder_paths.get_temp_directory()
        except Exception:
            tmp_dir = ""

        if save:
            try:
                out_dir, _outside = _resolve_out_dir(save_dir)
                os.makedirs(out_dir, exist_ok=True)
            except Exception as e:
                return _fail("保存目录不可用：%s" % e)
            dst = os.path.join(out_dir, _next_free(out_dir, base, "gif"))
        else:
            if not tmp_dir:
                return _fail("没有可用的临时目录")
            dst = os.path.join(tmp_dir, "%s_%d.gif" % (base, int(time.time() * 1000)))

        try:
            # 首选 ffmpeg（标准 GIF 结构，播放器兼容性最好）；失败再回退 PIL
            _rgbs_only = [f.convert("RGB") for f in frames]
            if not _save_gif_ffmpeg(_rgbs_only, dst, fps=real_fps, loop=int(loop)):
                p_frames = _gif_frames_to_p(frames, (0, 0, 0, 255))
                _n = len(p_frames)
                _d = [1] + [2] * (_n - 1) if _n > 1 else 1
                p_frames[0].save(dst, save_all=True, append_images=p_frames[1:],
                                 duration=duration, loop=int(loop),
                                 disposal=_d, background=0)
        except Exception as e:
            return _fail("保存 GIF 失败：%s" % e)

        # 5) 预览：前端直接用 /sai-gif/raw 读这个路径，所以不再复制 temp 副本；
        #    save=False 时 dst 本身就在 temp 目录里，同样能读。
        # 6) 预览张量：第一帧，可直接接「预览图像」节点
        prev = None
        try:
            import torch
            a0 = np.asarray(frames[0], dtype=np.float32) / 255.0
            prev = torch.from_numpy(a0)[None, ...]
        except Exception as e:
            print("[SAI] 预览张量生成失败:", e)

        ui = {}
        if dst:
            # 只回传真实路径，前端自己用 <img> 加载原 gif（ComfyUI 自带预览会把 gif 当静态图）
            ui = {"sai_gif_path": [dst]}

        # GIF 信息：尺寸 / 帧数 / 帧率 / 大小（可直接接「显示任意信息」类节点）
        try:
            _mb = os.path.getsize(dst) / (1024.0 * 1024.0)
        except Exception:
            _mb = 0.0
        _gw, _gh = (frames[0].size if frames else (0, 0))
        _tag = "（视频）" if followed else ""
        if step > 1:
            _tag += "·每%d帧取1" % step
        gif_info = "%d×%d · %d 帧 · %.2f fps%s · %.2f MB" % (_gw, _gh, n, real_fps, _tag, _mb)

        # 体积偏大时给具体建议：GIF 是逐帧独立压缩，体积 ≈ 宽×高×帧数×0.4 字节，很容易几十 MB
        if _mb > 15:
            _fit_w = max(128, int(round(_gw * (10.0 / _mb) ** 0.5 / 8)) * 8)
            print("[SAI] 体积偏大（%.1f MB）：frame_step=2 可降到约 %.1f MB"
                  "（帧数减半、时长不变、还能把 >25fps 的部分去掉）；"
                  "或把 width 降到 %d 左右" % (_mb, _mb / 2.0, _fit_w))

        print("[SAI] GIF %s: %s | %d 帧 | %.2f fps（来自 %s）| 每帧 %d ms"
              % ("已保存" if save else "仅预览", dst, n, real_fps, src, duration))
        return {"ui": ui, "result": (dst, n, prev, gif_info)}


def _video_meta(path):
    """用 cv2 读视频元数据：总帧数 / fps / 宽高 / 时长。"""
    out = {"ok": False, "frames": 0, "fps": 0.0, "width": 0, "height": 0, "duration": 0.0}
    try:
        import cv2
        cap = cv2.VideoCapture(path)
        if not cap.isOpened():
            out["error"] = "打不开视频"
            return out
        out["frames"] = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        out["fps"] = float(cap.get(cv2.CAP_PROP_FPS) or 0)
        out["width"] = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        out["height"] = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        if out["fps"] > 0 and out["frames"] > 0:
            out["duration"] = out["frames"] / out["fps"]
        cap.release()
        out["ok"] = out["frames"] > 0 and out["width"] > 0
    except Exception as e:
        out["error"] = str(e)
    return out


def _list_input_videos():
    """扫 input 目录里的视频，给下拉框用。"""
    try:
        import folder_paths
        d = folder_paths.get_input_directory()
        exts = (".mp4", ".webm", ".mov", ".mkv", ".avi", ".m4v")
        return sorted(f for f in os.listdir(d) if f.lower().endswith(exts))
    except Exception:
        return []


class SAIVideoLoader:
    """视频加载器：二级弹窗选视频，显示总帧数，可裁前后、可缩放（不是裁切）。"""

    @classmethod
    def INPUT_TYPES(cls):
        vids = _list_input_videos()
        return {
            "required": {
                # 不加 video_upload：那个选项会让 ComfyUI 在节点下方再渲染一份
                # comfy-img-preview 预览（就是用户看到的"多出来的视频"）。
                # 选片用我们自己的弹窗，不需要它的上传按钮。
                "video": (vids or [""],),
                # 起始帧（裁掉前面）
                "start_frame": ("INT", {"default": 0, "min": 0, "max": 999999, "step": 1}),
                # 结束帧（裁掉后面）；0 = 到结尾
                "end_frame": ("INT", {"default": 0, "min": 0, "max": 999999, "step": 1}),
                # 输出尺寸；0 = 用原尺寸。keep_aspect 开时按宽自动算高
                "out_w": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 2}),
                "out_h": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 2}),
                # 保持比例：按宽算高（不裁切，只缩放）；关掉就严格拉伸到 out_w×out_h
                "keep_aspect": ("BOOLEAN", {"default": True,
                                            "label_on": "保持比例", "label_off": "拉伸到指定尺寸"}),
                # 每隔几帧取一帧
                "step": ("INT", {"default": 1, "min": 1, "max": 100, "step": 1}),
                # 固定取帧数：>0 时拖裁剪是"整段平移"，始终取这么多帧；0 = 前后自由
                "fixed_len": ("INT", {"default": 0, "min": 0, "max": 9999, "step": 1}),
                # 自定义视频绝对路径（支持其他盘）。填了就优先用它，留空则用上面的 video
                "video_path": ("STRING", {"default": ""}),
            },
        }

    RETURN_TYPES = ("IMAGE", "INT", "VHS_VIDEOINFO")
    RETURN_NAMES = ("图像", "帧数", "视频信息")
    FUNCTION = "run"
    CATEGORY = "SAI"
    DESCRIPTION = ("加载视频为 IMAGE 批次：可裁掉前后帧、可等比缩放（不裁切）、"
                   "输出视频信息供「SAI 图像转 GIF」自动取帧率")

    def run(self, video, start_frame=0, end_frame=0, out_w=0, out_h=0,
            keep_aspect=True, step=1, fixed_len=0, video_path=""):
        import cv2
        import numpy as np
        import torch

        # 自定义绝对路径优先（支持其他盘）
        custom = str(video_path or "").strip()
        if custom:
            path = custom.replace('"', "")
            if not os.path.isfile(path):
                raise RuntimeError("找不到视频：%s" % path)
        else:
            try:
                import folder_paths
                path = folder_paths.get_annotated_filepath(str(video).strip())
            except Exception:
                path = str(video).strip()
            if not os.path.isfile(path):
                raise RuntimeError("找不到视频：%s" % path)

        meta = _video_meta(path)
        if not meta["ok"]:
            raise RuntimeError("读取视频信息失败：%s" % meta.get("error", ""))
        total = int(meta["frames"])
        fps = float(meta["fps"] or 30.0)
        ow, oh = int(meta["width"]), int(meta["height"])

        start = max(0, min(int(start_frame), total - 1))
        end = int(end_frame)
        if end <= 0 or end >= total:
            end = total - 1
        # 固定取帧数：整段平移，长度锁死；到尾部不够就往前挪
        fl = int(fixed_len or 0)
        if fl > 0:
            end = min(start + fl - 1, total - 1)
            if end - start + 1 < fl:
                start = max(0, end - fl + 1)
        if end < start:
            end = start

        # 目标尺寸
        W, H = int(out_w), int(out_h)
        if keep_aspect:
            if W > 0 and H <= 0:
                H = max(2, int(round(oh * W / float(ow))))
            elif H > 0 and W <= 0:
                W = max(2, int(round(ow * H / float(oh))))
            elif W > 0 and H > 0:
                # 两个都给了：以宽为准算高，保持比例（不裁切，只缩放）
                H = max(2, int(round(oh * W / float(ow))))
            else:
                W, H = ow, oh
        else:
            W = W or ow
            H = H or oh
        W = max(2, W - (W % 2))
        H = max(2, H - (H % 2))

        step = max(1, int(step))
        cap = cv2.VideoCapture(path)
        if not cap.isOpened():
            raise RuntimeError("无法打开视频：%s" % path)
        try:
            cap.set(cv2.CAP_PROP_POS_FRAMES, start)
            frames = []
            idx = start
            while idx <= end:
                ok, fr = cap.read()
                if not ok:
                    break
                if (idx - start) % step == 0:
                    if fr.shape[1] != W or fr.shape[0] != H:
                        # INTER_LANCZOS4：缩小时细节保留最好
                        fr = cv2.resize(fr, (W, H), interpolation=cv2.INTER_LANCZOS4)
                    frames.append(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
                idx += 1
        finally:
            cap.release()

        if not frames:
            raise RuntimeError("这段范围里没有取到帧（start=%d end=%d）" % (start, end))

        arr = np.stack(frames).astype(np.float32) / 255.0
        images = torch.from_numpy(arr)

        info = {
            "source_fps": fps,
            "source_frame_count": total,
            "source_duration": meta["duration"],
            "source_width": ow,
            "source_height": oh,
            "loaded_fps": fps / float(step),
            "loaded_frame_count": len(images),
            "loaded_duration": len(images) * step / fps if fps else 0.0,
            "loaded_width": W,
            "loaded_height": H,
        }

        mb = len(images) * H * W * 3 * 4 / (1024.0 * 1024.0)
        print("[SAI] 视频加载: %s | 原 %dx%d %.2ffps 共 %d 帧 | 取 %d~%d 每 %d 帧 | "
              "输出 %dx%d %d 帧 ≈ %.0f MB"
              % (os.path.basename(path), ow, oh, fps, total, start, end, step,
                 W, H, len(images), mb))
        return (images, len(images), info)

    @classmethod
    def IS_CHANGED(cls, video, start_frame=0, end_frame=0, out_w=0, out_h=0,
                   keep_aspect=True, step=1, fixed_len=0, video_path=""):
        try:
            p = str(video_path or "").strip().replace('"', "")
            if not p:
                import folder_paths
                p = folder_paths.get_annotated_filepath(str(video).strip())
            st = os.stat(p)
            return "%s|%d|%d|%d|%d|%d|%d|%d" % (
                p, int(st.st_mtime), int(st.st_size), start_frame, end_frame,
                out_w, out_h, step)
        except Exception:
            return str(video)

    @classmethod
    def VALIDATE_INPUTS(cls, video, video_path=""):
        # 填了自定义路径时，不校验 input 目录里的下拉值
        if str(video_path or "").strip():
            return True
        try:
            import folder_paths
            if not folder_paths.exists_annotated_filepath(str(video).strip()):
                return "找不到视频文件: %s" % video
        except Exception:
            pass
        return True


NODE_CLASS_MAPPINGS = {
    "SAIPromptText": SAIPromptText,
    "SAISize": SAISize,
    "SAISampler": SAISampler,
    "SAIScheduler": SAIScheduler,
    "SAISeed": SAISeed,
    "SAIImageWall": SAIImageWall,
    "SAIImageGrid": SAIImageGrid,
    "SAINegativePrompt": SAINegativePrompt,
    "SAIPreview": SAIPreview,
    "SAIGroupMute": SAIGroupMute,
    "SAIGroupBypass": SAIGroupBypass,
    "SAIPromptSave": SAIPromptSave,
    "SAIWildcardMatrix": SAIWildcardMatrix,
    "SAIWildcardDelete": SAIWildcardDelete,
    "SAIGifPicker": SAIGifPicker,
    "SAIGifWall": SAIGifWall,
    "SAIGifGrid": SAIGifGrid,
    "SAIImagesToGif": SAIImagesToGif,
    "SAIGifPreview": SAIGifPreview,
    "SAIVideoLoader": SAIVideoLoader,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "SAIPromptText": "SAI 提示词",
    "SAISize": "SAI 尺寸",
    "SAISampler": "SAI 采样器",
    "SAIScheduler": "SAI 调度器",
    "SAISeed": "SAI 随机种子",
    "SAIImageWall": "SAI 图片墙",
    "SAIImageGrid": "SAI 拼图",
    "SAINegativePrompt": "SAI 负面提示词",
    "SAIPreview": "SAI 预览",
    "SAIGroupMute": "SAI 组静音（Ctrl+M）",
    "SAIGroupBypass": "SAI 组旁路（Ctrl+B）",
    "SAIPromptSave": "SAI 提示词保存",
    "SAIWildcardMatrix": "SAI 通配符提示词矩阵",
    "SAIWildcardDelete": "SAI 删除提示词行",
    "SAIGifPicker": "SAI GIF 加载器",
    "SAIGifWall": "SAI GIF 图片墙",
    "SAIGifGrid": "SAI GIF 拼图",
    "SAIImagesToGif": "SAI 图像转 GIF",
    "SAIGifPreview": "SAI GIF 预览",
    "SAIVideoLoader": "SAI 视频加载器",
}
