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
            },
            "optional": {
                "images": ("IMAGE",),
                # 接图片墙的「文件清单」，能把墙上累积的全部原图拼进来
                "files": ("STRING", {"default": "", "multiline": True, "forceInput": True}),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("拼图",)
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = "把多张原图按行列拼成一张大图；接「文件清单」可合并图片墙上累积的全部原图"

    def run(self, width, height, cols, rows, prefix="SAI_拼图", background="黑", page=1,
            fit="裁切填满（无边框）", images=None, files=""):
        import numpy as np
        from PIL import Image as PILImage

        W = max(64, int(width))
        c = max(1, int(cols))
        r = max(1, int(rows))
        cellW = max(1, W // c)

        # 图源：优先按「文件清单」读原图（可含图片墙累积的历史图），否则用 IMAGE 输入
        src_paths = []
        raw = str(files or "").strip()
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

        # 先切片：确定这一页实际有几张、要占几行（不足一整行就少画，不留空行）
        per = c * r
        pg = max(1, int(page))
        start_idx = (pg - 1) * per
        n = min(max(0, count - start_idx), per)
        rows_used = max(1, (n + c - 1) // c) if n else 1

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

        # 存到 output（文件名用自定义前缀）
        results = []
        try:
            import folder_paths
            safe = str(prefix or "SAI_拼图").strip() or "SAI_拼图"
            full_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
                safe, folder_paths.get_output_directory(), W, H)
            fname = "%s_%05d_.png" % (filename, counter)
            canvas.save(os.path.join(full_folder, fname), compress_level=4)
            results.append({"filename": fname, "subfolder": subfolder, "type": "output"})
        except Exception as e:
            print("[SAI] 拼图保存失败:", e)

        out = np.array(canvas.convert("RGB")).astype(np.float32) / 255.0
        tensor = torch.from_numpy(out)[None,]
        return {"ui": {"images": results}, "result": (tensor,)}


_LOCK_MAGIC = b"SAIL"
_LOCK_SALT_LEN = 16
_LOCK_CHECK_LEN = 2
_LOCK_HEADER_LEN = len(_LOCK_MAGIC) + _LOCK_SALT_LEN + _LOCK_CHECK_LEN   # 22 字节
_LOCK_ROUNDS = 200_000


def _to_u8(arr):
    """float[0,1] → uint8。必须 round，直接 astype 是截断，会把 123 变成 122，
    破坏最低位（工作流的密文就藏在最低位里）。"""
    import numpy as np
    return np.clip(arr * 255.0, 0, 255).round().astype(np.uint8)


_META_KEYS = ("prompt", "workflow", "parameters", "Description", "Software", "Comment")


def _resolve_out_dir(save_dir):
    """返回 (输出目录绝对路径, 是否在 output 之外)。"""
    import folder_paths
    d = str(save_dir or "").strip()
    if d and (os.path.isabs(d) or (len(d) > 1 and d[1] == ":")):
        return d, True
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
                        pinfo.add_text("workflow", json.dumps(extra_pnginfo["workflow"], ensure_ascii=False))
                    if prompt:
                        pinfo.add_text("prompt", json.dumps(_fix_prompt_seed(prompt), ensure_ascii=False))
                    PILImage.fromarray(u8).save(os.path.join(out_dir, fname),
                                                pnginfo=pinfo, compress_level=4)

                # 2) 预览副本：永远存 temp，节点内靠它显示（output 之外 /view 读不到）
                pf = _next_free(tmp_dir, "SAI_pv", "png")
                PILImage.fromarray(u8).save(os.path.join(tmp_dir, pf), compress_level=1)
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
}
