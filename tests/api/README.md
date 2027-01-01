# 共享文件服务回归（M0 / M2 / M3 / M4）

项目根目录安装 Node.js ≥ 22.19、Rust ≥ 1.90 和 Cargo，先构建一次前端供独立服务读取。

```sh
npm ci
npm run build
npm run test:api
PI_MD_TEST_BACKEND=rust npm run test:api
```

PowerShell：`$env:PI_MD_TEST_BACKEND='rust'` 后运行 `npm run test:api`，完成后 `Remove-Item Env:PI_MD_TEST_BACKEND`。

[跨卷测试](cross-volume.test.mjs)在 Linux 默认使用 `/dev/shm`，不可写或与系统临时目录同卷时跳过。Windows 上先确认 `$env:TEMP` 在 C 盘，另选 D 盘上已存在的可写临时目录，不要使用知识库或日常恢复区。设置后该用例要求两个设备号不同。程序只在其中新建随机子目录，用完清理该子目录。

```powershell
$env:PI_MD_TEST_SECOND_VOLUME = 'D:\Temp'
try { npm run test:api } finally { Remove-Item Env:PI_MD_TEST_SECOND_VOLUME }
```

`node`（默认）和 `rust` 是为沿用 M0 命令保留的宿主名。前者由 [Node 启动器](../../server.mjs)的构建函数产生独立 Rust 浏览器服务；后者用 [Rust 测试宿主](rust/main.rs) 调用桌面入口、模拟独立文件授权与切库。两者均编译 [server-core](../../server-core/)，不加载窗口。默认临时构建，指定 `CARGO_TARGET_DIR` 可复用缓存；依赖缓存齐备时可设 `CARGO_NET_OFFLINE=true`。

每个测试只向自己启动的回环服务发请求，先核对 `/api/info`，不接受目标 URL 或用户笔记目录。临时目录内复制 `sample-notes/`（忽略符号链接），加入中文、空格和同名路径、附件、只读及库外文件、独立文件目录和第二个库。`PI_MD_DATA_DIR` 也指向临时目录，测试结束一起清理。无法限制只读权限或创建符号链接的平台会跳过相应用例。

## 当前契约

下表路径以 `/api/` 开头，写请求使用 JSON。条目变更请求可携带 `root`，不匹配时 409 `root_changed`。路径相对当前库，桌面端另有明确的独立文件授权。

| 请求 | 关键结果 |
| --- | --- |
| `GET info` / `GET tree` | `root,name`；旧树另含 `entries`，目录 `children`，文件 `size`，保留 20,000 项上限 |
| `GET directory?root=…&path=…` | 仅当前显式打开的库，必传预期根目录。`path` 为相对目录（根用空串），返回 `root,entries`，只列直接子项，含 `type,name,path`，先文件后文件夹，自然排序 |
| `GET names?root=…&q=…` | 独立递归名称筛选，目录匹配时保留子树；空查询配合 `first=true` 获取启动候选（零或一个文件）。目录接口拒绝链接、越界和旧库，深度 >128 或超过条目预算时返回 413，不静默截断 |
| `GET file?path=…` | 返回 `editable`，不可编辑时附 `readOnlyReason`（`extension`、`access`、`size`、`encoding`、`binary`、`lineEndings`）。可编辑 `.md` 的 `content` 为无签名 LF 文本，`size` 和 `version` 基于原始字节；图片、二进制和超过 4 MiB 的文本不带正文；越界 403、不存在 404 |
| `GET search?q=…&root=…` | 按当前根目录扫描磁盘 Markdown；返回 `root,results:[{path,line,snippet}],skipped,truncated`。`root` 只校验不切换；区分大小写、每行一次、最多 200 行 |
| `POST file {path,content,version}` | `ok,size,mtime,version`；缺版本 428，文件变化或删除 409，超限 413，不可编辑 415，归档或替换失败不写原文 |
| `POST save-as {root,path,name,content}` | 仅当前库，同目录新建 `.md`；源文件可以已删除，目标存在 409 |
| `GET files/<分段编码路径>?type=read` | SVG 原始字节；Range 206 和 `Content-Range`，不可满足 416 |
| `POST mkdir/create/delete {path}`、`POST rename {path,name}` | 仅新建 `.md` 笔记，文件改名不能跨越 `.md` 边界。根目录受保护，同名 409。删除移入回收站；跨卷提交后清理失败返回 `409 trash_retained` 和 `recoveryId`，容量不足 `500 storage_full` |
| `GET recovery` / `POST restore {root,id,name?}` | 返回当前库 `root,entries,trashLimitBytes,trashLimitEntries`；恢复到原目录，不覆盖已有目标，改名遵循 `.md` 边界；不能使用别的库的记录 |
| `POST purge {root,ids}` | 仅当前显式打开的库，永久删除已确认的回收记录，返回 `ok,removed`。禁止空列表、重复、历史、非法或跨库 ID，不接受全量通配符 |
| `GET watch` | 先收 `: connected`，再外部写入，等待 `event: change` 的 `data: {"paths":[…],"structure":…}` 含相对路径和是否需复核目录的提示；空数组全量核对。换根或接收落后丢消息时结束旧流 |

`POST file` 按已验证的原始字节恢复 UTF-8 BOM、CRLF 或 LF。仅换行或 BOM 被外部改动也必须返回 409。混合换行或孤立 CR 的笔记只读；提交这类正文返回 400。格式还原后超 4 MiB 返回 413，不发布附件。`save-as` 无磁盘基线，保留提交的有效文本格式。

`POST file` 及 `POST save-as` 可随请求添加 `root` 和 `assets:[{name,data}]`。`data` 为纯 Base64，正文须引用 `assets/<name>`，只允许当前库内 `.md`，最多 32 项 / 16 MiB 解码字节，拒绝链接目录、冒充格式、非法名称和不同内容的同名目标。独立文件启动测试还验证了父目录不能隐式成为全文搜索或附件写入范围。

浏览器 `POST /api/root {root}` 要求 `x-pi-md-token`，切换后不能读旧库。桌面无该路由，由宿主调用 `set_root`，之前的根仍在会话授权列表。独立文件授权允许读取和合规 `.md` 正文保存，不允许文件树增删改名和另存。

## 已验证范围

Linux 下浏览器宿主 63 项、模拟桌面宿主 66 项通过。每轮会在独立临时目录创建并清理 20,001 个文件，验证完整列表和末项筛选。包括[权限与搜索契约](contract.test.mjs)、[附件保存与复制整个库后再检索](attachments.test.mjs)、[回收站清理与切库隔离](purge.test.mjs)和真实跨卷往返。M0 的旧草稿覆盖 TODO 已改成强制断言；还验证并发写、归档失败、同名恢复、历史过期和回收站上限。状态与草稿另见 [documents.test.mjs](../documents.test.mjs)。这些测试不替代 [Windows 实机验收](../../docs/VALIDATION.md)。
