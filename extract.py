"""SAI 提示词提取

从 PNG/JPEG 内嵌的元数据里还原：
- 正向 / 负向提示词（按节点输出索引区分「英文提示词」与「中文描述」）
- 参数汇总（模型 / 编码器 / VAE / LoRA / 采样）
- 素材清单（CharDB / PoseWear 的 id、标签、是否随机）

设计要点：ComfyUI 的 PNG 只记控件值，不记随机抽中的值，
所以 random=true 的节点只能标注「随机」，无法还原实际素材。
"""

import os
import re
import json

_HERE = os.path.dirname(os.path.abspath(__file__))
_CUSTOM = os.path.dirname(_HERE)   # custom_nodes 目录

# ---------------------------------------------------------------- 本地素材库

_CDB = None
_PW = {}


def _load_chardb():
    global _CDB
    if _CDB is not None:
        return _CDB
    _CDB = {}
    p = os.path.join(_CUSTOM, "comfyui-chardb", "chardb.json")
    if os.path.exists(p):
        try:
            with open(p, "r", encoding="utf-8") as f:
                d = json.load(f)
            for it in d.get("items") or []:
                _CDB[str(it.get("id"))] = it
        except Exception:
            pass
    return _CDB


def _load_pw():
    """加载 posewear 两个包的数据，返回 {source: {id: item}}"""
    if _PW:
        return _PW
    for pkg in ("comfyui-posewear", "comfyui-posewear-extras"):
        ddir = os.path.join(_CUSTOM, pkg, "data")
        if not os.path.isdir(ddir):
            continue
        for fn in os.listdir(ddir):
            if not fn.endswith(".json"):
                continue
            src = fn[:-5]
            try:
                with open(os.path.join(ddir, fn), "r", encoding="utf-8") as f:
                    d = json.load(f)
            except Exception:
                continue
            items = d if isinstance(d, list) else (d.get("items") or [])
            bucket = _PW.setdefault(src, {})
            for it in items:
                bucket[str(it.get("id"))] = it
    return _PW


def _chardb_item(iid):
    db = _load_chardb()
    it = db.get(str(iid))
    if not it and "-" in str(iid):
        it = db.get(str(iid).split("-")[0])
    return it


def _pw_item(source, iid):
    src = str(source or "").split("｜")[0].strip()
    return (_load_pw().get(src) or {}).get(str(iid))


# ---------------------------------------------------------------- 节点解析

def _is_link(v):
    return (isinstance(v, list) and len(v) == 2
            and isinstance(v[0], (str, int)) and isinstance(v[1], int)
            and not isinstance(v[0], bool))


def _as_text(v):
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    if isinstance(v, (int, float)):
        return str(v)
    return ""


TEXT_NODES = {
    "CLIPTextEncode", "CLIPTextEncodeSDXL", "TextEncodeQwenImage21",
    "TextEncodeMOSSImageEdit", "DF_Text_Box", "AUSBOSS_NODES_Text",
    "CR Text", "Text Multiline", "TTN text", "String Literal",
    "Textbox", "Text Box", "easy string", "PJ_Text",
    "SAIPromptText",          # 本包的提示词节点
    "SAINegativePrompt",      # 本包的负面提示词节点
}

# 文本节点里可能出现的字段名：各插件大小写不统一
# （Derfuw 的 DF_Text_Box 用大写 Text，之前只认小写 text，所以接了上游也读不到）
TEXT_KEYS = ("text_in", "text", "Text", "TEXT", "prompt", "Prompt",
             "string", "String", "value", "Value", "f_string", "content", "Content")

PASS_NODES = {
    "GoohaiDisplayAny", "Reroute", "ShowText|pysssss",
    "Show any [Crystools]", "easy showAnything",
}


