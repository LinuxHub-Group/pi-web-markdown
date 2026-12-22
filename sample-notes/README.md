# Pi MD 示例文档

这是用来试手的示例目录，把 `pi-md` 指向你自己的笔记文件夹即可日常使用。

## 排版

正文 14px、行高 1.7、列宽 820px，段落间距只有 8px——**粗体轻微染蓝**而不是死黑，*斜体*退到灰蓝，`行内代码` 只带一层浅浅的内阴影。

> 这一套样式全部来自 **pi-web** 的 `.markdown-body`，原样搬了过来。

### 列表

- 无序项，项间距 3px
- 含 `5~7V` 这样的范围不会被误删
  - 嵌套一层也从容
- 任务列表：

- [x] 搬来 markdown 渲染管线
- [x] 保留设置页第一页
- [ ] 把常用目录固定下来

### 表格

| 项目 | 来源 | 说明 |
| --- | --- | --- |
| Markdown | react-markdown 10 | remark-gfm / math / cjk-friendly |
| 公式 | KaTeX | `$...$` 与 `$$...$$` |
| 图表 | Mermaid / PlantUML | 围栏代码块直接预览 |
| 高亮 | Prism Light | 按语言懒加载 |

## 代码

```ts
interface TreeNode {
  name: string;
  path: string;
  type: "dir" | "file";
}

export function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}
```

```python
def mean(values: list[float]) -> float:
    if not values:
        raise ValueError("empty")
    return sum(values) / len(values)
```

```bash
node server.mjs D:\notes --port 30142
```

## 公式

行内公式：$a^2 + b^2 = c^2$，以及价格 $20 和 $6 不会被当成公式（`remarkCurrencySafeMath` 的功劳）。

$$
\int_0^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

## 图表

```mermaid
flowchart LR
  A[文件夹] --> B[Markdown]
  B --> C{预览 / 源码}
  C -->|预览| D[MarkdownBody 管线]
  C -->|源码| E[CodeBlock]
```

## 链接与图片

- 站外链接：[pi-web 仓库](https://github.com/agegr/pi-web)
- 同目录文档：[语法速查](./cheatsheet.md)
- 图片引用：

![示例图](./assets/demo.svg)
