# 构建与发布指南

普通用户无需阅读本文：直接到 [Releases](https://github.com/LinuxHub-Group/pi-web-markdown/releases) 下载 Windows 发行版本，安装版或免安装版任选其一即可。

## 环境要求

| 用途 | 依赖 |
| --- | --- |
| 前端构建 | Node.js ≥ 22.19、npm |
| 浏览器版 / API 回归 | 上述前端工具，另需 Rust ≥ 1.90 和 Cargo；不需要 Tauri 或 WebView |
| 桌面版构建（免安装版与安装版） | 上述工具，Rust 使用 Windows MSVC 工具链 |
| 安装版打包（NSIS） | Tauri CLI 首次打包时会自动下载 NSIS 工具，无需手工安装 |
| 桌面构建平台 | Windows 10 / 11 x64 |

前端产物写入 `dist/`；浏览器服务和桌面构建默认分别写入 `server-core/target/` 和 `src-tauri/target/`。这些目录已忽略，不要提交。共享 Rust 服务使用 `server-core/Cargo.lock`；桌面版将它作为路径依赖，使用 `src-tauri/Cargo.lock`。修改依赖时同步更新、检查两份锁文件。

## 浏览器版

```bash
npm ci
npm run build
node server.mjs sample-notes
```

`node server.mjs`、`npm start --` 和 Windows 的 `pi-md.cmd` 都是启动入口，可把 `sample-notes` 换成笔记目录。启动器用 `cargo build --locked` 检查并构建 `pi-md-server`，然后启动它，默认自动打开 `http://127.0.0.1:30142`。首次运行可能需要下载依赖。浏览器服务运行时从仓库的 `dist/` 读取界面，改前端后重新执行 `npm run build`。文件处理、HTTP 和 SSE 均由与桌面版相同的 Rust 库提供。

也可以在仓库根目录直接运行独立服务（不自动打开浏览器）：

```bash
cargo run --locked --manifest-path server-core/Cargo.toml -- sample-notes --port 0 --no-open
```

用终端中 `[pi-md] open` 后的实际地址访问，`Ctrl+C` 停止。`node server.mjs --help` 查看参数；命令行优先于对应环境变量，目录相对启动时的工作目录解析。

| 参数 / 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| 位置参数 `folder` 或 `PI_MD_ROOT` | 要阅读的根目录 | 当前目录 |
| `-p, --port <port>` 或 `PI_MD_PORT` | `0` 由系统分配端口；指定端口被占用时最多顺延 20 次 | `30142` |
| `-H, --hostname <host>` 或 `PI_MD_HOSTNAME` | 仅限回环地址，如 `127.0.0.1`、`localhost`、`::1`；不接受 `0.0.0.0` | `127.0.0.1` |
| `--no-open` 或 `PI_MD_NO_OPEN=1` | 不自动打开浏览器 | — |
| `PI_MD_CONTROL_TOKEN` | 可选的浏览器服务换根令牌；未设置或为空时禁止 HTTP 换根 | — |

只为受信任的本机控制程序设置随机令牌。浏览器服务的 `POST /api/root` 接受 JSON `{"root":"目录"}`，要求 `x-pi-md-token` 与令牌一致；切换后只授权新根，断开旧 SSE。桌面版没有该路由，由宿主切换目录并为独立打开的文件授权。令牌不是其他 API 的身份验证机制，勿将服务暴露到网络。

### 验证与迁移对照

先构建前端，再运行 `npm run test:api`（默认 `node`，即浏览器宿主）和 `PI_MD_TEST_BACKEND=rust npm run test:api`（模拟桌面宿主）。两种模式都直接运行共享 crate 的构建产物，不启动浏览器或桌面窗口。每轮只构建一次，默认使用并清理系统临时目录；指定 `CARGO_TARGET_DIR` 可跨轮复用，测试不会删除这个缓存。每例在临时目录设置独立的 `PI_MD_DATA_DIR`。

```bash
cargo test --locked --manifest-path server-core/Cargo.toml
cargo metadata --locked --manifest-path src-tauri/Cargo.toml --format-version 1
```

旧 Node 服务只作迁移对照，当前入口不提供绕过新保存检查的回退模式。可用 `git show 2d75df0:server.mjs` 查看原实现。如需重现旧行为，在独立检出（`git worktree add --detach ../pi-md-baseline 2d75df0`）中执行 `npm ci`、`npm run build` 和 `node server.mjs sample-notes --no-open`。旧版会无条件写入，**仅使用临时样例，不要指向真实笔记**。

## 桌面版（Windows）

### 免安装版

```bash
npm install
npm run pack:desktop
```

产物：`src-tauri/target/release/pi-web-markdown.exe`（单个 exe，UI 在构建时通过 `include_dir!` 嵌入，运行时不依赖 Node.js）。只拷贝这一个 exe 就能在别的 Windows 电脑上直接运行。

### 安装版（NSIS）

```bash
npm install
npm run pack:installer
```

产物：`src-tauri/target/release/bundle/nsis/Pi Web MarkDown_<version>_x64-setup.exe`。

`pack:installer` 等价于 `node scripts/build-tauri.mjs --bundles nsis`，会同时产出免安装版 exe 与安装包。安装包默认按当前用户安装（`bundle.windows.nsis.installMode` 未显式配置时使用 Tauri 默认值），无需管理员权限。

### 构建脚本做了什么

`scripts/build-tauri.mjs` 依次执行：`vite build` → `scripts/stage-tauri.mjs`（把 `dist/` 复制到 `src-tauri/resources/dist/` 供编译期嵌入）→ `tauri build`。

- 默认模式追加 `--no-bundle`，只产出免安装版 exe。
- 带 `--bundles nsis` 时不加 `--no-bundle`，额外生成安装包。
- 两种模式都通过 `CARGO_ENCODED_RUSTFLAGS` 注入 `--remap-path-prefix`，把构建机的用户目录、Cargo 缓存路径与仓库路径从二进制中抹掉，避免泄露本机路径。请保持两种模式使用同一套 rustflags，以便第二次打包复用已编译的 exe。

## 通过 GitHub Actions 手动构建与发布

工作流文件：`.github/workflows/release.yml`，名称为 **Build & Release Desktop**，仅支持 `workflow_dispatch` 手动触发。

操作路径：仓库的 **Actions** → **Build & Release Desktop** → **Run workflow**。

| 输入项 | 默认值 | 说明 |
| --- | --- | --- |
| `tag` | 空 | 发布标签。留空时自动取 `v<package.json 版本>`；填写时必填与版本一致的标签，例如 `v0.0.2`，不一致会直接失败。 |
| `publish` | 勾选 | 是否创建 / 更新 GitHub Release。取消勾选则只构建并上传 Artifact，不发布。 |
| `draft` | 不勾选 | 勾选后，新建的 Release 先存为草稿，不立即公开；对已存在的 Release 不生效。 |

工作流不需要配置任何 Secret，使用仓库自带的 `GITHUB_TOKEN`（权限 `contents: write`）。

流程：

1. 校验版本：`package.json`、`package-lock.json`（两处）、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 中的版本必须一致，且标签等于 `v<version>`。
2. 在 `windows-latest` 上执行 `npm ci`、`npx tsc --noEmit`，然后分别构建免安装版与安装版。
3. 打包并上传 Artifact `PiWebMarkDown-win32-x64`。
4. 若 `publish` 为真：Release 不存在则以当前运行提交为起点创建标签与 Release；已存在则用 `gh release upload --clobber` 覆盖同名资产，可安全重跑更新产物。

发布资产：

| 文件 | 说明 |
| --- | --- |
| `PiWebMarkDown.exe` | 免安装版单文件 exe |
| `PiWebMarkDown-<tag>-win32-x64-portable.zip` | 免安装版压缩包（含 `PiWebMarkDown/`、`PiWebMarkDown.exe`、`README.md`、`LICENSE`） |
| `PiWebMarkDown-<tag>-win32-x64-setup.exe` | NSIS 安装版 |

### 发布新版本

1. 统一修改版本号：`package.json`、`package-lock.json`（`version` 与 `packages[""].version`）、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`（根包 `pi-web-markdown`）。
2. 本地检查：`npx tsc --noEmit`；有条件时运行一次 `npm run pack:desktop` 与 `npm run pack:installer`。
3. 提交并推送 `main`。
4. 在 GitHub Actions 手动运行 **Build & Release Desktop**，`tag` 可留空。若希望标签固定在某个提交上，也可以先手动 `git tag -a v<version> -m "Pi Web MarkDown v<version>" && git push origin v<version>` 再运行工作流。
5. 运行结束后在 Releases 页核对三个资产是否齐全。

> 工作流创建的标签与 Release 使用 `GITHUB_TOKEN` 身份，不会触发其他工作流。

## 发布前检查清单

- 仓库中不出现本机用户名、个人目录或绝对路径；按[开发约定](DEVELOPMENT.md#提交版本与发布)核对 GitHub 用户名和账号提供的 `noreply` 邮箱。
- 没有把 `dist/`、`node_modules/`、`server-core/target/`、`src-tauri/target/`、`src-tauri/resources/`、`src-tauri/gen/`、`release/` 或 exe 纳入提交。
- `README.md` 的截图来自示例文档，不含个人信息。
- 版本号与标签一致，`git status` 干净。