class Resolver:
    def __init__(self, prompt, mode="full"):
        self.p = prompt or {}
        self.mode = mode          # full = 按实际输出；en = 只取英文提示词
        self.warnings = []

    def node(self, nid):
        return self.p.get(str(nid)) or {}

    def title(self, nid):
        return (self.node(nid).get("_meta") or {}).get("title", "")

    # ---------- 递归解析某个节点的某个输出 ----------
    def resolve(self, nid, out_idx=0, depth=0):
        if depth > 16:
            return ""
        n = self.node(nid)
        if not n:
            return ""
        ct = n.get("class_type", "")
        ins = n.get("inputs") or {}
        idx = int(out_idx or 0)

        # 1) 纯文本节点
        if ct in TEXT_NODES:
            # 优先看可连线的文本输入（SAI 提示词的 text_in），再退到普通控件。
            # 关键：上游解析不出来时要继续看本节点的字段，不能直接 return ""。
            for key in TEXT_KEYS:
                v = ins.get(key)
                if _is_link(v):
                    t = self.resolve(v[0], v[1], depth + 1)
                    if t.strip():
                        return t
                    continue
                if isinstance(v, str) and v.strip():
                    return v
            # 兜底：有些节点用非常规字段名，取第一个非空字符串
            for v in ins.values():
                if isinstance(v, str) and v.strip() and len(v.strip()) > 1:
                    return v
            return ""

        # 2) 动态文本拼接
        if ct == "PJTextCombine":
            try:
                n_lines = int(ins.get("合并行数") or ins.get("count") or 4)
            except Exception:
                n_lines = 4
            sep = _as_text(ins.get("连接分隔符") or ins.get("separator") or ", ")
            parts = []
            for i in range(1, n_lines + 1):
                v = ins.get(f"文本_{i}") or ins.get(f"text_{i}")
                if _is_link(v):
                    t = self.resolve(v[0], v[1], depth + 1)
                else:
                    t = _as_text(v)
                if t.strip():
                    parts.append(t.strip())
            return sep.join(parts)

        # 3) 字符串格式化
        if ct == "StringFormat":
            fmt = _as_text(ins.get("f_string"))
            if not fmt:
                return ""
            for key in list(ins.keys()):
                if key.startswith("values."):
                    letter = key.split(".", 1)[1]
                    v = ins[key]
                    val = self.resolve(v[0], v[1], depth + 1) if _is_link(v) else _as_text(v)
                    fmt = fmt.replace("{" + letter + "}", val)
            return fmt

        # 4) 条件分支 / 透传
        if ct == "ComfySwitchNode":
            for key in ("on_true", "on_false"):
                v = ins.get(key)
                if _is_link(v):
                    t = self.resolve(v[0], v[1], depth + 1)
                    if t.strip():
                        return t
            return ""

        if ct in PASS_NODES or ct.startswith("GoohaiDisplay"):
            for key in ("Any", "any", "input", "text", "string", "STRING"):
                v = ins.get(key)
                if _is_link(v):
                    return self.resolve(v[0], v[1], depth + 1)
                if isinstance(v, str) and v.strip():
                    return v
            # 有些展示节点把值放在其它键里
            for v in ins.values():
                if _is_link(v):
                    t = self.resolve(v[0], v[1], depth + 1)
                    if t.strip():
                        return t
            return ""

        # 5) CharDB 素材库
        if ct == "CharDBLibrary":
            iid = ins.get("item_id", "")
            if _is_link(iid):
                iid = self.resolve(iid[0], iid[1], depth + 1)
            it = _chardb_item(iid)
            if not it:
                if iid:
                    self.warnings.append(f"CharDB 找不到素材 {iid}")
                return ""
            if idx == 1:
                return str(iid)
            if idx == 2:
                return f"{it.get('cat','')}：{it.get('jp','')}".strip("：")
            tags = str(it.get("tags") or "")
            # 英文模式直接返回；完整模式也一样（CharDB 没有中文 tag 输出）
            return tags

        # 6) PoseWear 素材库
        if ct in ("PoseWearExtras", "PoseWearLibrary"):
            source = ins.get("source", "")
            iid = ins.get("item_id", "")
            angle = ins.get("angle", "")
            if _is_link(iid):
                iid = self.resolve(iid[0], iid[1], depth + 1)
            if bool(ins.get("random")):
                self.warnings.append(f"{ct} 开了随机，元数据只有控件值 {iid}（实际素材未记录）")
            it = _pw_item(source, iid)
            if not it:
                if iid:
                    self.warnings.append(f"PoseWear 找不到素材 {iid}")
                return ""
            if idx == 1:
                return str(iid)
            if idx == 2:
                # 描述：中文
                sub = str(it.get("line") or it.get("sub") or "").strip()
                zh = str(it.get("zh") or "").strip().rstrip("。.，,；;")
                parts = [q for q in (zh, sub) if q]
                d = "，".join(parts)
                ang = self._angle_zh(it, angle)
                return f"{d} · {ang}" if ang else d
            # 提示词：英文
            parts = []
            if it.get("en"):
                parts.append(str(it["en"]))
            if it.get("lineEn"):
                parts.append(str(it["lineEn"]))
            ang = self._angle_en(it, angle)
            if ang:
                parts.append(ang)
            return ", ".join(p for p in parts if p)

        # 4) 未知节点兜底：名字像文本 / 拼接类的，把它的字符串输入拼起来
        low = ct.lower()
        if any(k in low for k in ("text", "string", "join", "concat", "combine",
                                  "merge", "link", "connect", "连接", "拼接", "合并")):
            parts = []
            for key, v in ins.items():
                if key in ("clip", "model", "vae", "conditioning"):
                    continue
                if _is_link(v):
                    t = self.resolve(v[0], v[1], depth + 1)
                elif isinstance(v, str):
                    t = v
                else:
                    continue
                if t and t.strip():
                    parts.append(t.strip())
            if parts:
                sep = ins.get("separator")
                if sep is None:
                    sep = ins.get("分隔符")
                if sep is None:
                    sep = ins.get("sep")
                if sep is None:
                    sep = ", "
                return _as_text(sep).join(parts)

        return ""

    @staticmethod
    def _angle_pick(item, angle):
        angles = item.get("angles") or []
        if not angles:
            return None
        for a in angles:
            if a.get("zh") == angle:
                return a
        return angles[0]

    def _angle_zh(self, item, angle):
        a = self._angle_pick(item, angle)
        return str(a.get("zh") or "") if a else ""

    def _angle_en(self, item, angle):
        a = self._angle_pick(item, angle)
        return str(a.get("en") or "") if a else ""


