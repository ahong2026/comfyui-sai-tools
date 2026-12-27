"""SAI 皮肤调色：只改脸 / 身体的皮肤颜色，背景、头发、服装不动。

思路（三层蒙版相乘）：
  1. 人像分割（RMBG-1.4 / U2-Net）→ 排除背景
  2. HSL 肤色检测（色相 + 饱和度 + 明度范围，余弦软边）→ 排除衣服、头发、眼睛
  3. 形态学闭运算 + 羽化 → 让脸部蒙版连贯、边缘自然
  可选再接一个外部 MASK（比如精细的人脸/身体分割），进一步收紧范围。

肤色检测算法参考 ComfyUI-Darkroom 的 skin_mask 思路（HSL 余弦软蒙版）。
人像分割复用 ComfyUI-Easy-Use 里那份 BriaRMBG 实现（按文件路径加载，不依赖包结构）。
"""

import os
import importlib.util

import numpy as np
import torch

_HERE = os.path.dirname(os.path.abspath(__file__))
_COMFY = os.path.dirname(os.path.dirname(_HERE))     # custom_nodes/<pkg> -> ComfyUI 根目录


# ---------------------------------------------------------------- 人像分割
_BRIA_MOD = None
_NET = None
_DEV = None


def _bria():
    """按路径加载 BriaRMBG 实现（只依赖 torch / torchvision / numpy）。"""
    global _BRIA_MOD
    if _BRIA_MOD is not None:
        return _BRIA_MOD or None
    try:
        p = os.path.join(_COMFY, "custom_nodes", "ComfyUI-Easy-Use",
                         "py", "modules", "briaai", "rembg.py")
        if not os.path.isfile(p):
            print("[SAI] 未找到人像分割模块，将只用肤色检测:", p)
            _BRIA_MOD = False
            return None
        spec = importlib.util.spec_from_file_location("sai_bria_rmbg", p)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        _BRIA_MOD = m
        return m
    except Exception as e:
        print("[SAI] 人像分割模块加载失败:", e)
        _BRIA_MOD = False
        return None


def _net():
    """加载并缓存 RMBG-1.4（有 GPU 就用 GPU）。"""
    global _NET, _DEV
    if _NET is not None:
        return _NET or None
    m = _bria()
    if not m:
        _NET = False
        return None
    w = os.path.join(_COMFY, "models", "rembg", "RMBG-1.4.pth")
    if not os.path.isfile(w):
        print("[SAI] 找不到人像模型:", w)
        _NET = False
        return None
    try:
        n = m.BriaRMBG()
        n.load_state_dict(torch.load(w, map_location="cpu"))
        n.eval()
        dev = "cpu"
        try:
            import comfy.model_management as mm
            dev = mm.get_torch_device()
            n = n.to(dev)
        except Exception:
            pass
        _DEV = dev
        print("[SAI] 人像模型已加载 ->", dev)
        _NET = n
        return n
    except Exception as e:
        print("[SAI] 人像模型加载失败:", e)
        _NET = False
        return None


def _person_mask(rgb, size=640):
    """返回 (H, W) 的 0~1 人像蒙版；模型不可用时返回 None。"""
    n = _net()
    if n is None:
        return None
    from PIL import Image
    m = _bria()
    h, w = rgb.shape[:2]
    im = Image.fromarray((np.clip(rgb, 0, 1) * 255).round().astype(np.uint8))
    t = m.preprocess_image(im, [size, size]).to(_DEV or "cpu")
    with torch.no_grad():
        r = n(t)
    out = m.postprocess_image(r[0][0].cpu(), [h, w])
    return np.clip(np.asarray(out, dtype=np.float32), 0.0, 1.0)


