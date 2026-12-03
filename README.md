# ToolJet for Dopame OS

在 Dopame OS 里运行 ToolJet Community Edition。工作区、可视化编辑器、查询、内置数据库和发布页面都来自原项目。这个包面向 Linux x86_64。

## 原项目

ToolJet CE 固定在 `v4.0.9-lts`，提交为 `1e72a29cc98fde832628eb7a69ef297d69078372`。上游代码由 ToolJet 及其贡献者以 GNU AGPL v3 授权。可运行 `git submodule update --init --depth 1 upstream` 获取对应源码。 [上游源码](https://github.com/ToolJet/ToolJet/tree/1e72a29cc98fde832628eb7a69ef297d69078372) · [许可证](LICENSE) · [第三方声明](licenses/ToolJet-THIRD-PARTY-NOTICES)

## 改了什么

- 让 Bun 运行原版 NestJS 服务端、TypeORM 迁移和数据源插件。编辑器和发布页面使用同一版本的 React 构建产物。构建脚本从官方 CE 镜像中读取锁定哈希的发布层，逐层校验并应用补丁。 [镜像锁定清单](scripts/tooljet-image.lock.json) · [打包脚本](scripts/prepare-tooljet.py)
- 把 HTTP、Redis 和 PostgREST 的连接接到应用专属套接字。第一次启动时，从包内解压服务文件、创建本机密钥和数据库，再执行上游迁移。后续启动复用同一份数据。示例数据库只在首次初始化时导入。 [运行时补丁](patches/ce_runtime.py) · [服务启动](src/services.mjs) · [应用入口](server.ts)
- 把数据源驱动改为用到时加载。发行包省去需要另外授权的 IBM DB2、SAP HANA 客户端，以及 Pyodide 的可选科学计算包。核心流程使用内置的 ToolJet Database。 [驱动补丁](patches/ce_runtime.py)
- 将原版预览和发布链接接入 Dopame 的多窗口接口，并在工作区首页增加“打开已发布应用”。窗口共用应用级后端，编辑器和发布页从应用根目录加载脚本和样式。 [窗口适配](web/dopame-window.js) · [应用配置](acde.config.jsonc)

## 服务

| 随包服务 | 版本 | 用途与连接 |
| --- | --- | --- |
| ToolJet CE | 4.0.9 CE LTS | Bun 启动 NestJS。页面向同源路径发请求，应用网关为 `3000.sock`，上游服务为 `tooljet.sock`。 |
| PostgreSQL | 16.16 | 保存工作区元数据、内置表和示例数据，使用 `.s.PGSQL.5432` 和 SCRAM 密码认证。 |
| Redis | 7.2.17 | 缓存和任务队列使用 `redis.sock`，启用密码和 AOF。 |
| PostgREST | 12.2.0 | 内置表的读写使用 `postgrest.sock`，请求沿用 ToolJet 的工作区角色和 JWT。 |

套接字位于 `$ACDE_APP_SOCKETS`，数据库、密钥和缓存位于 `$ACDE_APP_DATA`。三个原生服务都由应用启动，首次运行也从包内取文件。构建机使用 Bun 1.4.5、Python 3.10 或更新版本、Node.js、curl、GNU make、C 编译器、tar 和 acdev 1.2.3。

在 Linux x86_64 的仓库根目录执行以下命令。第一次安装构建依赖时会下载并校验固定的上游发行文件，之后可复用 `.build/cache`。

```sh
bun install --frozen-lockfile
bun run test
acdev check --platform linux
acdev build
python3 scripts/check-package.py
acdev dev
```

## 核心功能怎么验

1. **创建管理员和工作区。** 在全新安装的首屏填写姓名、邮箱和密码，点 **Sign up**。输入工作区名称并点 **Continue**，进入第一个应用的编辑器。重新登录后可以从该工作区打开同一个应用。
2. **拖组件搭表单。** 打开 **Components**，从 Rocket 2.0 组件库把 **Form** 和 **Data Table** 拖到画布上。将表单的一个文本字段命名为 `message`。重新打开编辑器，可以看到已经保存的两个组件。
3. **写入内置表并查到记录。** 在工作区侧栏的 **Database** 点 **Create new table**，建表 `workshop_submissions`，保留自增主键 `id`，添加 `varchar` 列 `message`。在编辑器新建两个 **ToolJet Database** 查询，分别命名为 `saveSubmission` 和 `listSubmissions`。前者用 **Create row** 把 `message` 绑定到 `{{components.form1.data.message}}`，后者用 **List rows** 读同一张表。让表单的 **On submit** 运行写入查询，查询成功后运行读取查询。表格的 **Data** 绑定到 `{{queries.listSubmissions.data || []}}`，并在页面加载时运行读取查询。打开 **Preview**，填写一个唯一值后提交。表格显示带有自增 ID 的新行，刷新 **Database** 页面也能查到。
4. **发布后在另一窗口使用。** 在版本菜单中发布当前版本，复制发布链接。回到工作区首页，点 **打开已发布应用**，粘贴链接并打开。保留原窗口，在发布窗口提交另一个唯一值。刷新原工作区中的数据库表，可以查到第二条记录。第一次验证时保持两个窗口登录同一工作区。 [赛事清单](https://0x00.community/zh-CN/events/star-hunter/projects/#sh-006)

2026 年 12 月 4 日在 Linux 上用 Chromium 实测。通过界面创建了管理员、工作区和数据库表，拖入两个组件，通过 ToolJet 自身的 API 绑定查询和事件并发布。预览表单和单独打开的发布页面各写入一行。刷新原数据库窗口后，两条记录的 ID 分别为 1 和 2。 [发布页面](verification/browser-published.png) · [数据库记录](verification/browser-database.png)

## 新功能

工作区首页的“打开已发布应用”按钮接受本机 ToolJet 的发布链接。启动器会新建一个 ToolJet 窗口并将路径交给它，两个窗口共享后端。可用上面第四步复验。 [新窗口请求](acde.config.jsonc) · [页面处理](web/dopame-window.js)

## 总管

注册和工作区表单使用上游的按钮与输入框。“打开已发布应用”提供有名称的按钮、带标签的输入框和状态提示。应用声明了供自身窗口使用的 `open-published` 请求。本次提交的验收入口是页面操作。 [配置](acde.config.jsonc)

## AI 工具

使用 OpenAI Codex 辅助核对上游与赛事规则、编写迁移补丁和执行验证。使用 Playwright 检查真实 ToolJet 界面，使用 acdev 检查和打包。 [官方认领回执](https://github.com/0x00-Migration/enroll/issues/195#issuecomment-7384318833)
