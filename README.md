# 知记 · 个人知识库

一个跑在自己电脑上的个人知识库，把**待办、笔记、文档**放在一起管理。不需要账号，数据全部留在本地。

## 能做什么

- **待办**：按「今天 / 本周 / 已逾期 / 已完成」筛选，进行中和已完成两栏，清单可自定义
- **笔记**：文件夹分类、标签、Markdown 编辑，按标题或正文搜索
- **知识库**：按分类归档文档，支持 PDF、Word、PPT、Markdown 在线预览
- **全局搜索**：`⌘K` 一次搜索待办、笔记和文档

## 使用

需要 Node.js 24 及以上版本和 pnpm。

```bash
pnpm install
pnpm dev
```

打开 http://127.0.0.1:5173 即可使用。全新启动是空的（各页面都有空状态引导）；想预览演示数据可运行 `pnpm seed`。

生产模式：

```bash
pnpm build
pnpm start      # 访问 http://127.0.0.1:8787
```

其它命令：`pnpm test` 运行测试，`pnpm seed` 灌入演示数据，`pnpm backup` 备份数据。

> 格式预览说明：PDF / DOCX / PPTX / Markdown 全部由内置渲染器处理，无外部依赖；老式二进制 `.doc` / `.ppt` 暂不支持在线预览（给出引导，可下载后用 Office 打开）。

## 数据

所有数据都在 `data/` 目录（一个数据库文件加一个文件目录），整个复制就能迁移或备份。删除该目录后重启可恢复成初始示例数据。

## 技术栈

React + Vite + Tailwind / Hono + SQLite。

## License

[MIT](LICENSE)
