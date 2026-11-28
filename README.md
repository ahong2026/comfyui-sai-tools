# ComfyUI SAI Tools

> 13 个面向中文用户的 ComfyUI 自定义节点：目录看图、提示词管理、一键拼图、按组屏蔽。

![nodes](https://img.shields.io/badge/nodes-13-blue)
![license](https://img.shields.io/badge/license-MIT-green)
![platform](https://img.shields.io/badge/ComfyUI-0.44%2B-orange)

**English**: A set of 13 ComfyUI custom nodes focused on image browsing, prompt management, collage, and group switching. UI and docs are in Chinese.

---

## 安装

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/<你的用户名>/comfyui-sai-tools.git
```

或者下载 zip 解压到 `ComfyUI/custom_nodes/` 下，然后**重启 ComfyUI**，浏览器 `Ctrl+F5`。

无需安装任何 Python 依赖，只用 ComfyUI 自带的 Pillow / numpy / torch。

---

## 节点总览

13 个节点，分四组：**看图 / 提示词 / 出图参数 / 控制**。


### 看图

| 节点 | 干什么 |
|---|---|
| **SAI 图像加载（目录 / 图库）** | 浏览本地目录，节点内预览，上一张/下一张，图库窗口 |
| **SAI 图片墙** | 把 IMAGE 铺成缩略图网格，点格子看原图 |
| **SAI 拼图** | 多张图拼成一张大图，可指定行列、画布尺寸、第几页 |
| **SAI 预览** | 单图预览，点开放大缩小拖拽，保存时自动写入 workflow |

### 控制

| 节点 | 说明 |
|---|---|
| **SAI 组静音（Ctrl+M）** | 列出画布上所有组，关掉哪个组，整组节点静音（等同 Ctrl+M） |
| **SAI 组旁路（Ctrl+B）** | 同上，但用旁路（等同 Ctrl+B），适合被屏蔽组还要往下游透传数据的情况 |

### 提示词

| 节点 | 干什么 |
|---|---|
| **SAI 提示词** | 大文本框，一键贴入 / 复制剪贴板 |
| **SAI 负面提示词** | 和正向分开的负面提示词节点，标题区分，不会接错 |
| **SAI 提示词提取** | 从图片元数据还原提示词和参数 |

### 出图参数

| 节点 | 干什么 |
|---|---|
| **SAI 尺寸** | 宽高 + 批量，直接输出 Latent |
| **SAI 采样器** | 下拉选采样器，直连 KSampler |
| **SAI 调度器** | 下拉选调度器，直连 KSampler |
| **SAI 随机种子** | 每次随机 / 固定，显示上次实际用的种子 |

---

## 手动安装

1. 把整个 `comfyui-sai-tools` 文件夹放到：

   ```
   ...\ComfyUI\custom_nodes\comfyui-sai-tools\
   ```

2. 重启 ComfyUI。

3. 节点菜单搜 **SAI**，分类是 `SAI`。

不需要 `pip install` —— 只用 ComfyUI 自带的 PIL / numpy / torch / aiohttp。

---

## 一、看图

### SAI 图像加载（目录 / 图库）

**输出**：图像、遮罩、文件名、完整路径、元数据

**控件**：`image` 相对路径、`source`（output / input / temp / 自定义目录）、`directory` 绝对路径、`sort`、`recursive`

**四种播放模式**（末尾三个开关）：

| random | sequential | all_files | 行为 |
|---|---|---|---|
| ○ | ○ | ○ | 只跑当前这张 |
| ● | ○ | ○ | 随机抽一张 |
| ○ | ● | ○ | **顺序播放，每点一次运行跳到下一张**（末尾回绕） |
| ○ | ○ | ● | 整个目录排队跑完（适合要过工作流的批处理） |

**节点内**：`◀ 上一张` / `下一张 ▶`，键盘 `←` `→` 也能切；`Ctrl+C` 复制原图、`Ctrl+V` 粘图

**图库窗口**（点 `📂 打开图库`）：

- 左边缩略图墙，右边详情栏（原图 + 尺寸 + 提示词 + seed/steps/cfg/sampler/LoRAs）
- 顶栏：目录切换（选完自动加载）、搜索、日期筛选、排序、模糊开关
- **🕒 本次会话**：这次启动以来跑过的所有图，重启清空
- **清除缩略图缓存**：只删 `.thumbcache`，原图不动
- 右键：查看资产 / 插入工作流 / 下载 / 导出工作流 / 复制任务ID / 删除
- 底栏：**应用到节点**（把提示词、尺寸、seed、采样器、调度器写回画布）、复制提示词、打开文件夹、删除、使用此图片
- 双击 = 使用并关闭窗口；`Esc` = 关窗口

**全屏查看**：滚轮缩放、拖拽平移、双击切 100%、点空白/Esc 关闭。

### SAI 图片墙

接了 `IMAGE` 就把图铺成缩略图网格。

| 控件 | 说明 |
|---|---|
| `save` | 开 = 存 output；关 = 只存 temp（重启没） |
| `thumb_size` | 缩略图大小 |
| `columns` | 每行几张，0 = 自动 |
| `align` | 左对齐 / 居中 |
| `keep` | 保留历史，新图排前面 |
| `clear_count` + `🗑 清除前 N 张` | 从前面剔掉 N 张 |
| `◀ 上一页 / 下一页 ▶` | 翻页（不重叠，末页不满留空） |

- 格子统一按图片比例自适应，竖图无黑边
- 点格子 → 全屏看原图
- **「文件清单」输出**：接到拼图的 `files`，可以拼墙上累积的所有图
- 不接 `images` 也能跑，只输出已有图的清单

### SAI 拼图

把一批图拼成一张大图。

| 控件 | 说明 |
|---|---|
| `width` | 画布宽度 |
| `height` | **填 0 = 按图片比例自动，零黑边** |
| `cols` / `rows` | 几列几行 |
| `prefix` | 文件名前缀 |
| `background` | 黑 / 白 / 透明 |
| `files`（可选输入） | 接图片墙的「文件清单」，拼全部原图 |

原图等比缩放、不裁切、不画文件名，自动存到 output。

---

## 二、提示词

### SAI 提示词

大文本框 + `📋 从剪贴板粘贴` / `📄 复制到剪贴板`。接了 `clip` 输入可以输出 CONDITIONING。

### SAI 提示词提取

把「SAI 图像加载」的 `元数据` 接进来，还原正向/负向提示词、参数、素材清单、seed。

支持 KSampler 参数、模型/CLIP/VAE 文件名、各种 LoRA（含 rgthree 链式）、CharDB / PoseWear 素材。

---

## 三、出图参数

### SAI 尺寸

`width` / `height` / `batch_size`，输出 Latent + 宽 + 高。

> Latent 必须是 8 的倍数，填 1089 会按 1088 跑。

### SAI 采样器 / 调度器

下拉选择，第一个输出直连 KSampler。

> KSampler 上那格是下拉框，要先**右键 → 转为输入**才会出现插口。

### SAI 随机种子

- `🎲 每次随机`（seed 变 -1）/ `🎲 新固定随机` / `♻️ 上次的种子`
- 跑完会显示**这次实际用的种子**，点一下固定
- 之后一直固定，直到再点上面两个按钮

---

## 常见问题

**图库打开是空的？**
先把目录指向真有图片的目录，再点「打开图库」。

**缩略图第一次打开慢？**
第一次生成后缓存到 `.thumbcache\`，之后秒开。

**「删除到回收站」没反应？**
用的是 Windows 回收站 API，Linux / macOS 不可用。

**图片墙的图重启后不见了？**
`save` 关着时存 temp，重启会清空。要保留就打开保存开关。

**拼图有黑边？**
把 `height` 设成 **0**（自动按图片比例），就不会有黑边。

---

## 目录结构

```
comfyui-sai-tools/
├─ __init__.py        图像加载节点 + 后端路由
├─ extract.py         提示词解析
├─ quick_nodes.py     其余 11 个节点
├─ web/
│  ├─ sai.js          画布绘制、快捷键、密码按钮
│  ├─ gallery.html    图库窗口
│  └─ wall.js         图片墙绘制
├─ .thumbcache/       缩略图缓存（自动生成，可删）
└─ .state/            抽签状态（自动生成，可删）
```
