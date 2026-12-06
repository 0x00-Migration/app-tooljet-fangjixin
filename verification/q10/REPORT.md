# Star Hunter Q10 验收报告

- 分支：`fix/q10-excellence`（基于最新官方 `main`，基线提交 `7558334`）
- 测试提交：`969eeb9`，提交前已重新执行 `acdev check --platform linux` 与 `acdev build`；最终 README-only 复验也在该提交产物上完成
- Dopame OS 版本：Rancher 中运行的 dopame-q10 容器，Ubuntu 24.04 x86_64，普通用户 `tester`，acdev 1.2.3
- 测试时间：2026-12-05

## Q10 四项判定

| 项目 | 判定 | 依据 |
| --- | --- | --- |
| 1. 一次装好 | **通过** | 从待提交版本重新执行 `acdev check --platform linux`（`ok: linux (session, desktop, standalone): every required capability is there`）和 `acdev build`（`built app tooljet into .acde (10.7 s)`），`check-package.py` 验证包完整。安装入口为 `acdev install`，包格式自包含 `.acde` 应用目录（约 229 MB）。在 Rancher 的**全新** Dopame OS 容器里只按 README 操作：`acdev install tooljet.acde` → 桌面 Dock 点 **ToolJet** → 约 160 秒后出现 `Set up your admin account` 页，全程无需手动补依赖、改配置或敲命令。见 `fresh-readme-install.png`。 |
| 2. 数据不丢 | **通过** | 用表单写入 `Q10 round-1 record A-001`，把应用名从 `My App` 改成 `Star Hunter Q10 Form`，发布 v1；完全退出 ToolJet（关窗并确认 PostgreSQL/Redis 进程结束）后从桌面 Dock 重新打开。逐项比对：工作区名、应用名、Form 字段、查询绑定、Data Table 列、v1 Release 版本、写入记录全部一致。见 `r1-before-editor.png` / `r1-after.png`。 |
| 3. 跑得稳 | **通过** | 两轮都走完官方清单。Round 1：建管理员/工作区 → 拖 Form/Data Table → 建表写入 `A-001` → 发布 v1。Round 2：从 v1 建 v2 草稿写入 `B-002`，确认新旧两条并存；发布 v2（含 Release 按钮）；第二个 ToolJet 窗口写入 `C-003`，原窗口重新运行 `listSubmissions` 后看到三条记录。全程无崩溃、白屏、约 10 秒无响应、后端未处理异常（`UnhandledPromiseRejection`/`uncaughtException` = 0）。页面错误仅出现在「未点 Release 就打开发布页」的失败尝试，正确发布后窗口页面错误为 0；已写入 README 已知问题。 |
| 4. README 说实话 | **通过** | README 覆盖：用户安装入口与首次启动、四项功能逐步界面操作（Form 字段、查询与事件绑定、Data Table 列配置、发布与 Release、第二窗口）、与上游差异（含 SPA 回退修复）、六条已知问题。所有可复查结论均来自本轮实测。 |

## 待提交改动清单

- `patches/ce_runtime.py`：给 `server/dist/src/main.js` 加 SPA 回退，修复发布链接/深层路由刷新白屏（上游 ServeStaticModule 只映射 `/`）。
- `src/startup-page.mjs`：修复 catch 中永不成立的死分支，连续 3 次失败后显示中文错误并停止轮询。
- `README.md`：按 Q10 要求重写，补充实测安装步骤、界面操作、已知问题和数据不丢/跑得稳的实测记录。
- `verification/q10/`：两轮截图与日志。

## 复现与最小修复

**复现**：原始包里 `curl --unix-socket tooljet.sock` 对 `/`、`/star-hunter-workshop`、`/star-hunter-workshop/database`、`/applications/<id>` 探测，只有 `/` 返回 HTML，其余为 `404 application/json`，刷新发布页白屏。

**修复**：构建期给 `main.js` 加 SPA 回退中间件（对接受 `text/html` 的 GET/HEAD，非 `/api`、`/assets` 路径返回 `index.html`）。修复后所有深层链接返回 `200 text/html; charset=utf-8`，`/api/nope` 仍返回 JSON 404。重打包后全部两轮验证在重打包版本上完成。

## 截图索引

| 文件 | 内容 |
| --- | --- |
| `fresh-readme-install.png` | 全新 Dopame OS 容器里只按 README 安装后首次打开的管理员注册页 |
| `r1-before-editor.png` | Round 1 退出前编辑器：表单、Data Table、v1 版本 |
| `r1-after.png` | Round 1 完全退出重开后 Dashboard：工作区、改名后的应用 |
| `r1-submit.png` | Round 1 表单提交成功，Data Table 显示 `A-001` |
| `r1-version.png` | v1 Save version 完成 |
| `r2-records.png` | Round 2 Data Table 显示 `A-001`、`B-002` 两条记录 |
| `r2-w2.png` | 第二个 ToolJet 窗口打开的发布版 |
| `r2-w1.png` | 原窗口重新运行查询后看到 `C-003` 写回 |
| `dev7.log` / `dev7-errors.log` | 完整会话日志与错误行摘录 |

## 明确标记未测项

- **工作区改名界面**：ToolJet CE 4.0.9 无该 UI（仅后端 `PATCH /api/organizations`，界面属企业版 Admin Panel）。本轮用应用名重命名作为「可复查设置」；工作区改名 UI 未实测，记为未测。
- **macOS / ARM 构建与运行**：本包面向 Linux x86_64，仅在该平台实测；其他平台未测。
- **外部数据源**：只实测内置 ToolJet Database，未实测 MySQL/PostgreSQL 等外部数据源连接。
