# ToolJet for Dopame OS

在 Dopame OS 里运行 ToolJet Community Edition。工作区、可视化编辑器、查询、内置数据库和发布页面都来自原项目。这个包面向 Linux x86_64。

## 原项目

ToolJet CE 固定在 `v4.0.9-lts`，提交为 `1e72a29cc98fde832628eb7a69ef297d69078372`。上游代码由 ToolJet 及其贡献者以 GNU AGPL v3 授权。可运行 `git submodule update --init --depth 1 upstream` 获取对应源码。 [上游源码](https://github.com/ToolJet/ToolJet/tree/1e72a29cc98fde832628eb7a69ef297d69078372) · [许可证](LICENSE) · [第三方声明](licenses/ToolJet-THIRD-PARTY-NOTICES)

## 安装（用户在 Dopame OS 上的操作）

面向最终用户的安装入口是 `acdev install`，包格式为 acdev 的 `.acde` 应用目录（自包含，约 229 MB，内含 ToolJet 后端、前端和三个原生服务）。用户**不需要**手动补依赖、改配置或敲数据库命令；**不要**把未构建的源码目录直接交给 `acdev install`，源码需要先构建成 `.acde`。

1. 在 Dopame OS 中取得本发行包 `tooljet.acde`。
2. 执行 `acdev install /路径/tooljet.acde`。输出应显示 `acdev: installed tooljet-for-dopame in ~/.local/share/acde/packages/tooljet-for-dopame`。
3. 在 Dopame 桌面的 **Apps** 启动器里点 **ToolJet** 图标。首次启动约 2～3 分钟：先解压随包文件、初始化 PostgreSQL 和 Redis，再执行上游数据库迁移，最后出现 ToolJet 的 **Sign up** 页。

> 首次启动期间会显示“正在启动 PostgreSQL 和 Redis”等状态文字，属正常现象；不要重复点击启动图标。

2026-12-05 在 Rancher 的全新 Dopame OS 容器里只按以上三步复验：`acdev install tooljet.acde` 输出 `installed tooljet-for-dopame`，桌面 Dock 点 **ToolJet** 后约 160 秒出现 `Set up your admin account` 页。 [截图](verification/q10/fresh-readme-install.png)

包的构建和自检（仅打包者需要，用户无需执行）：

```sh
bun install --frozen-lockfile
bun run test
acdev check --platform linux
acdev build
python3 scripts/check-package.py
```

`acdev dev --headless` 可作为单窗口快速检查；**发布页和跨窗口读写必须用桌面会话**：`acdev dev /工作目录 /桌面目录 --headless`，其中桌面目录可用 `acdev new <目录> --template desktop --id <id> --label "..." --yes` 创建，再从桌面 Dock 点 **ToolJet** 启动。单独 `standalone` 会话里 `apps.open` 会返回 `501 unsupported`，这是会话类型限制，不是应用缺陷。

## 改了什么（与上游的差异）

- 让 Bun 运行原版 NestJS 服务端、TypeORM 迁移和数据源插件。编辑器和发布页面使用同一版本的 React 构建产物。构建脚本从官方 CE 镜像中读取锁定哈希的发布层，逐层校验并应用补丁。 [镜像锁定清单](scripts/tooljet-image.lock.json) · [打包脚本](scripts/prepare-tooljet.py)
- 把 HTTP、Redis 和 PostgREST 的连接接到应用专属套接字。第一次启动时，从包内解压服务文件、创建本机密钥和数据库，再执行上游迁移。后续启动复用同一份数据。示例数据库只在首次初始化时导入。 [运行时补丁](patches/ce_runtime.py) · [服务启动](src/services.mjs) · [应用入口](server.ts)
- **修正发布链接在浏览器直接打开时白屏的问题。** 上游 NestJS 的 `ServeStaticModule` 只映射 `/`，任何其他路径（如 `/applications/<id>`、`/star-hunter-workshop/database`）都返回 JSON 404，刷新发布页会白屏。构建时给 `server/dist/src/main.js` 加了一段 SPA 回退：对接受 `text/html` 的 `GET`/`HEAD` 请求，若路径不是 `/api` 或 `/assets`，就返回前端 `index.html`。`/api/*` 仍保持原有 JSON 404 行为。 [适配补丁](patches/ce_runtime.py)
- 把数据源驱动改为用到时加载。发行包省去需要另外授权的 IBM DB2、SAP HANA 客户端，以及 Pyodide 的可选科学计算包。核心流程使用内置的 ToolJet Database。 [驱动补丁](patches/ce_runtime.py)
- 将原版预览和发布链接接入 Dopame 的多窗口接口，并在工作区首页增加“打开已发布应用”。窗口共用应用级后端，编辑器和发布页从应用根目录加载脚本、样式和备用图标。 [窗口适配](web/dopame-window.js) · [应用配置](acde.config.jsonc)
- 修正两个在桌面复验中遇到的问题。Dopame 在拖动预览绘制前收到放手事件时，编辑器用该事件的位置将组件对齐到画布网格。数据库模型先导出共享枚举，再载入相互引用的实体，使全新安装能按任一加载顺序执行迁移。 [适配补丁](patches/ce_runtime.py) · [模型加载回归测试](tests/migration-entities.test.mjs)
- 修正启动页的错误分支：原 catch 里的分支永远不成立（状态元素始终存在），网络错误会无限重试；现在连续 3 次失败后显示中文错误并停止轮询。 [启动页](src/startup-page.mjs)
- 新增随包交付的 **企业中心**。它在同一个 Dopame 应用窗口内从 `/dopame-ent/` 提供，复用 ToolJet 的登录 Cookie、工作区成员和角色表；网关按路径把 `/dopame-ent` 转到独立的企业服务，其余请求仍交给原版 ToolJet。企业状态保存在随包 PostgreSQL 的 `dopame_ent` schema，业务行写入真实的 ToolJet Database 表 `purchase_requests`，没有第二套用户系统。 [企业服务](src/enterprise/service.mjs) · [身份校验](src/enterprise/auth.mjs) · [网关路由](src/supervisor.mjs)

## 企业中心：用途与入口

登录 ToolJet 后，在工作区首页右下角点 **Enterprise Console**，即可在同一窗口打开企业中心。页面顶部显示当前 ToolJet 用户、邮箱和角色，提供四个页签：

| 页签 | 用途 | 主要数据 |
| --- | --- | --- |
| 数据模型 | 把 ToolJet Database 表发布为带字段名、类型、筛选条件和共享指标的业务模型；两个应用绑定同一已发布版本；草稿不影响旧绑定，直到显式升级。 | `dopame_ent.models`、`model_versions`、`app_model_bindings` |
| 审批与待办 | 采购申请提交后生成待办；指定审批人批准或退回；申请人查看进度、处理人和时间；审批结果与业务表在同一事务更新，重复点击只记一次。 | `workflow_instances`、`approval_tasks`、`approval_history` |
| 应用依赖 | 读取真实已发布应用版本的数据源、内置表、结构化查询配置；支持资产反查、发布前影响预览、失效引用与“待核对”动态表达式。 | `apps`、`app_versions`、`data_sources`、`data_queries`、`dependency_snapshots` |
| 离线录入 | 提交服务不可达时把记录留在浏览器本地队列，显示“待同步 / 已同步 / 需处理”；恢复后补传，服务端按稳定提交 ID 去重。 | 浏览器 `localStorage`、`dopame_ent.offline_submissions` |

[入口注入](web/dopame-window.js) · [界面](src/enterprise/ui.mjs) · [数据模型](src/enterprise/models.mjs) · [审批流程](src/enterprise/workflow.mjs) · [依赖治理](src/enterprise/deps.mjs) · [离线同步](src/enterprise/offline.mjs)

## 企业中心复验步骤

以下测试使用真实 ToolJet 会话和随包数据库。独立证据与截图见 [企业功能验收记录](verification/enterprise/REPORT.md)。

1. **入口与权限。** 用工作区管理员登录，从工作区首页进入 **Enterprise Console**，确认顶部显示真实用户。再用非管理员账号打开同一入口，确认页面可读但不能创建/发布模型、不能制造失效引用、不能审批他人待办；用不属于该工作区的账号访问时返回 403。
2. **数据模型。** 在“数据模型”选择 `purchase_requests`，创建并发布“采购申请”模型，确认金额单位为 CNY、状态枚举与“已批准金额 = sum(approved_amount)”口径一致。分别在两个已发布应用上绑定该模型，调用统一查询接口，确认两边返回相同字段、指标和 `definitionVersion`。点“新建草稿”后再次查询，确认两个应用仍读已发布版本；点“升级绑定应用”后才切到新版本。
3. **审批流程。** 在“审批与待办”提交一笔采购申请，确认“我的待办”出现任务。完全退出并重新打开应用，确认待办仍可处理。由被指定审批人批准，确认业务表状态、批准金额、审批人和备注同步更新，历史含处理人和时间。另提交一笔并退回，确认状态为 `returned` 且原因可见；对同一待办再次点批准，返回 `duplicate: true`，历史不增加第二条审批记录。
4. **应用依赖。** 在“应用依赖”确认两个应用都列出 `purchase_requests`；在资产反查里点该表，确认能看到两个应用及版本。对其中一个应用保存“已发布快照”，再点“制造新增依赖”“制造待核对引用”“制造失效引用”写入测试查询并保存“草稿快照”；点“发布前影响预览”，核对新增、移除、失效和待核对四组结果，确认报告列出具体应用、版本、查询和引用；另一个应用仍显示原依赖。动态表达式中的 UUID 引用显示为“待核对”。这些按钮写入的是测试元数据，用于复验报告能力，不替代编辑器里的手工改动。
5. **离线录入。** 勾选“模拟提交服务不可达”，录入两条采购记录，确认请求真实收到 503 且界面显示“待同步”。关闭窗口，重新打开企业中心，确认两条记录仍在本地队列。取消勾选并点“同步全部”，确认变为“已同步”，并在 ToolJet Database 中核对两条记录。用同一 `clientSubmissionId` 再次提交，确认服务端返回 `duplicate: true` 且业务表不新增行。

## 服务

| 随包服务 | 版本 | 用途与连接 |
| --- | --- | --- |
| ToolJet CE | 4.0.9 CE LTS | Bun 启动 NestJS。页面向同源路径发请求，应用网关为 `3000.sock`，上游服务为 `tooljet.sock`。 |
| PostgreSQL | 16.16 | 保存工作区元数据、内置表和示例数据，使用 `.s.PGSQL.5432` 和 SCRAM 密码认证。 |
| Redis | 7.2.17 | 缓存和任务队列使用 `redis.sock`，启用密码和 AOF。 |
| PostgREST | 12.2.0 | 内置表的读写使用 `postgrest.sock`，请求沿用 ToolJet 的工作区角色和 JWT。 |

套接字位于 `$ACDE_APP_SOCKETS`，数据库、密钥和缓存位于 `$ACDE_APP_DATA`。三个原生服务都由应用启动，首次运行也从包内取文件。构建机使用 Bun 1.4.5、Python 3.10 或更新版本、Node.js、curl、GNU make、C 编译器、tar 和 acdev 1.2.3。

## 首次启动与四项功能怎么验（界面操作）

以下每一步都是 2026-12-05 在 Rancher 中的 Dopame OS 容器（Ubuntu 24.04 x86_64，普通用户 `tester`，acdev 1.2.3）用界面实测通过的。截图见 [verification/q10](verification/q10)。

### 1. 创建管理员和工作区

在全新安装的首屏填写姓名、邮箱和密码，点 **Sign up**。输入工作区名称（实测用 `Star Hunter Workshop`）并点 **Continue**。若进入 **Sign in**，用刚创建的管理员登录。从工作区的 **My App → Edit** 打开第一个应用。

### 2. 拖组件搭表单（Form 字段）

打开左侧 **Components** 面板，从 Rocket 2.0 组件库把 **Form** 和 **Data Table** 拖到画布上。选中表单，在 Properties 面板检查：

- **Title**：`Contact us`
- **Fields**（JSON 数组）：`name`（text，必填）、`email`（email，必填）、`topic`（select）、`message`（text）
- **Submit button**：`Submit`；**Show reset button** 打开
- **Events → Event #1**：`On submit` → `Run query` → `saveSubmission`

关闭 Properties 面板后重新打开编辑器，两个组件都还在画布上。

### 3. 建表、写入并查到记录（查询与事件绑定）

在工作区侧栏的 **Database** 点 **Create new table**，建表 `workshop_submissions`：保留自增主键 `id`，添加 `varchar` 列 `message`。

在编辑器新建两个 **ToolJet Database** 查询：

- `saveSubmission`：**Create row**，表 `workshop_submissions`，`message` 绑定到 `{{components.form1.data.message}}`；Settings → `Event #1 Query Success` → `Run query` → `listSubmissions`
- `listSubmissions`：**List rows**，同一张表；Settings → 打开 **Run this query on application load**

在表单里填写 Name、Email、Message，点 **Submit**。表单的 On submit 运行 `saveSubmission`，成功后运行 `listSubmissions`，Data Table 随即显示新行。

### 4. Data Table 列配置

选中 Data Table，在 Properties 面板：

- **Data**：`{{queries.listSubmissions.data}}`
- **Columns**：删除默认的 `Column 1`，点 **Add column**，设置名称 `Message`、key `message`
- **Row id field**：`id`
- **Search box / Column sorting / Filter button** 均打开

Data Table 的 `Message` 列会显示表单写入的记录。

### 5. 发布和第二个窗口打开

在编辑器顶部的版本菜单里：

1. 点 **Save version**，填版本名（如 `v1`）和描述，保存。
2. **必须再点版本菜单里的 `Release` 按钮，并在确认框点 `Yes`。** 只保存版本不会设置 `currentVersionId`，此时打开发布页会卡在 Loading 并循环报错（见“已知问题”）。
3. 回到工作区首页，点 **打开已发布应用**，填入发布链接 `/applications/<app-id>`，会在第二个 ToolJet 窗口打开。

在第二个窗口填表单并提交，回到原窗口，重新运行 `listSubmissions`，可以看到第二个窗口写入的记录。

> 说明：组件在画布上重叠时，位于下层的组件按钮会被上层组件遮住而无法点击。拖动画布组件调整位置后即可操作，这与发布页无关。

## 数据不丢（关闭再打开）

实测流程：Round 1 用表单写入记录 `Q10 round-1 record A-001`，把应用名从 `My App` 改成 `Star Hunter Q10 Form`，发布 v1；完全退出 ToolJet（关闭窗口并确认 PostgreSQL/Redis 进程都已结束），再从桌面 Dock 点 **ToolJet** 重新打开。前后逐项一致：

| 项目 | 退出前 | 重开后 |
| --- | --- | --- |
| 工作区 | Star Hunter Workshop | Star Hunter Workshop |
| 应用名（修改的设置） | Star Hunter Q10 Form | Star Hunter Q10 Form |
| 表单组件 | Contact us / name,email,topic,message / Submit | 同左 |
| 查询绑定 | `saveSubmission.message` = `{{components.form1.data.message}}`；`listSubmissions` 打开时运行 | 同左 |
| Data Table 列 | Message / message；Row id field = id | 同左 |
| 已发布版本 | v1 Release，描述 `Q10 round 1 baseline` | 同左 |
| 表单写入记录 | `Q10 round-1 record A-001` | 同左 |

重开后首次进入 Dashboard 约 80 秒（首装约 160～170 秒）。截图：[退出前](verification/q10/r1-before-editor.png) · [重开后](verification/q10/r1-after.png)

## 跑得稳（两轮）

- **Round 1**：创建管理员和工作区 → 拖 Form/Data Table → 建表并写入 `A-001` → 发布 v1 → 修改应用名 → 完全退出重开 → 逐项比对通过。
- **Round 2**：从 v1 创建 v2 草稿，写入 `B-002`，确认新旧两条记录并存；发布 v2（含 `Release` 按钮）；第二个 ToolJet 窗口写入 `C-003`；原窗口重新运行 `listSubmissions` 后看到三条记录。截图：[两条记录](verification/q10/r2-records.png) · [第二个窗口](verification/q10/r2-w2.png) · [原窗口写回确认](verification/q10/r2-w1.png)

稳定性记录：两轮中未出现崩溃、白屏、约 10 秒无响应或后端未处理异常（`UnhandledPromiseRejection`/`uncaughtException` 为 0）。页面错误共 28 次，全部来自「未点 Release 就打开发布页」的失败尝试（见下）和更早一次无效 app id 的尝试；正确发布后打开的窗口页面错误为 0。

## 已知问题

1. **保存版本不等于发布。** 只点 **Save version** 时，`app.currentVersionId` 仍为空，打开发布页会得到 `501 App is not released yet`，前端循环报 `Cannot read properties of undefined (reading 'versionName')` 并卡在 Loading。必须先点版本菜单里的 **Release** 并确认。
2. **第二个窗口只在桌面会话可用。** `apps.open` 在 `standalone` dev 会话里返回 `501 unsupported`，需在 Dopame 桌面会话里从 Dock 启动。
3. **工作区改名没有 CE 界面入口。** ToolJet CE 4.0.9 只有后端 `PATCH /api/organizations`，改名界面属于企业版 Admin Panel。本包的可复查设置使用应用名重命名（Dashboard 应用卡片菜单 → Rename app）。
4. **画布组件重叠会遮挡下层按钮。** 需要拖动组件调整位置后再点击；发布页不受编辑器 Properties 面板遮挡影响。
5. **后台有无害的上游错误日志。** `GET /api/custom-styles/app` 在 CE 版返回 `500 Method not implemented.`，但页面正常渲染、功能不受影响。
6. **测试容器缺少部分字体时中文会显示成方框。** 这是 Dopame OS 镜像的字体问题，不是应用缺陷；安装 `fonts-noto-cjk` 后正常。
7. **企业中心不替换 ToolJet CE 的编辑器。** 模型绑定和统一查询在企业中心完成，编辑器组件的属性面板没有新增模型选择器；已发布应用仍需按原方式创建查询。企业中心提供的是同一套字段与指标定义和版本化读取接口，不是上游编辑器的插件。
8. **审批引擎不是上游 Workflows。** 本包实现的是可恢复的人工待办、历史与业务状态一致性；没有可视化流程编排、定时节点、会签、转签、升级或并行分支。上游 Workflows 功能未包含在本次变更中。
9. **依赖预览基于版本元数据快照。** 它读取 `app_versions` / `data_queries` 中已保存的结构化配置；尚未保存成版本的编辑器草稿无法静态读取。动态表达式中的引用只标记为“待核对”，不会求值或保证解析正确。
10. **依赖测试按钮会写入真实元数据。** “制造新增依赖”“制造待核对引用”“制造失效引用”会向当前所选版本插入查询测试行，方便定位应用、版本和查询；它们不是从生产数据自动发现的变化或故障。复验后如需清理，应由管理员删除名称以 `addedDependencyTest`、`expressionReviewTest`、`brokenReferenceTest` 开头的查询。
11. **离线队列只在当前浏览器配置文件中持久化。** 已实测：表单已打开时提交失败、关窗后重开同一窗口、恢复后同步；未实测：换浏览器配置文件/设备的冷启动、清除浏览器站点数据、Service Worker 后台同步。清除站点存储会丢失尚未补传的记录；服务端去重只在稳定提交 ID 到达服务器后生效。
12. **企业中心使用独立样式与英文按钮。** 它是自包含页面，不依赖外部字体或 CDN；基础容器缺少中文字体时，用户填写的中文内容可能显示为方框。

## 总管

注册和工作区表单使用上游的按钮与输入框。“打开已发布应用”提供有名称的按钮、带标签的输入框和状态提示。应用声明了供自身窗口使用的 `open-published` 请求。本次提交的验收入口是页面操作。 [配置](acde.config.jsonc)

## AI 工具

使用 OpenAI Codex 辅助核对上游与赛事规则、编写迁移补丁和执行验证。使用 Playwright 检查真实 ToolJet 界面，使用 acdev 检查和打包。 [官方认领回执](https://github.com/0x00-Migration/enroll/issues/195#issuecomment-7384318833)
