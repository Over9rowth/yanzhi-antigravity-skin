# 砚纸研习 · YanZhi Study (Antigravity 独立护眼全栈皮肤)

一套**完全独立、零第三方依赖、纯 MIT 协议开源**的 Google Antigravity 护眼双模皮肤、字体排版、中文界面汉化与本地实时性能指标工具。

---

## 📸 效果预览

### ☀️ 晨光竹纸（浅色主题）
![YanZhi 晨光竹纸浅色主题](docs/screenshots/yanzhi-light.png)

### 🌙 夜读松烟（深色主题）
![YanZhi 夜读松烟深色主题](docs/screenshots/yanzhi-dark.png)

### 🌌 内嵌星云推理强度滑块 & 档位同步配色
![YanZhi 内嵌星云推理强度滑块](docs/screenshots/yanzhi-effort-slider.png)

---

## ✨ 核心特性

1. **昼夜双护眼调色板（低眩光、柔边界）**
   - **☀️ 晨光竹纸（Day）**：主画布 `#F6F4ED`、侧栏 `#ECE9DF`、卡片/输入区 `#FBF9F4`、深墨炭字 `#252724`（对比度约 `12.5:1`）、聚焦强调色为**松烟青绿 `#3D6B52`**。
   - **🌙 夜读松烟（Night）**：主画布 `#1B1D1A`、侧栏 `#151714`、卡片 `#232622`、羊皮暖白字 `#DDD9CE`（对比度约 `10.8:1`）、聚焦强调色为**浅翠松烟 `#6CA584`**。

2. **规范的中西文四层字体匹配与 KaTeX 公式保护**
   - **UI 控件 / 侧栏 / 输入框**：`Anthropic Sans` + `Noto Sans SC` + `MiSans` + `Segoe UI Variable`
   - **对话正文与长文阅读**（侧栏底部支持一键切换）：
     - **黑体**：`Anthropic Sans` + `Noto Sans SC`（`15.5px` / 行高 `1.72`）
     - **宋体**：`Anthropic Serif` + `Noto Serif SC`（替代 Windows 默认 `SimSun` 宋体）
   - **代码块 / 终端 / 指标**：`Cascadia Mono` + `Anthropic Mono` + `Noto Sans SC`（等宽数字 `tabular-nums`）
   - **KaTeX 数学公式保护**：严格保留 `.katex` 原生数学字体，同时使公式内 `\text{...}` 中文与正文保持一致。

3. **独立本地实时性能指标胶囊（`node:sqlite` + CDP）**
   - 直接只读解析本地 `~/.gemini/antigravity/conversations/<cascadeId>.db` 的 `gen_metadata` 记录，在输入框底部同行实时展示：
     - **生成速度 (`tok/s`)**、**首字耗时 (`TTFT`)**、**上下文水位 (`Ctx / Limit`)**、**本轮输出 (`Out`)**
     - 鼠标悬停显示完整双层统计卡片（含思考 Token、缓存命中率与累计会话输出）。

4. **每日 Token 用量日历热力图看板（v2）**
   - 点击侧栏工具条「用量」或底部遥测胶囊打开 **26 周日历热力图看板**（配色随竹纸/松烟自适应）：
     - 支持**全部 / 净消耗 / 仅输出**三口径切换、全库与近 7/30 天**缓存命中率**统计；
     - **分模型用量拆分**（支持当日 / 近 7 天 / 近 30 天 / 全库）、**每日预算上限**进度条与超支红框标示，以及一键 **导出 CSV**。

5. **独立原创中文界面汉化（适配 Antigravity 44.9.1）**
   - 内置 `1300+` 条原创 UI 词典与常见内置/扩展 Skill 说明翻译及动态时长/轮次规则，采用 `WeakMap` 记录原始英文文本，支持随时关闭或卸载并无损还原；严格隔离代码块、输入区、对话正文与历史标题防误翻。

6. **原生标题栏联动与非侵入式热重载**
   - 仅通过本地 `127.0.0.1` CDP 注入渲染层，**不修改 Antigravity 客户端安装包与 `.asar` 文件**；Windows 下自动同步原生 `titleBarOverlay` 窗口控制按钮深浅色，修改 `config.json` / `src/*` 后 2 秒自动热刷新。

---

## 🚀 一键安装与使用

前置要求：**Node.js `>= 22.0.0`**（推荐 `>= 22.13.0` 以启用内置 `node:sqlite` 实时指标胶囊）。

```bash
git clone https://github.com/Over9rowth/yanzhi-antigravity-skin.git
cd yanzhi-antigravity-skin
node cli.mjs install
node cli.mjs verify
```

### 常用命令

| 命令 | 说明 |
| :--- | :--- |
| `node cli.mjs install` | 安装至 `~/.gemini/yanzhi-skin`，自动开启调试端口与登录自启，并启动守护进程 |
| `node cli.mjs update` | 立即从 GitHub 拉取 `manifest.json` 校验 SHA-256 并热更新（支持 `--check` 仅检查、`--force` 强制同步） |
| `node cli.mjs autoupdate on\|off` | 开启或关闭后台自动静默热更新（默认每 6 小时检查一次，零 GitHub API 限流，自动保留本地偏好） |
| `node cli.mjs verify` | 立即向已打开的 Antigravity 窗口注入并输出实时验收状态 |
| `node cli.mjs doctor` | 检查版本号、更新状态、Node 版本、`node:sqlite`、守护进程状态与 CDP 端口连通性 |
| `node cli.mjs release [patch\|minor\|major]` | 维护者发版辅助：递增版本号并重新计算全部核心文件的 SHA-256 写入 `manifest.json` |
| `node cli.mjs uninstall` | 停用注入并无损还原窗口原貌，同时清理开机自启项 |

---

## 📁 项目结构

```text
yanzhi-antigravity-skin/
├── cli.mjs          # 一键安装、热更新、验证、自检、发版与卸载 CLI
├── config.json      # 开关配置（enabled / mode / font / fontSize / autoUpdate / features）
├── manifest.json    # 发布版本号与全部核心文件 SHA-256 校验清单
├── src/
│   ├── daemon.mjs   # 独立 CDP 守护进程、后台定时静默热更新、node:sqlite 指标解析与热重载
│   ├── updater.mjs  # 零依赖 manifest 拉取、双源回退与 SHA-256 完整性校验引擎
│   ├── runtime.js   # 浏览器端注入引擎（主题、快捷条、指标胶囊、WeakMap 汉化）
│   ├── theme.css    # 晨光竹纸 & 夜读松烟双模护眼样式表
│   └── i18n.json    # 原创中文界面与常见 Skill 说明词典
├── LICENSE          # MIT License
└── README.md
```

---

## 📄 开源协议

本项目全部代码均从零独立编写，采用 [MIT License](LICENSE) 开源。
