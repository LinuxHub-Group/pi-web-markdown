# Pi Web MarkDown

把 [agegr/pi-web](https://github.com/agegr/pi-web)（基于 **0.23.0** 版本的 Markdown 预览）单独剥离出来的本地 Markdown 查看器与源码编辑器：保留原有的渲染管线、排版样式和主题设置，去掉智能体、会话、Git、终端等与阅读无关的部分。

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

## 下载使用

到 [Releases](https://github.com/LinuxHub-Group/pi-web-markdown/releases) 下载 Windows 发行版本，任选一种：

| 版本 | 发布文件 | 说明 |
| --- | --- | --- |
| 安装版 | `PiWebMarkDown-v<版本>-win32-x64-setup.exe` | 运行安装向导完成安装，自动创建快捷方式，可从系统正常卸载。 |
| 免安装版 | `PiWebMarkDown.exe` 或 `PiWebMarkDown-v<版本>-win32-x64-portable.zip` | 单个 exe，双击即用；可放在任意目录，也可直接拷贝到别的电脑。 |

- **系统要求**：Windows 10 / 11 x64。
- **打开文件**：支持命令行传目录或单个文件：`PiWebMarkDown.exe D:\notes`、`PiWebMarkDown.exe D:\notes\a.md`；也可以把文件或文件夹拖进窗口。

## 开发

项目由两部分组成：Vite + React 19 + TypeScript 前端（渲染与文件面板），以及 Tauri 2 桌面壳（Rust，内嵌本地文件服务）。构建步骤、版本发布流程与开发约定集中在 `docs/`：

- [构建与发布指南](docs/BUILD.md)
- [开发约定](docs/DEVELOPMENT.md)

## 许可与致谢

- 渲染管线、排版样式、i18n 与设置页来自 [agegr/pi-web](https://github.com/agegr/pi-web)，MIT。
- 文件图标来自 Catppuccin（`public/icons/catppuccin`，MIT，见其中 LICENSE）。
- 等宽字体 Noto Sans Mono 经 `@fontsource/noto-sans-mono` 提供（SIL OFL）。
- 桌面壳基于 Tauri 2、wry、axum、tokio、notify 等开源项目。
- 本项目以 MIT 许可发布，详见 [LICENSE](LICENSE)。
