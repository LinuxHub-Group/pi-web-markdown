# M0.1 / M0.2 文件服务回归

在项目根目录执行，使用 Node.js ≥ 22.19 内置测试器。Node 服务启动会检查 `dist/index.html`，从干净检出先构建一次。

```sh
npm ci
npm run build
npm run test:api
PI_MD_TEST_BACKEND=rust npm run test:api
```

PowerShell 切换后端：`$env:PI_MD_TEST_BACKEND='rust'`；恢复默认：`Remove-Item Env:PI_MD_TEST_BACKEND`。也可以直接指定 `tests/api/contract.test.mjs`。后端只接受 `node`（默认）或 `rust`，不接受目标 URL 或用户笔记目录。

Rust 另需项目要求的 Rust/Cargo 工具链。首次构建可能需要下载依赖；缓存完整后可设 `CARGO_NET_OFFLINE=true`。运行器将 `rust/`、原样的 `src-tauri/src/server.rs` 和 `src-tauri/Cargo.lock` 复制到临时目录；Cargo 只更新副本。用项目 `index.html` 满足嵌入资源启动检查，不加载 UI。每轮编译一次，直接调用 `server::start`，不构建 Tauri，不改桌面资源或锁文件。

每例分别创建临时目录和子进程，只请求该进程报告的 `127.0.0.1` 端口，先核对 `/api/info` 根路径。复制 `sample-notes/`（不带符号链接），另建中文和空格路径、同名笔记、相对 SVG、只读文件、未授权库外文件、独立文件目录和第二个库。测试后结束进程、恢复只读副本权限并删除临时目录。权限允许绕过只读标志或无法创建符号链接的平台会单独标记对应测试为跳过。

## 公共契约

路径均以 `/api/` 开头。写请求为 JSON；JSON 错误含 `error`，条目管理错误另含 `code`。

| 请求 | 关键结果 |
| --- | --- |
| `GET info` / `GET tree` | `root,name`；树另含 `entries`，目录 `children`，文件 `size`，路径以 `/` 分隔 |
| `GET file?path=…` | `path,abs,dir,name,size,mtime,language,kind`；Markdown 和文本带 `content`，图片、二进制和超过 4 MiB 的文本不带正文；目录 400、越界 403、不存在 404 |
| `POST file {path,content}` | `ok,size,mtime`；缺正文 400、越界 403、不存在 404、超限 413、非 JSON 或不可编辑类型 415、只读拒写 500 |
| `GET files/<分段编码路径>?type=read` | SVG 类型与原始字节；Range 206 和 `Content-Range`，不可满足 416；越界 403、缺失 404 |
| `POST mkdir/create/delete {path}`、`POST rename {path,name}` | `ok,path,type` 或 `ok,from,to`；400 `invalid_json/invalid_name/invalid_path`、403 `forbidden`、404 `not_found`、409 `exists`、415 `bad_content_type`；验证仅大小写改名和递归删除 |
| `GET watch` | `text/event-stream`；先收 `: connected` 再外部写入，等待 `event: change` 的 `data: {"paths":[…]}` 包含目标相对路径，不依赖事件批次和顺序；换根后旧流结束 |

## 宿主差异

- Node：`POST /api/root {root}` 必须有测试进程生成的 `x-pi-md-token`，缺失返回 403；换根后不能再读旧库。不支持独立文件授权。
- Rust：同一 HTTP 请求返回 404。测试宿主通过标准输入触发 `ServerState::set_root`，旧根仍在会话允许列表中。`allow_dir` 授权的独立目录可读资源、读写正文（根外 `path` 为空），不能在该目录做文件树增删改名。
- 新建时父项是文件：Node 404 `not_found`，Rust 400 `invalid_parent`。绝对路径新建：Node 400 `invalid_name`，Rust 403 `forbidden`。

## 已知风险与验证范围

**外部修改仍可能丢失。** 读取 A、保留草稿 B、外部写 C，不依赖 SSE 提交旧客户端的 `{path,content:B}`。两端均返回 200，磁盘变为 B。测试仅将这一已知结果标为 `TODO`，不要求未来继续覆盖；目标为保留 C 并返回冲突。M2 增加版本契约时应更新请求并移除该豁免。

Linux、Node 26.15.1、Rust 1.99.1：两端各 13 例，12 通过、0 失败、0 跳过、1 TODO。这里只验证实际 HTTP/SSE 服务与模拟宿主调用，不代替 Windows 权限、目录联接、文件占用、Tauri 窗口或浏览器交互验收。