# ---------------------------------------------------------------- 颜色工具
def _rgb_to_hsl(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = rgb.max(-1)
    mn = rgb.min(-1)
    l = (mx + mn) * 0.5
    d = mx - mn
    s = np.where(d < 1e-9, 0.0, d / (1.0 - np.abs(2.0 * l - 1.0) + 1e-9))
    h = np.zeros_like(l)
    nz = d > 1e-9
    m1 = (mx == r) & nz
    m2 = (mx == g) & nz & ~m1
    m3 = (mx == b) & nz & ~m1 & ~m2
    h[m1] = ((g - b)[m1] / (d[m1] + 1e-9)) % 6.0
    h[m2] = ((b - r)[m2] / (d[m2] + 1e-9) + 2.0)
    h[m3] = ((r - g)[m3] / (d[m3] + 1e-9) + 4.0)
    return (h * 60.0) % 360.0, np.clip(s, 0.0, 1.0), np.clip(l, 0.0, 1.0)


def _hsl_to_rgb(h, s, l):
    hh = (h % 360.0) / 60.0
    c = (1.0 - np.abs(2.0 * l - 1.0)) * s
    x = c * (1.0 - np.abs(hh % 2.0 - 1.0))
    mm = l - c * 0.5
    conds = [hh < 1, hh < 2, hh < 3, hh < 4, hh < 5, np.ones_like(hh, dtype=bool)]
    R = np.select(conds, [c, x, 0.0, 0.0, x, c])
    G = np.select(conds, [x, c, c, x, 0.0, 0.0])
    B = np.select(conds, [0.0, 0.0, x, c, c, x])
    return (np.clip(R + mm, 0, 1), np.clip(G + mm, 0, 1), np.clip(B + mm, 0, 1))


def _skin_mask(h, s, l, hc, hw, smin, smax, lmin, lmax):
    """HSL 软蒙版：色相用余弦衰减，饱和度 / 明度用范围 + 羽化。"""
    diff = np.abs(h - hc)
    diff = np.minimum(diff, 360.0 - diff)
    hue_w = np.where(diff > hw, 0.0,
                     np.clip((1.0 + np.cos(np.pi * diff / max(1e-6, hw))) * 0.5, 0.0, 1.0))
    sat_w = (np.clip((s - smin) / 0.08, 0, 1) * np.clip((smax - s) / 0.08, 0, 1))
    lum_w = (np.clip((l - lmin) / 0.10, 0, 1) * np.clip((lmax - l) / 0.10, 0, 1))
    return np.clip(hue_w * sat_w * lum_w, 0.0, 1.0)


def _refine(m, close_px=7, blur_px=2):
    """形态学闭运算补小洞 + 高斯羽化。没有 cv2 就用 scipy。"""
    a = (np.clip(m, 0, 1) * 255).astype(np.uint8)
    try:
        import cv2
        if close_px and close_px > 0:
            k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_px, close_px))
            a = cv2.morphologyEx(a, cv2.MORPH_CLOSE, k)
            a = cv2.morphologyEx(a, cv2.MORPH_OPEN,
                                 cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
        if blur_px and blur_px > 0:
            a = cv2.GaussianBlur(a, (blur_px * 2 + 1, blur_px * 2 + 1), 0)
    except Exception:
        try:
            from scipy import ndimage
            if close_px and close_px > 0:
                a = ndimage.grey_closing(a, size=(close_px, close_px))
            if blur_px and blur_px > 0:
                a = ndimage.gaussian_filter(a.astype(np.float32), blur_px)
        except Exception:
            pass
    return (a.astype(np.float32) / 255.0).clip(0, 1)


# 肤色预设：(色相中心, 色相宽度, 饱和度下限, 饱和度上限, 明度下限, 明度上限)
_SKIN_BASE = {
    "通用（真人）": (25.0, 45.0, 0.10, 0.85, 0.10, 0.92),
    "动漫/白皙": (20.0, 50.0, 0.07, 0.72, 0.15, 0.95),
    "深色肌肤": (18.0, 50.0, 0.12, 0.95, 0.04, 0.55),
}


class SAISkinTune:
    """只改皮肤颜色的调色节点（背景 / 头发 / 服装不动）。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "use_person_mask": ("BOOLEAN", {
                    "default": True,
                    "label_on": "只改人像区域",
                    "label_off": "全图按肤色"}),
                "skin_preset": (["通用（真人）", "动漫/白皙", "深色肌肤", "自定义"], {
                    "default": "通用（真人）"}),
                "tolerance": ("FLOAT", {
                    "default": 1.0, "min": 0.3, "max": 2.5, "step": 0.05}),
                "hue_shift": ("FLOAT", {
                    "default": -4.0, "min": -60.0, "max": 60.0, "step": 0.5}),
                "saturation": ("FLOAT", {
                    "default": 0.75, "min": 0.0, "max": 2.0, "step": 0.01}),
                "brightness": ("FLOAT", {
                    "default": 1.12, "min": 0.4, "max": 2.0, "step": 0.01}),
                "strength": ("FLOAT", {
                    "default": 0.85, "min": 0.0, "max": 1.0, "step": 0.01}),
                "feather": ("INT", {
                    "default": 2, "min": 0, "max": 20, "step": 1}),
                "cleanup": ("INT", {
                    "default": 7, "min": 0, "max": 21, "step": 2}),
            },
            "optional": {
                # 外部蒙版（人脸/身体分割），与内置蒙版相乘，进一步收紧
                "mask": ("MASK",),
                # 预设选「自定义」时用这两个
                "hue_center": ("FLOAT", {
                    "default": 25.0, "min": 0.0, "max": 360.0, "step": 1.0}),
                "hue_width": ("FLOAT", {
                    "default": 45.0, "min": 5.0, "max": 90.0, "step": 1.0}),
            },
        }

    RETURN_TYPES = ("IMAGE", "MASK")
    RETURN_NAMES = ("图像", "皮肤蒙版")
    FUNCTION = "run"
    CATEGORY = "SAI"
    OUTPUT_NODE = True
    DESCRIPTION = ("只改皮肤颜色：人像分割排除背景 + HSL 肤色检测排除衣服头发，"
                   "再按色相/饱和度/明度调整。「皮肤蒙版」可接预览节点看选区准不准")

    def run(self, image, use_person_mask=True, skin_preset="通用（真人）",
            tolerance=1.0, hue_shift=-4.0, saturation=0.75, brightness=1.12,
            strength=0.85, feather=2, cleanup=7, mask=None,
            hue_center=25.0, hue_width=45.0):
        if image is None:
            return (image, torch.zeros(1, 64, 64))

        arr = image.detach().cpu().numpy() if hasattr(image, "detach") else np.asarray(image)
        if arr.ndim == 3:
            arr = arr[None, ...]
        B, H, W = int(arr.shape[0]), int(arr.shape[1]), int(arr.shape[2])

        # 肤色范围
        if str(skin_preset) == "自定义":
            hc, hw, smin, smax, lmin, lmax = (hue_center, hue_width, 0.05, 0.90, 0.08, 0.95)
        else:
            hc, hw, smin, smax, lmin, lmax = _SKIN_BASE.get(
                str(skin_preset), _SKIN_BASE["通用（真人）"])

        tol = max(0.05, float(tolerance))
        hw = hw * tol
        smid, sspan = (smin + smax) * 0.5, (smax - smin) * 0.5 * tol
        lmid, lspan = (lmin + lmax) * 0.5, (lmax - lmin) * 0.5 * tol
        smin, smax = max(0.0, smid - sspan), min(1.0, smid + sspan)
        lmin, lmax = max(0.0, lmid - lspan), min(1.0, lmid + lspan)

        # 外部蒙版
        ext = None
        if mask is not None:
            try:
                em = mask.detach().cpu().numpy() if hasattr(mask, "detach") else np.asarray(mask)
                if em.ndim == 2:
                    em = em[None, ...]
                ext = em
            except Exception as e:
                print("[SAI] 外部蒙版读取失败:", e)

        out_frames, out_masks = [], []
        person_ok = bool(use_person_mask)
        for i in range(B):
            rgb = np.clip(arr[i].astype(np.float32), 0.0, 1.0)
            h, s, l = _rgb_to_hsl(rgb)

            m = _skin_mask(h, s, l, hc, hw, smin, smax, lmin, lmax)

            if person_ok:
                pm = _person_mask(rgb)
                if pm is None:
                    person_ok = False
                    print("[SAI] 人像模型不可用，本节点退回「全图按肤色」")
                else:
                    m = m * pm

            if ext is not None:
                em_i = ext[i if i < ext.shape[0] else 0]
                if em_i.shape != m.shape:
                    try:
                        import cv2
                        em_i = cv2.resize(em_i.astype(np.float32), (W, H),
                                          interpolation=cv2.INTER_LINEAR)
                    except Exception:
                        from PIL import Image as PILImage
                        em_i = np.asarray(PILImage.fromarray(
                            (em_i * 255).astype(np.uint8)).resize((W, H)),
                            dtype=np.float32) / 255.0
                m = m * np.clip(em_i, 0, 1)

            m = _refine(m, int(cleanup or 0), int(feather or 0))

            # 调色：色相偏移 + 饱和度/明度缩放
            h2 = (h + float(hue_shift)) % 360.0
            s2 = np.clip(s * float(saturation), 0.0, 1.0)
            l2 = np.clip(l * float(brightness), 0.0, 1.0)
            r2, g2, b2 = _hsl_to_rgb(h2, s2, l2)
            new = np.stack([r2, g2, b2], axis=-1)

            a = (m * max(0.0, min(1.0, float(strength))))[..., None]
            out_frames.append(np.clip(rgb * (1.0 - a) + new * a, 0.0, 1.0))
            out_masks.append(m)

        out_img = torch.from_numpy(np.stack(out_frames, axis=0).astype(np.float32))
        out_mask = torch.from_numpy(np.stack(out_masks, axis=0).astype(np.float32))
        cov = float(np.mean(out_masks))
        print("[SAI] 皮肤调色: %d 帧 | 蒙版覆盖率 %.1f%% | 预设 %s | h%+.1f s×%.2f l×%.2f"
              % (B, cov * 100, skin_preset, float(hue_shift), float(saturation), float(brightness)))

        # 预览：把原图 + 蒙版 存到 temp，前端拿去做「拖参数实时预览」
        ui = {}
        try:
            import time as _time
            from PIL import Image as _PILImage
            import folder_paths
            tmp = folder_paths.get_temp_directory()
            os.makedirs(tmp, exist_ok=True)
            tag = "%d" % int(_time.time() * 1000)
            src_p = os.path.join(tmp, "sai_skin_src_%s.png" % tag)
            msk_p = os.path.join(tmp, "sai_skin_msk_%s.png" % tag)
            # 给前端的必须是**调色前的原图**：前端会按当前参数再算一次，
            # 如果这里放结果图，颜色会被叠加两遍（预览比实际输出更白/更黄）。
            _PILImage.fromarray(
                (np.clip(arr[0], 0, 1) * 255).round().astype(np.uint8)).save(src_p)
            _PILImage.fromarray(
                (np.clip(out_masks[0], 0, 1) * 255).round().astype(np.uint8), "L").save(msk_p)
            ui = {"sai_skin_src": [src_p], "sai_skin_msk": [msk_p]}
        except Exception as e:
            print("[SAI] 预览图生成失败:", e)

        return {"ui": ui, "result": (out_img, out_mask)}

    @classmethod
    def IS_CHANGED(cls, image=None, use_person_mask=True, skin_preset="通用（真人）",
                   tolerance=1.0, hue_shift=-4.0, saturation=0.75, brightness=1.12,
                   strength=0.85, feather=2, cleanup=7, mask=None,
                   hue_center=25.0, hue_width=45.0):
        # 参数变了就重算（图片本身由上游决定）
        return "|".join(str(x) for x in (
            use_person_mask, skin_preset, tolerance, hue_shift, saturation,
            brightness, strength, feather, cleanup, hue_center, hue_width))


NODE_CLASS_MAPPINGS = {"SAISkinTune": SAISkinTune}
NODE_DISPLAY_NAME_MAPPINGS = {"SAISkinTune": "SAI 皮肤调色（只改皮肤）"}
