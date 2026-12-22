# 构建与发布指南

普通用户无需阅读本文：直接到 [Releases](https://github.com/LinuxHub-Group/pi-web-markdown/releases) 下载 Windows 发行版本，安装版或免安装版任选其一即可。

## 环境要求

| 用途 | 依赖 |
| --- | --- |
| 浏览器版 / 前端构建 | Node.js ≥ 22.19、npm |
| 桌面版构建（免安装版与安装版） | 上述 Node.js，另需 Rust ≥ 1.90（MSVC 工具链） |
| 安装版打包（NSIS） | Tauri CLI 首次打包时会自动下载 NSIS 工具，无需手工安装 |
| 构建平台 | Windows 10 / 11 x64 |

构建产物均写入 `src-tauri/target/`，已在 `.gitignore` 中忽略，不要提交。

## 浏览器版

```bash
npm install
npm run build
node server.mjs path/to/notes
```

浏览器会自动打开 `http://127.0.0.1:30142`。仓库里的 `sample-notes/` 是一份示例文档，可以直接运行 `node server.mjs sample-notes` 查看效果。也可以用 `pi-md.cmd path/to/notes` 启动。

| 参数 / 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| 位置参数 `folder` 或 `PI_MD_ROOT` | 要阅读的根目录 | 当前目录 |
| `-p, --port <port>` 或 `PI_MD_PORT` | 端口；被占用时自动顺延 | `30142` |
| `-H, --hostname <host>` 或 `PI_MD_HOSTNAME` | 绑定地址 | `127.0.0.1` |
| `--no-open` 或 `PI_MD_NO_OPEN=1` | 不自动打开浏览器 | — |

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
| `tag` | 空 | 发布标签。留空时自动取 `v<package.json 版本>`；填写时必填与版本一致的标签，例如 `v0.0.1`，不一致会直接失败。 |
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

- 仓库中不出现本机用户名、个人目录或绝对路径；提交作者使用中性身份。
- 没有把 `dist/`、`node_modules/`、`src-tauri/target/`、`src-tauri/resources/`、`src-tauri/gen/`、`release/` 或 exe 纳入提交。
- `README.md` 的截图来自示例文档，不含个人信息。
- 版本号与标签一致，`git status` 干净。
