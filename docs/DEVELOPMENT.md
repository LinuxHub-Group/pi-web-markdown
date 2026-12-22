# 开发约定

## 项目结构

- `server.mjs`：浏览器版的本地服务（静态资源、文件读写、SSE 文件监听）。
- `src/`：前端（Vite + React 19 + TypeScript）。`App.tsx` 管理侧栏、顶栏与阅读/编辑区；`components/` 放 Markdown 渲染与文件面板；`lib/` 放渲染管线、文件链接、i18n（来自 pi-web）；`styles/` 放主题与排版样式。
- `src-tauri/`：Tauri 2 外壳与内嵌 Rust 服务（`src/server.rs` 提供同样的文件服务，`src-tauri/frontend/` 只是初始占位页，实际界面构建时嵌入）。
- `scripts/`：桌面构建与资源暂存脚本。
- `docs/`：构建指南、开发约定与 README 截图。
- `.github/workflows/release.yml`：手动构建与发布。

## 代码与界面约定

- 使用 TypeScript 严格模式与函数组件，不引入状态管理库或额外的 UI 框架；优先复用现有组件和样式。
- 界面文案集中在 `src/lib/ui-labels.ts`。新增文案键需同时补齐 `zh-CN`、`zh-TW`、`en`、`ko`、`ru` 五种语言。
- 样式集中在 `src/styles/app.css`，优先使用现有主题变量，不写死只适合单一主题的颜色。
- 不做过度的空状态与防御性设计：没有内容就不显示对应区块，不展示「尚未打开…」之类的占位提示。

### 保存与关闭语义（固定交互，不要改动）

- 只有点击保存图标或按 `Ctrl+S` 才会写入磁盘；只有点击 `x` 才会关闭文件。
- 修改过的文件行尾显示 `M`，鼠标悬停时变为保存图标；未修改时不显示 `M`。
- 关闭已修改的文件时，在原 `M` / `x` 位置就地显示「舍弃更改？ 是 否」：
  - `是` 丢弃草稿并关闭，不写盘；
  - `否` 放在原来 `x` 的位置，点击后回到点击 `x` 之前的状态，文件保持打开且草稿保留。
- 关闭未修改的文件直接关闭，不弹提示。
- 关闭文件夹时，其中未修改的文件一并关闭；已修改的文件转入「打开的文件」栏继续保留，草稿不丢。
- 当前文件夹内打开的文件直接显示在文件树对应行；关闭文件夹的 `x` 放在根目录行名称旁。
- 提示显示期间若文件经其他方式变回未修改状态（如保存），提示自动撤掉，不残留到下一次编辑。

### 本地服务与路径安全

- Rust 侧 `ServerState` 只允许访问当前根目录以及已打开独立文件所在目录，其余绝对路径一律拒绝（403）。不要把校验放宽为任意路径。
- 文件读写、文件树、相对资源与 SSE 监听都走同一套根目录校验；新增路由时照此处理。

### 窗口状态

- 窗口尺寸与位置保存在 `%APPDATA%\local.pi.webmarkdown\config.json`，以**逻辑像素**保存并标记 `logical: true`；读取旧配置时按主屏缩放做一次迁移。
- 不要再混用 `inner_size` 返回的物理像素与 `WebviewWindowBuilder` 接受的逻辑像素，也不要重新加回已经被移除的窗口归位函数。

## 构建与产物

- 以下目录/文件由构建生成，已在 `.gitignore` 中忽略，不要提交：`node_modules/`、`dist/`、`src-tauri/target/`、`src-tauri/resources/`、`src-tauri/gen/`、`release/`。
- 免安装版构建：`npm run pack:desktop`，产物留在 `src-tauri/target/release/pi-web-markdown.exe`，不要再把产物复制到 `release/`。
- 安装版构建：`npm run pack:installer`，产物在 `src-tauri/target/release/bundle/nsis/`。
- `scripts/build-tauri.mjs` 通过 `--remap-path-prefix` 清理二进制中的构建机路径；改脚本时保留这一行为，并确保安装版与免安装版复用同一套 rustflags。

## 提交、版本与发布

- 主分支为 `main`，提交信息使用简短英文祈使句，一次提交只做一件事。
- 版本号需同时存在于五处：`package.json`、`package-lock.json`（两处）、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`。发布工作流会校验它们一致，标签必须是 `v<version>`。
- 提交与标签使用中性身份，不把个人姓名、邮箱、本机路径带进仓库。推送前扫描个人用户名、工作区目录名与用户目录绝对路径等字样。
- 手动发布流程与输入项说明见 [BUILD.md](BUILD.md)。

## 验证

- 提交前至少运行 `npx tsc --noEmit`；改动渲染或界面时运行 `npm run build`。
- 桌面端交互改动需实际启动 exe 检查：窗口尺寸在 100% 与 125% 缩放下记住；多标签切换保留草稿；`M` / `x` 与「舍弃更改？」行为；关闭文件夹的归类；筛选框选完文件或文件夹后下拉不自动弹出；第二实例打开文件或目录时复用已有窗口。