# ---------------------------------------------------------------- 主节点

class SAIPromptExtract:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "metadata": ("STRING", {"default": "", "multiline": True}),
            },
            "optional": {
                "lang": (["完整（含中文描述）", "只英文提示词"], {"default": "完整（含中文描述）"}),
            },
        }

    RETURN_TYPES = ("STRING", "STRING", "STRING", "STRING", "INT")
    RETURN_NAMES = ("正向提示词", "负向提示词", "参数汇总", "素材清单", "seed")
    FUNCTION = "extract"
    CATEGORY = "SAI"
    DESCRIPTION = "从图片元数据还原提示词与参数（支持 PJTextCombine / CharDB / PoseWear / rgthree LoRA）"

    def extract(self, metadata="", lang="完整（含中文描述）"):
        raw = str(metadata or "").strip()
        if not raw:
            return ("", "", "", "没有元数据（这张图可能不是 ComfyUI 生成的）", 0)

        try:
            meta = json.loads(raw)
        except Exception:
            return ("", "", "", "元数据不是合法 JSON", 0)

        # 兼容 {"prompt": {...}} 与直接传 prompt
        prompt = meta.get("prompt") if isinstance(meta, dict) and "prompt" in meta else meta
        if not isinstance(prompt, dict):
            return ("", "", "", "元数据里没有 prompt 结构", 0)
        # prompt 可能是字符串
        if isinstance(prompt, str):
            try:
                prompt = json.loads(prompt)
            except Exception:
                return ("", "", "", "prompt 字段不是 JSON", 0)

        mode = "en" if str(lang).startswith("只英文") else "full"
        r = Resolver(prompt, mode)

        # ---- 定位采样器 ----
        sampler_id = None
        for nid, n in prompt.items():
            if n.get("class_type") in ("KSampler", "KSamplerAdvanced"):
                sampler_id = nid
                break

        pos_text = neg_text = ""
        src_note = ""
        if sampler_id:
            ins = prompt[sampler_id].get("inputs") or {}
            pv, nv = ins.get("positive"), ins.get("negative")
            if _is_link(pv):
                pos_text = r.resolve(pv[0], pv[1])
                src_note = f"{pv[0]} (输出 {pv[1]}) → {r.title(pv[0])}"
            if _is_link(nv):
                neg_text = r.resolve(nv[0], nv[1])

        # 兜底：没有采样器时，找标题含 positive / negative 的编码节点
        if not pos_text.strip():
            for nid, n in prompt.items():
                t = ((n.get("_meta") or {}).get("title") or "").lower()
                if "positive" in t or "正面" in t:
                    pos_text = r.resolve(nid, 0)
                    src_note = f"{nid}（按标题匹配）"
                    break
        if not neg_text.strip():
            for nid, n in prompt.items():
                t = ((n.get("_meta") or {}).get("title") or "").lower()
                if "negative" in t or "负面" in t:
                    neg_text = r.resolve(nid, 0)
                    break

        summary = self._summary(prompt)
        assets = self._assets(prompt)
        seed_val = self._find_seed(prompt)

        return (pos_text.strip(), neg_text.strip(), summary, assets, seed_val)

    # ---------- seed ----------
    @classmethod
    def _find_seed(cls, prompt):
        """从 KSampler 取 seed（顺着 Seed 节点的链接解析成纯数字）。"""
        for n in prompt.values():
            if n.get("class_type") in ("KSampler", "KSamplerAdvanced"):
                ins = n.get("inputs") or {}
                v = ins.get("seed", ins.get("noise_seed"))
                cv = cls._const(prompt, v)
                try:
                    return int(cv)
                except Exception:
                    return 0
        return 0

    # ---------- 参数汇总 ----------
    @staticmethod
    def _const(prompt, v, depth=0):
        """顺着链接找常量值（Seed / Integer / Primitive 等简单节点）。"""
        if not _is_link(v):
            return v
        if depth > 6:
            return None
        n = prompt.get(str(v[0])) or {}
        ins = n.get("inputs") or {}
        for k in ("seed", "value", "int", "number", "float", "text", "string"):
            if k in ins and not _is_link(ins[k]):
                return ins[k]
        return None

    @classmethod
    def _summary(cls, prompt):
        rows = []

        def first(ct, key):
            for n in prompt.values():
                if n.get("class_type") == ct:
                    v = (n.get("inputs") or {}).get(key)
                    if isinstance(v, str) and v:
                        return v
            return ""

        def first_any(cts, keys):
            for ct in cts:
                for key in keys:
                    v = first(ct, key)
                    if v:
                        return v
            return ""

        unet = first_any(("UNETLoader",), ("unet_name",))
        ckpt = first_any(("CheckpointLoaderSimple",), ("ckpt_name",))
        clip = first_any(("CLIPLoader", "MOSSImageCLIPLoader"), ("clip_name",))
        ctype = first("CLIPLoader", "type")
        if clip and not ctype:
            ctype = "MOSS"
        vae = first("VAELoader", "vae_name")

        if unet:
            wd = first("UNETLoader", "weight_dtype")
            rows.append(f"底模: {unet}" + (f" ({wd})" if wd else ""))
        if ckpt:
            rows.append(f"底模: {ckpt}")
        if clip:
            rows.append(f"编码器: {clip}" + (f" [{ctype}]" if ctype else ""))
        if vae:
            rows.append(f"VAE: {vae}")

        # LoRA：rgthree 与普通（只列开启的，关闭的折叠）
        loras = []
        off_count = [0]
        for n in prompt.values():
            ct = n.get("class_type", "")
            ins = n.get("inputs") or {}
            if ct in ("LoraLoader", "LoraLoaderModelOnly"):
                name = ins.get("lora_name")
                if isinstance(name, str) and name:
                    loras.append(f"{os.path.basename(name)} ({ins.get('strength_model')})")
            if ct == "Power Lora Loader (rgthree)":
                for k, v in ins.items():
                    if k.startswith("lora_") and isinstance(v, dict) and v.get("lora"):
                        if not v.get("on"):
                            off_count[0] += 1
                            continue
                        loras.append(f"{os.path.basename(str(v['lora']))} ({v.get('strength')})")
        if loras:
            # 多个 rgthree 加载器可能重复开同一个 LoRA，按名去重保留最后一条
            seen = {}
            for x in loras:
                seen[x.split(" (")[0]] = x
            loras = list(seen.values())

        if loras or off_count[0]:
            line = "LoRA(开): " + (" / ".join(loras) if loras else "无")
            if off_count[0]:
                line += f"（另有 {off_count[0]} 个关闭）"
            rows.append(line)

        # 采样
        for n in prompt.values():
            if n.get("class_type") in ("KSampler", "KSamplerAdvanced"):
                i = n.get("inputs") or {}
                seed = i.get("seed", i.get("noise_seed"))
                if _is_link(seed):
                    cv = cls._const(prompt, seed)
                    seed = cv if cv is not None else f"←节点 {seed[0]}"
                bits = []
                if seed is not None:
                    bits.append(f"seed {seed}")
                for k in ("steps", "cfg", "sampler_name", "scheduler", "denoise"):
                    v = i.get(k)
                    if _is_link(v):
                        cv = cls._const(prompt, v)
                        bits.append(f"{k} {cv}" if cv is not None else f"{k} ←节点 {v[0]}")
                    elif v is not None:
                        bits.append(f"{k} {v}")
                if bits:
                    rows.append("采样: " + " / ".join(bits))
                break

        # 画布：优先顺着 KSampler 实际用的 latent 往上找，而不是随便抓一个 EmptyLatentImage
        canvas_row = None
        for n in prompt.values():
            if n.get("class_type") not in ("KSampler", "KSamplerAdvanced"):
                continue
            lat = (n.get("inputs") or {}).get("latent_image")
            if not _is_link(lat):
                continue
            src = prompt.get(str(lat[0])) or {}
            si = src.get("inputs") or {}
            ct = src.get("class_type", "")

            # 上游是自定义尺寸节点（SAI 尺寸 / Primitive 之类）：直接读它的 width/height
            if "width" in si and "height" in si:
                w = cls._const(prompt, si.get("width"))
                h = cls._const(prompt, si.get("height"))
                if w is not None and h is not None:
                    bs = cls._const(prompt, si.get("batch_size"))
                    extra = f" batch {bs}" if bs not in (None, 1, "1") else ""
                    canvas_row = f"画布: {w}×{h}{extra}"

            # 上游是标准空 latent
            elif ct in ("EmptyLatentImage", "EmptyFlux2LatentImage", "EmptySD3LatentImage"):
                w, h = si.get("width"), si.get("height")
                linked = w if _is_link(w) else (h if _is_link(h) else None)
                if linked is not None:
                    up = prompt.get(str(linked[0])) or {}
                    ui = up.get("inputs") or {}
                    if up.get("class_type") == "ResolutionSelector":
                        canvas_row = (f"画布: {ui.get('aspect_ratio','')} · {ui.get('megapixels','')} MP"
                                      f" · {ui.get('multiple','')} 对齐")
                    else:
                        # 上游是自定义尺寸节点（SAI 尺寸 / Primitive 之类），自己带 width/height
                        uw = cls._const(prompt, ui.get("width"))
                        uh = cls._const(prompt, ui.get("height"))
                        if uw is not None and uh is not None:
                            canvas_row = f"画布: {uw}×{uh}"
                        else:
                            cv = cls._const(prompt, linked)
                            canvas_row = f"画布: {cv}" if cv is not None else f"画布: ←节点 {linked[0]}"
                elif w and h:
                    bs = si.get("batch_size")
                    canvas_row = f"画布: {w}×{h}" + (f" batch {bs}" if bs and bs != 1 else "")
            if canvas_row:
                break

        # 找不到就走老路：随便挑一个空 latent
        if not canvas_row:
            for n in prompt.values():
                if n.get("class_type") in ("EmptyLatentImage", "EmptyFlux2LatentImage", "EmptySD3LatentImage"):
                    i = n.get("inputs") or {}
                    w, h = i.get("width"), i.get("height")
                    linked = w if _is_link(w) else (h if _is_link(h) else None)
                    if linked is not None:
                        up = prompt.get(str(linked[0])) or {}
                        ui = up.get("inputs") or {}
                        uw = cls._const(prompt, ui.get("width"))
                        uh = cls._const(prompt, ui.get("height"))
                        if uw is not None and uh is not None:
                            canvas_row = f"画布: {uw}×{uh}"
                        else:
                            cv = cls._const(prompt, linked)
                            canvas_row = f"画布: {cv}" if cv is not None else f"画布: ←节点 {linked[0]}"
                    elif w and h:
                        canvas_row = f"画布: {w}×{h}"
                    break

        if canvas_row:
            rows.append(canvas_row)

        return "\n".join(rows)

    # ---------- 素材清单 ----------
    @staticmethod
    def _assets(prompt):
        rows = []
        for nid, n in prompt.items():
            ct = n.get("class_type", "")
            ins = n.get("inputs") or {}
            title = (n.get("_meta") or {}).get("title", "") or ct

            if ct == "CharDBLibrary":
                iid = ins.get("item_id", "")
                it = _chardb_item(iid)
                tag = f"{it.get('cat')}：{it.get('jp')}" if it else "未找到"
                rnd = " [随机]" if ins.get("random") else ""
                rows.append(f"CharDB  {iid}{rnd}  {tag}")

            elif ct in ("PoseWearExtras", "PoseWearLibrary"):
                source = str(ins.get("source", "")).split("｜")[0]
                iid = ins.get("item_id", "")
                it = _pw_item(source, iid)
                tag = f"{it.get('cat','')} · {it.get('zh','')}" if it else "未找到"
                rnd = " [随机，实际值未记录]" if ins.get("random") else ""
                sel = str(ins.get("angle", ""))
                it2 = _pw_item(source, iid)
                act = Resolver._angle_pick(it2, sel) if it2 else None
                act_zh = str((act or {}).get("zh") or "")
                ang = f"{sel}→{act_zh}" if sel and act_zh and sel != act_zh else (act_zh or sel)
                rows.append(f"PoseWear {source}/{iid}{rnd}  {tag}  视角 {ang}")

            elif ct == "LoadImage":
                rows.append(f"输入图  {ins.get('image','')}")

        return "\n".join(rows)


NODE_CLASS_MAPPINGS = {"SAIPromptExtract": SAIPromptExtract}
NODE_DISPLAY_NAME_MAPPINGS = {"SAIPromptExtract": "SAI 提示词提取（元数据 → 提示词）"}
