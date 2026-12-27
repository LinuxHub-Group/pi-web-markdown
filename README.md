# Pi Web MarkDown

把 [agegr/pi-web](https://github.com/agegr/pi-web)（基于 **0.23.0** 版本的 Markdown 预览）单独剥离出来的本地 Markdown 查看器与源码编辑器：保留原有的渲染管线、排版样式和主题设置，去掉智能体、会话、Git、终端等与阅读无关的部分。

**发展方向：阅读优先，轻量编辑。** 以普通 Markdown 目录作为个人知识库，方便人阅读、记笔记和粘贴资料，也方便外部 AI 工具整理文件。开发中的保存冲突保护以及规划中的截图粘贴和全文搜索见[开发计划](docs/ROADMAP.md)，不属于下方已发布特性。

![预览](docs/screenshots/01-preview.png)

![预览模式](docs/screenshots/03-split.png)

![深色主题](docs/screenshots/04-dark.png)

## 特性

- **Markdown 渲染**：GFM 表格、任务列表、脚注、代码块高亮、KaTeX 数学公式、Mermaid / PlantUML 图表、SVG、Frontmatter 卡片，排版样式沿用 pi-web。
- **三种视图**：`预览`、`源代码`、`预览模式`（左侧预览、右侧直接编辑，改动实时呈现）。
- **文件面板**：类似 VS Code 的「打开的文件」+「文件夹树」。右键文件或文件夹可**新建文件、新建文件夹、重命名、删除**（删除前会弹窗确认）；根目录行右键可**关闭文件夹**。已修改的文件行尾显示 `M`（悬停变保存图标，点击或按 `Ctrl+S` 保存），`x` 关闭；关闭未保存的文件会就地询问「舍弃更改？ 是 否」。关闭文件夹时自动关闭其中未修改的文件，改动过的文件保留在「打开的文件」里。
- **本地阅读**：文档内的相对链接、锚点与相对路径图片直接打开；磁盘上的文件变化会自动刷新当前文档和文件树。
- **外观设置**：14 套主题，界面 / 等宽 / 正文字体、字号、内容宽度，界面支持简体中文、繁體中文、English、한국어、Русский。
- **桌面版**：基于 Tauri 2，文件服务内嵌在 Rust 进程里，提供**安装版**与**免安装版**，单个 exe 开箱即用，无需浏览器或额外运行环境。

## 开发版：粘贴到 Markdown 笔记

以下功能已接入开发源码，未包含在 `v0.0.2` 发行包中。仅在可编辑 Markdown 的源码区（含分栏）生效，不改变手动保存方式。

- `Ctrl+V`：优先使用剪贴板提供的 Markdown 原文，否则将网页标题、列表、链接、代码和简单表格转换为 Markdown。Excel 提供 HTML 表格或显式 TSV 时，首行作为表头。
- `Ctrl+Shift+V`：使用系统纯文本粘贴。只有纯文本时不猜测格式，保留代码缩进和制表符。合并单元格、嵌套表格等无法可靠转换时回退到原生粘贴。
- 转换 HTML 时不下载或插入网页图片。截图粘贴尚未实现。

## 开发版：保存与恢复

- 笔记正文仍只在手动保存时写入。外部程序修改或删除正在编辑的文件后，保留本地草稿并提示冲突；可以查看磁盘文本、复制草稿、在当前库内同级另存，或确认舍弃后重载。
- 顶栏的时钟箭头按钮打开**恢复中心**。异常退出后，用同一浏览器配置、地址和端口重新打开原目录，可找回已备份的草稿。恢复历史版本或回收站条目不会覆盖同名文件。
- 恢复数据是本机副本，不是异地备份。回收站需要与库同卷；跨盘移动失败时保留原件。存储位置、期限、容量和限制见[开发约定](docs/DEVELOPMENT.md)。以上功能不在 `v0.0.2` 发行包中。

## 下载使用

到 [Releases](https://github.com/LinuxHub-Group/pi-web-markdown/releases) 下载 Windows 发行版本，任选一种：

| 版本 | 发布文件 | 说明 |
| --- | --- | --- |
| 安装版 | `PiWebMarkDown-v<版本>-win32-x64-setup.exe` | 运行安装向导完成安装，自动创建快捷方式，可从系统正常卸载。 |
| 免安装版 | `PiWebMarkDown.exe` 或 `PiWebMarkDown-v<版本>-win32-x64-portable.zip` | 单个 exe，双击即用；可放在任意目录，也可直接拷贝到别的电脑。 |

- **系统要求**：Windows 10 / 11 x64。
- **打开文件**：支持命令行传目录或单个文件：`PiWebMarkDown.exe D:\notes`、`PiWebMarkDown.exe D:\notes\a.md`；也可以把文件或文件夹拖进窗口。

## 开发

开发版的桌面和浏览器入口共用 Vite + React 19 + TypeScript 前端与 [Rust 文件服务](server-core/)。桌面版由 Tauri 2 内嵌服务，浏览器版由 `server.mjs` 调用 Cargo 构建并启动独立服务。

- [架构决策：方案 A 的取舍与数据边界](docs/ARCHITECTURE.md)
- [开发计划与验收标准](docs/ROADMAP.md)
- [自动回归、性能样例与 Windows 验收](docs/VALIDATION.md)
- [构建与发布指南](docs/BUILD.md)
- [开发约定](docs/DEVELOPMENT.md)

## 许可与致谢

- 渲染管线、排版样式、i18n 与设置页来自 [agegr/pi-web](https://github.com/agegr/pi-web)，MIT。
- 文件图标来自 Catppuccin（`public/icons/catppuccin`，MIT，见其中 LICENSE）。
- 等宽字体 Noto Sans Mono 经 `@fontsource/noto-sans-mono` 提供（SIL OFL）。
- 桌面壳基于 Tauri 2、wry、axum、tokio、notify 等开源项目。
- 本项目以 MIT 许可发布，详见 [LICENSE](LICENSE)。
