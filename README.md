# ToolJet for Dopame OS

在 Dopame OS 里运行 ToolJet Community Edition。工作区、可视化编辑器、查询、内置数据库和发布页面都来自原项目。这个包面向 Linux x86_64。

## 原项目

ToolJet CE 固定在 `v4.0.9-lts`，提交为 `1e72a29cc98fde832628eb7a69ef297d69078372`。上游代码由 ToolJet 及其贡献者以 GNU AGPL v3 授权。可运行 `git submodule update --init --depth 1 upstream` 获取对应源码。 [上游源码](https://github.com/ToolJet/ToolJet/tree/1e72a29cc98fde832628eb7a69ef297d69078372) · [许可证](LICENSE) · [第三方声明](licenses/ToolJet-THIRD-PARTY-NOTICES)

## 安装和启动

### 从桌面安装

适用于 Linux x86_64 的 Dopame OS。安装包已包含 ToolJet、PostgreSQL、Redis 和 PostgREST。请使用 Dopame 桌面的 Firefox 下载两个文件。

1. 打开本仓库的构建记录，选择分支为 **main**、状态为绿色的最新一次运行。在页面底部 **Artifacts** 点 **ToolJet-Installer.pyz**，保存到默认的 **下载** 文件夹，保留这个文件名。下载 GitHub Actions 构建产物需要登录 GitHub。 [构建记录](https://github.com/0x00-Migration/app-tooljet-fangjixin/actions/workflows/check.yml?query=branch%3Amain)
2. 右键单击本步骤末尾的启动项链接，选择 **链接另存为 / Save Link As**。在保存窗口按 **Ctrl+L**，输入 `~/.local/share/applications/`。如果这个文件夹尚不存在，先进入 `~/.local/share/`，用 **新建文件夹** 创建并打开 `applications`。以原名 `ToolJet-Install.desktop` 保存。这个位置是当前用户的应用菜单目录。 [安装器启动项](https://raw.githubusercontent.com/0x00-Migration/app-tooljet-fangjixin/refs/heads/main/installer/ToolJet-Install.desktop)
3. 从桌面的 **应用** 打开 **Install ToolJet / 安装 ToolJet**。Firefox 会显示此次构建的完整提交号，核对后点 **安装 ToolJet**。Firefox 首次提示翻译此页时，先点 **Cancel** 关闭翻译提示。等到出现 **ToolJet 已安装** 后，可以删除下载的安装包。更新时使用同一流程。
4. 在 Dopame OS `20261208-2` 上，安装后请先从桌面菜单退出登录，再重新登录，随后从 **应用** 打开 **ToolJet**。首次启动会解包并初始化数据库。请保持窗口打开，直到出现 **Set up your admin account**。在有其他负载的四核虚拟机上，这一步曾超过半小时。创建管理员及工作区的操作见下文。

### 开发者安装与构建

CI 另提供用 acdev 构建的原始应用目录，下载项形如 `package-<提交号>`。解压后，选择包含 `package.json`、`backend` 和 `web` 的目录，运行 `acdev install /实际路径/tooljet.acde` 并保留该目录。Dopame OS `20261208-2` 的默认桌面缺少 ZIP 图形处理程序。 [Dopame 本机安装文档](https://docs.dopame.ai/zh/guide/install/)

构建发行包时运行以下命令。

```sh
bun install --frozen-lockfile
bun run test
acdev check --platform linux
acdev build
python3 scripts/check-package.py
```

开发时可用 `acdev dev --headless` 快速检查单窗口。要检查已发布应用在第二个窗口中的行为，需要 Dopame 桌面会话；可以用 `acdev new <目录> --template desktop --id <id> --label "..." --yes` 建立开发桌面，再用 `acdev dev /工作目录 /桌面目录 --headless` 启动。

## 改了什么（与上游的差异）

- 让 Bun 运行原版 NestJS 服务端、TypeORM 迁移和数据源插件。编辑器和发布页面使用同一版本的 React 构建产物。构建脚本从官方 CE 镜像中读取锁定哈希的发布层，逐层校验并应用补丁。 [镜像锁定清单](scripts/tooljet-image.lock.json) · [打包脚本](scripts/prepare-tooljet.py)
- 把 HTTP、Redis 和 PostgREST 的连接接到应用专属套接字。第一次启动时，从包内解压服务文件、创建本机密钥和数据库，再执行上游迁移。多个窗口共用同一份数据，由一个窗口持有数据库服务。关闭这个窗口时，仍打开的 ToolJet 窗口接手启动服务，期间可等服务就绪再提交。示例数据库只在首次初始化时导入。 [运行时补丁](patches/ce_runtime.py) · [服务启动](src/services.mjs) · [应用入口](server.ts)
- 管理员与工作区初始化在本地保存。包内默认停用 ToolJet 遥测，并在初始化时跳过 ToolJet Hub 的订阅请求。 [运行时补丁](patches/ce_runtime.py)
- **支持直接打开或刷新编辑器和发布链接。** 首次开户完成后在同一个窗口打开默认应用。对 `/my-workspace/apps/<id>`、`/applications/<id>` 等页面的 HTML 请求，从安装目录读取固定的前端入口。API 和静态资源路径仍由各自的处理器响应。 [适配补丁](patches/ce_runtime.py)
- 把数据源驱动改为用到时加载。发行包省去需要另外授权的 IBM DB2、SAP HANA 客户端，以及 Pyodide 的可选科学计算包。核心流程使用内置的 ToolJet Database。 [驱动补丁](patches/ce_runtime.py)
- 将原版预览和发布链接接入 Dopame 的多窗口接口，并在工作区首页增加“打开已发布应用”。同时打开的窗口使用同一份数据库。编辑器和发布页从应用根目录加载脚本、样式和备用图标。 [窗口适配](web/dopame-window.js) · [应用配置](acde.config.jsonc)
- 修正两个在桌面复验中遇到的问题。Dopame 在拖动预览绘制前收到放手事件时，编辑器用该事件的位置将组件对齐到画布网格。数据库模型先导出共享枚举，再载入相互引用的实体，使全新安装能按任一加载顺序执行迁移。 [适配补丁](patches/ce_runtime.py) · [模型加载回归测试](tests/migration-entities.test.mjs)
- 修正启动页的错误分支：原 catch 里的分支永远不成立（状态元素始终存在），网络错误会无限重试；现在连续 3 次失败后显示中文错误并停止轮询。 [启动页](src/startup-page.mjs)
- 新增随包交付的 **企业中心**。它在同一个 Dopame 应用窗口内从 `/dopame-ent/` 提供，复用 ToolJet 的登录 Cookie、工作区成员和角色表；网关按路径把 `/dopame-ent` 转到独立的企业服务，其余请求仍交给原版 ToolJet。企业状态保存在随包 PostgreSQL 的 `dopame_ent` schema，业务行写入真实的 ToolJet Database 表 `purchase_requests`，没有第二套用户系统。 [企业服务](src/enterprise/service.mjs) · [身份校验](src/enterprise/auth.mjs) · [网关路由](src/supervisor.mjs)

## 企业中心

登录 ToolJet 后，在工作区首页右下角选择 **Enterprise Console**。企业中心沿用 ToolJet 的账号、工作区和角色。

| 页签 | 使用方式 |
| --- | --- |
| 数据模型 | 选择内置表，创建并发布模型。可为应用保存模型版本绑定。字段、筛选条件和指标通过模型查询接口读取。 |
| 审批与待办 | 在采购申请中填写编号、金额和审批人。指定审批人可批准或退回自己的待办，申请人可查看状态和历史。采购记录保存在 `purchase_requests` 表中。 |
| 应用依赖 | 查看当前已发布应用引用的数据源和内置表。在编辑器保存候选版本后，可以在这里预览依赖变化和待核对项。 |
| 离线录入 | 在该页签的采购表单保存记录，同一浏览器配置中的队列在关窗后保留。重新连通后选择“同步全部”，并在 `purchase_requests` 表中核对同步结果。 |

[企业中心实现](src/enterprise/)

### 在已发布应用中使用

在 ToolJet 编辑器添加 **Run JavaScript** 查询并将它绑定到组件。发布后，以有该应用访问权限的用户登录并运行查询。

- **读取共享模型。** 在企业中心把已发布模型绑定到应用当前的发布版本。在应用里添加名为 `readModel` 的查询，使用 `return await window.DopameToolJet.readModel('模型 ID')`。表格的 **Table data** 可绑定到 `{{queries.readModel.data?.rows || []}}`。指标值在 `queries.readModel.data.metric.value` 中。应用重新发布后，在企业中心为新版本保存绑定。
- **提交人工审批。** 把表单的提交事件绑定到使用 `return await window.DopameToolJet.submitForApproval(components.form1.data)` 的查询。表单数据应包含 `requestNo`、`amount` 和管理员的 `approverId`，也可包含 `note`、`currency`。指定审批人在企业中心处理待办。
- **离线录入。** 添加页面加载查询 `return await window.DopameToolJet.pendingPurchases()`，首次连通时建立当前账号与应用的队列。表单的提交查询使用 `return await window.DopameToolJet.saveOffline(components.form1.data)`，另加同步按钮运行 `return await window.DopameToolJet.syncOffline()`。配置 `requestNo`、`amount`、可选 `note` 和 `currency` 字段。将查询返回的 `pending`、`synced` 或 `needs_attention` 状态显示在页面上。一个表单应只绑定一条写入路径。

## 服务

| 随包服务 | 版本 | 用途与连接 |
| --- | --- | --- |
| ToolJet CE | 4.0.9 CE LTS | Bun 启动 NestJS。页面向同源路径发请求，应用网关为 `3000.sock`，上游服务为 `tooljet.sock`。 |
| PostgreSQL | 16.16 | 保存工作区元数据、内置表和示例数据，使用 `.s.PGSQL.5432` 和 SCRAM 密码认证。 |
| Redis | 7.2.17 | 缓存和任务队列使用 `redis.sock`，启用密码和 AOF。 |
| PostgREST | 12.2.0 | 内置表的读写使用 `postgrest.sock`，请求沿用 ToolJet 的工作区角色和 JWT。 |

套接字位于 `$ACDE_APP_SOCKETS`，数据库、密钥和缓存位于 `$ACDE_APP_DATA`。三个原生服务都由应用启动，首次运行也从包内取文件。构建机使用 Bun 1.4.5、Python 3.10 或更新版本、Node.js、curl、GNU make、C 编译器、tar 和 acdev 1.2.3。

## 创建和使用表单

### 1. 创建管理员和工作区

在全新安装的首屏填写姓名、邮箱和密码，点 **Sign up**。输入工作区名称并点 **Continue**，默认应用的编辑器会在当前窗口打开。以后可从工作区的 **My App → Edit** 重新进入编辑器。若再次出现 **Sign in**，用刚创建的管理员登录。

### 2. 拖组件搭表单（Form 字段）

打开左侧 **Components** 面板，从 Rocket 2.0 组件库把 **Form** 和 **Data Table** 拖到画布上的不同位置。选中表单，在 Properties 面板检查：

- **Title**：`Contact us`
- **Fields**（JSON 数组）：`name`（text，必填）、`email`（email，必填）、`topic`（select）、`message`（textarea）
- **Submit button**：`Submit`；**Show reset button** 打开

关闭 Properties 面板后重新打开编辑器，两个组件都还在画布上。

### 3. 建表、写入并查到记录（查询与事件绑定）

在工作区侧栏的 **Database** 点 **Create new table**，建表 `workshop_submissions`：保留自增主键 `id`，添加 `varchar` 列 `message`。

在编辑器新建两个 **ToolJet Database** 查询：

- `saveSubmission`：**Create row**，表 `workshop_submissions`，`message` 绑定到 `{{components.form1.data.message}}`；Settings → `Event #1 Query Success` → `Run query` → `listSubmissions`
- `listSubmissions`：**List rows**，同一张表；Settings → 打开 **Run this query on application load**

在表单的 **Events** 添加 **On submit → Run query → saveSubmission**。在表单中填写 Name、Email、Message，点 **Submit**。表单的 On submit 运行 `saveSubmission`，成功后运行 `listSubmissions`，Data Table 随即显示新行。

### 4. Data Table 列配置

选中 Data Table，在 Properties 面板：

- **Table data**：`{{queries.listSubmissions.data}}`
- **Columns**：删除默认的 `Column 1`，点 **Add column**，将 **Column name** 设为 `Message`，**Key (data field)** 设为 `message`
- **Row id field**：`id`
- **Search box / Column sorting / Filter button** 均打开

Data Table 的 `Message` 列会显示表单写入的记录。

### 5. 发布和第二个窗口打开

在编辑器顶部的版本菜单里：

1. 点 **Save version**，填版本名（如 `v1`）和描述，保存。
2. **必须再点版本菜单里的 `Release` 按钮，并在确认框点 `Yes`。** 只保存版本不会设置 `currentVersionId`，此时打开发布页会卡在 Loading 并循环报错（见“已知问题”）。
3. 回到工作区首页，点 **打开已发布应用**，填入发布链接 `/applications/<app-id>`，会在第二个 ToolJet 窗口打开。

在第二个窗口填表单并提交，回到原窗口，重新运行 `listSubmissions`，可以看到第二个窗口写入的记录。

发布页沿用已发布版本的组件位置。如果表格遮住了表单的提交按钮，在可编辑的草稿中把两个组件移开，保存并重新发布。

## 保存与恢复

应用配置、发布状态和表数据保存在应用数据目录中。关闭所有 ToolJet 窗口并重新启动后，可在同一工作区、应用编辑器和数据库页检查数据。要核对最近的发布版本，从首页重新打开该发布链接。

## 已知问题

- 发布页使用社区版随包提供的样式。此版本的上游服务尚未实现工作区自定义 CSS。
- 从版本菜单选择 **Release** 并确认后再打开发布链接。直接打开未发布的应用可能停留在 Loading。
- 第二个窗口需要 Dopame 桌面会话。独立开发会话的 `apps.open` 会返回 `501 unsupported`。
- 在 Dopame OS 中关闭承载数据库服务的窗口，其他已打开的窗口需要等待服务重新启动。在这段时间里，编辑器可能显示 HTTP 503。总管动作遇到应用明确报告服务正在启动时会等待，取消动作会结束等待。若提交表单时遇到错误，待服务恢复后先在数据库中核对记录，再决定是否重填。 [原生桌面复现](https://github.com/0x00-Community/acdev/issues/58#issuecomment-7529437846)
- 测试虚拟机偶尔没能显示系统已经启动的窗口。先从桌面的任务概览检查 ToolJet 窗口，再从应用启动器或工作区的 **打开已发布应用** 重试。
- CE 原版的 `GET /api/custom-styles/app` 可能返回 `500 Method not implemented`；该接口用于自定义样式。
- 系统缺少中文字体时，企业中心和用户输入的中文字可能显示为方框。
- 模型绑定和待办管理位于企业中心。发布页通过上面的 Run JavaScript 查询使用这些能力。
- 人工审批页面支持单个指定审批人。可视化流程编排、会签和定时节点未随包提供。
- 发布前预览读取已经保存的版本。动态表达式需要人工核对。
- 离线队列与本机浏览器配置、账号和应用关联。清除站点存储会删除待上传的记录。首次打开尚未缓存的发布页需要连接，才能加载页面和登录状态。

## 总管

首次启动时，在 **Set up your admin account** 填写姓名、邮箱、密码，点 **Sign up**，再填写工作区名称并点 **Continue**。已有账号可直接登录工作区。

在编辑器里打开 **Components**，搜索 `Form` 和 `Data Table`。把 **Add Form to canvas** 和 **Add Data Table to canvas** 分别拖到 **Page canvas**。也可以用 Tab 选中组件按钮，按 Enter 将其放在已有组件下方。两种操作都使用 ToolJet 原版的画布保存流程。

点 **连接表单与数据表**，选择同一页的 Form 和 Data Table。展开 **新建内置数据表**，填写小写表名并点 **创建数据表**，或选择已有的 `id`、`message` 表。点 **保存表单绑定**，对话框会显示保存的查询名。此操作会设置所选表格的数据和列，并连接表单提交、写入成功和页面加载三个事件。表单需有名为 `message` 的字段。原表单已有其他提交操作时，界面会提示先检查 Events。

关闭对话框，重新进入编辑器查看绑定。从 **App versions** 打开版本菜单，按前文步骤发布。点 **打开已发布应用**，在编辑器内会自动填入当前发布链接，再点 **在新窗口打开**。第二个窗口填写表单的必填项并提交，使用不同的消息编号，回到原窗口的 **Database** 打开该表核对。

| 动作 | 作用 |
| --- | --- |
| `workspace-status` | 查看当前登录工作区的 ID。 |
| `list-workspace-apps`、`inspect-app-draft` | 按名称分页查找应用，再用返回的应用 ID 读取草稿版本、页面 ID、组件名称和类型。 |
| `add-message-form`、`add-data-table` | 在指定草稿页面添加带必填 Message 字段的 Rocket 表单和结果表格，每次返回已保存的组件 ID。 |
| `list-database-tables`、`connect-form-table` | 查内置表名称和 ID。传入草稿、页面、组件名以及表 ID，把提交和列表接到真实 ToolJet 查询，并复读已保存的事件。 |
| `create-message-table`、`add-table-message`、`find-table-message` | 创建含 `id` 和 `message` 的内置表，按表 ID 写入消息，并按返回的行 ID 读回。也可从工作区的 **Database** 打开表查看。 |
| `release-app`、`open-published` | 发布指定版本并核对生效的版本，再在新 ToolJet 窗口打开当前发布版。新窗口仍在启动时，返回实例 ID 和 `starting`。 |

在总管面板可以说「在我的工作区找到 My App，在它的可编辑草稿里添加留言表单和数据表格，新建内置表 `team_messages` 并连接它们。发布这个版本，在另一个窗口打开。」需要核对数据时，请总管按返回的表 ID 和行 ID 读回填写的消息。首次注册使用界面。动作遵循当前账号的工作区权限和 Dopame 的审批。 [动作声明](acde.config.jsonc) · [平台选手指南](https://0x00.community/zh-CN/events/star-hunter/guide/)

## AI 工具

开发过程中使用了 OpenAI Codex，协助适配 Dopame OS、优化数据库查询并核对测试和构建结果。
