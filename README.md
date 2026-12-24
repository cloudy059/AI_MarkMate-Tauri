# AI阅卷助手 · Tauri 2 版

基于 **Tauri 2 + Vue 3 + TypeScript** 的轻量智能阅卷批改桌面软件。截图识别学生作答，由 AI 按自定义评分标准自动给分、填分、提交，支持分小题拆分给分与双评仲裁，把重复性的阅卷操作交给机器。

当前版本：**2.0.31**（Windows）

> 本仓库是 Electron 版 [AI_MarkMate](https://github.com/cloudy059/AI_MarkMate) 的 Tauri 2 复刻版，体积更轻、常驻侧边栏更省资源。

---

## 界面总览

![AI阅卷助手界面总览](docs/overview.png)

## 使用教程（以豆包为例）

包含软件配置、模型开通、API Key 生成、充值与首次批改全流程：

![AI阅卷助手使用教程](docs/tutorial.png)

---

## 核心特性

### 识别与评分

- **三种评分来源**：云端网络评分（内置豆包/火山方舟、智谱、通义千问、DeepSeek、OpenAI、Kimi、讯飞、腾讯混元、硅基流动等主流厂商，支持任意 OpenAI 协议中转）、本机本地评分（Ollama、LM Studio）、局域网分布式评分（多节点负载均衡与健康检查）
- **三种识别评分工作流**：多模态直评（答题截图直接交视觉模型评分，推荐）、本机 OCR 二次评分、云端 OCR 二次评分
- **AI 一键定位**：自动截屏识别并定位答题区域、分数输入框、提交按钮；识别到多个分数输入框时自动创建分小题并按总分均分，定位框可在屏上拖动移动、拖角调整大小后确认

### 批改模式

| 模式 | 行为 |
|---|---|
| 试改模式 | 每份评分后自动弹出纠错窗口，核对/纠错后确认提交 |
| 无人值守模式 | 评分完成立即提交，全自动连续批改 |
| 双评模式 | 双模型独立评分取平均，分差超阈值转人工仲裁 |

### 纠错与反馈

- 试改模式每份评分后弹出居中独立纠错窗口，核对无误一键提交
- **教师改分**：整题改分或分小题独立修正，小题分自动求和为总分；教师分数只做越界夹取，绝不按步长静默改写
- **详细评分理由**：结合答题识别与小题分自动生成给分明细，支持 Markdown 编辑与实时预览、AI 润色
- **评分标准优化**：提交教师反馈后，AI 流式分析判分差异并给出评分标准优化建议，确认后自动更新当前评分标准

### 富文本编辑与截图

- 题目题干、参考答案、评分标准点击内容区即在屏幕中央打开独立富文本编辑窗口（源码 / 预览模式，Markdown + LaTeX + GFM 实时渲染）
- 支持常用速插、表格、链接、公式、导入本地图片、AI 润色、右键粘贴，**框选截图**可选「AI 识别为文字」或「插入原图」；框选时区域内部完全透明，便于精确选取
- 小尺寸窗口下工具栏下拉浮层自动贴合视口，不会被裁切

### 主题与持久化

- 四套主题：**春野青草 / 松林珊瑚 / 暖阳莓红 / 樱粉晴空**，侧边栏标题栏一键切换，所有窗口同步生效；图标统一为手绘风格
- 简约模式：仅显示状态卡片与开始/暂停/停止按钮，窗口高度随模式联动
- 阅卷历史与答题报告独立窗口，可按评分标准查看本地记录、答题截图与得分明细，支持导出 Markdown
- 按评分标准隔离保存到 `grading-data/standard-<序号>/`，历史、报告、统计与截图统一 **30 天自动清理**

### 稳定性保障

- 翻页检测：截图哈希比对判断页面是否翻页；未翻页倒计时后自动重评，连续未翻页自动暂停
- 空白卷识别：按墨迹占比识别空白卷，照常评分提交并防呆暂停
- 批阅份数限制与实时统计（已批 / 均分 / 用时）

---

## 快速开始

### 下载安装

从 [Releases](https://github.com/cloudy059/AI_MarkMate-Tauri/releases) 下载最新 `AI阅卷助手_x.x.x_x64-setup.exe` 安装即可。

### 配置示例（豆包）

1. 注册并实名认证 [火山方舟控制台](https://console.volcengine.com/ark)
2. 开通模型 `doubao-seed-2-0-mini-260428`，创建 API Key 并充值
3. 打开软件 →「AI 服务商」添加服务商并填入 API Key →「模型与规则」选择该模型与评分模式
4. 「评分标准」填写总分、步长与题干/参考答案/评分标准 →「答题区域」一键定位或手动框选
5. 回到阅卷系统（如智学网）批改界面，选择批改模式并点击「开始批改」

详细图文步骤见上方[使用教程图](#使用教程以豆包为例)。

### 环境要求

- Node.js ≥ 18、npm ≥ 9
- Rust 工具链（[rustup](https://rustup.rs/)，含 MSVC C++ 构建工具）
- Windows 10/11

### 开发调试

```bash
npm install
npm run dev:app
```

### 构建安装包

```bash
npm run typecheck
npm run build:app
```

产物位于 `src-tauri/target/release/bundle/nsis/`，可执行程序为 `src-tauri/target/release/ai-grading-assistant.exe`。

---

## 项目结构

```text
src/
├── views/
│   ├── sidebar/        # 常驻侧边栏（业务逻辑宿主）
│   ├── settings/       # 前期设置：AI 服务商、模型与规则、评分标准、答题区域
│   ├── correction/     # 试改纠错窗口
│   ├── richtext/       # 独立富文本编辑窗口
│   ├── history/        # 阅卷历史独立窗口
│   ├── analysis/       # 答题报告独立窗口
│   └── overlay/        # 全屏标记 / 框选截图层
├── components/         # HandIcon、MarkdownView、RichTextEditor 等
├── core/
│   ├── ai/             # 服务商注册、调用、负载均衡、一键定位
│   ├── grading/        # 批改状态机、提示词构建、评分解析、报告与持久化
│   ├── handlers.ts     # 宿主 RPC 方法注册
│   ├── windows.ts      # 原生窗口管理与截图
│   ├── config.ts       # 配置持久化与跨窗口同步
│   └── theme.ts        # 主题应用与同步
├── styles/             # 主题变量及各窗口样式
└── shared/             # 前后端共享类型与 API 契约
src-tauri/src/lib.rs    # Rust 后端：窗口、屏幕采集、自动化、本地存储与清理
```

## 技术栈

- **Tauri 2** + **Rust**
- **Vue 3** + **TypeScript** + **Vite**
- **markdown-it + KaTeX**（Markdown / LaTeX 渲染）
- **turndown**（可视化编辑转 Markdown）
- **NSIS**（Windows 安装包）

## 数据存储

应用数据目录（`%APPDATA%\com.aigrading.sidebar` 或 Tauri 应用数据目录）：

- `config.json`：服务商、模型规则、评分标准、区域标记等配置
- `grading-data/standard-<序号>/history.json`、`analysis.md`、`stats.json`、`captures/`：按评分标准隔离的历史、报告、统计与答题截图
- `logs/`：运行日志与批改截图存档

以上数据统一 **30 天自动清理**。API Key 仅保存在本机，不会上传。
