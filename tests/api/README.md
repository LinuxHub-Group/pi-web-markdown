# 共享文件服务回归（M0 / M2 / M3）

项目根目录安装 Node.js ≥ 22.19、Rust ≥ 1.90 和 Cargo，先构建一次前端供独立服务读取。

```sh
npm ci
npm run build
npm run test:api
PI_MD_TEST_BACKEND=rust npm run test:api
```

PowerShell：`$env:PI_MD_TEST_BACKEND='rust'` 后运行 `npm run test:api`，完成后 `Remove-Item Env:PI_MD_TEST_BACKEND`。

`node`（默认）和 `rust` 是为沿用 M0 命令保留的宿主名。前者由 [Node 启动器](../../server.mjs)的构建函数产生独立 Rust 浏览器服务；后者用 [Rust 测试宿主](rust/main.rs) 调用桌面入口、模拟独立文件授权与切库。两者均编译 [server-core](../../server-core/)，不加载窗口。默认临时构建，指定 `CARGO_TARGET_DIR` 可复用缓存；依赖缓存齐备时可设 `CARGO_NET_OFFLINE=true`。

每个测试只向自己启动的回环服务发请求，先核对 `/api/info`，不接受目标 URL 或用户笔记目录。临时目录内复制 `sample-notes/`（忽略符号链接），加入中文、空格和同名路径、附件、只读及库外文件、独立文件目录和第二个库。`PI_MD_DATA_DIR` 也指向临时目录，测试结束一起清理。无法限制只读权限或创建符号链接的平台会跳过相应用例。

## 当前契约

下表路径以 `/api/` 开头，写请求使用 JSON。条目变更请求可携带 `root`，不匹配时 409 `root_changed`。路径相对当前库，桌面端另有明确的独立文件授权。

| 请求 | 关键结果 |
| --- | --- |
| `GET info` / `GET tree` | `root,name`；树另含 `entries`，目录 `children`，文件 `size` |
| `GET file?path=…` | 文本返回 `content` 和原始字节的 `version`；图片、二进制和超过 4 MiB 的文本不带正文；越界 403、不存在 404 |
| `GET search?q=…&root=…` | 按当前根目录扫描磁盘 Markdown；返回 `root,results:[{path,line,snippet}],skipped,truncated`。`root` 只校验不切换；区分大小写、每行一次、最多 200 行 |
| `POST file {path,content,version}` | `ok,size,mtime,version`；缺版本 428，文件变化或删除 409，超限 413，不可编辑 415，归档或替换失败不写原文 |
| `POST save-as {root,path,name,content}` | 仅当前库，同目录新建 Markdown 或 `.txt`；源文件可以已删除，目标存在 409 |
| `GET files/<分段编码路径>?type=read` | SVG 原始字节；Range 206 和 `Content-Range`，不可满足 416 |
| `POST mkdir/create/delete {path}`、`POST rename {path,name}` | 校验名称、根目录保护、仅大小写改名、同名 409。删除是移入回收站，不能归档则不删 |
| `GET recovery` / `POST restore {root,id,name?}` | 返回当前库 `root,entries`；恢复到原目录，不覆盖已有目标，支持另取名称；不能使用别的库的记录 |
| `GET watch` | 先收 `: connected`，再外部写入，等待 `event: change` 的 `data: {"paths":[…]}` 含目标相对路径；换根后旧流结束 |

`POST file` 及 `POST save-as` 可随请求添加 `root` 和 `assets:[{name,data}]`。`data` 为纯 Base64，正文须引用 `assets/<name>`，只允许当前库内 Markdown，最多 32 项 / 16 MiB 解码字节，拒绝链接目录、冒充格式、非法名称和不同内容的同名目标。独立文件启动测试还验证了父目录不能隐式成为全文搜索或附件写入范围。

浏览器 `POST /api/root {root}` 要求 `x-pi-md-token`，切换后不能读旧库。桌面无该路由，由宿主调用 `set_root`，之前的根仍在会话授权列表。独立文件授权允许正文读写，不允许文件树增删改名和另存。

## 已验证范围

Linux 下浏览器宿主 35 项、模拟桌面宿主 36 项通过。包括[搜索契约](contract.test.mjs)、[附件保存与复制整个库后再检索](attachments.test.mjs)。M0 的旧草稿覆盖 TODO 已改成强制断言；还验证并发写、归档失败、同名恢复、历史过期和回收站上限。状态与草稿另见 [documents.test.mjs](../documents.test.mjs)。这些测试不替代 [Windows 实机验收](../../docs/VALIDATION.md)。
