# ToolJet for Dopame OS

本仓库用于把 ToolJet Community Edition 的应用构建器、内置数据库和已发布应用迁移到 Dopame OS。迁移基于上游 `v4.0.9-lts`，提交为 `1e72a29cc98fde832628eb7a69ef297d69078372`。原项目由 ToolJet 及其贡献者开发，许可证为 GNU AGPL v3。[上游发行版](https://github.com/ToolJet/ToolJet/releases/tag/v4.0.9-lts) · [许可证](LICENSE)

## 取得源码

在仓库根目录运行以下命令，即可按本仓库固定的版本检出社区版源码。

```sh
git submodule update --init --depth 1 upstream
git -C upstream rev-parse HEAD
```

上游的社区版构建入口是 `upstream/docker/ce-production.Dockerfile`。它分别构建 React 前端、NestJS 服务端和数据源插件。本次迁移需要把前端构建产物以及 PostgreSQL、PostgREST 和 Redis 一起交付给 Dopame 应用。

## 核心功能验收

以下是本项目需要在 Dopame OS 中跑通的场景。当前提交固定了上游源码，运行适配和实测仍在进行。

1. 首次启动时创建管理员和工作区，退出后重新登录，能打开刚建的工作区。
2. 新建应用，从组件面板拖入文本输入框、提交按钮和表格，保存后重新打开编辑器，布局仍在。
3. 在内置数据库中新建数据表。用表单提交一个唯一的值，刷新表格后能查到对应记录。
4. 发布应用，在第二个窗口打开发布版本并提交另一个值，回到原窗口刷新后能查到新记录。

[赛事项目清单](https://0x00.community/zh-CN/events/star-hunter/projects/#sh-006) · [官方认领回执](https://github.com/0x00-Migration/enroll/issues/195#issuecomment-7384318833)

## AI 工具

迁移使用 OpenAI Codex 辅助核对上游版本、编写适配和验证步骤。
