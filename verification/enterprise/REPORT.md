# 企业功能验收记录

验收日期：2026-12-06。环境：Rancher 中的 Ubuntu 24.04 x86_64 容器 `q10`，acdev 1.2.3 桌面无头会话，ToolJet CE `v4.0.9-lts`，随包 PostgreSQL 16.16 / Redis / PostgREST。企业服务通过应用网关 `3000.sock` 的 `/dopame-ent` 路径访问，使用真实 ToolJet 会话 Cookie 和工作区头。

最终构建检查：

```text
bun run test          : 13 tests, 12 pass, 0 fail, 1 skip（迁移实体顺序的平台相关旧测试）
acdev check --platform linux : ok
acdev build           : built app tooljet into .acde
python3 scripts/check-package.py : Verified ToolJet, native services and window bridge
```

详见 [final-checks.log](final-checks.log) 和 [final-package-markers.log](final-package-markers.log)；后者确认构建产物包含 `dopame-ent`、`offline_submissions`、`test-dependency` 等企业代码，以及 `web/dopame-window.js` 中的 `Enterprise Console` 入口。

## 总表

| 功能 | 结论 | 独立证据 |
| --- | --- | --- |
| 1. 企业统一数据模型与语义层 | 通过 | [f1-model-version.log](f1-model-version.log)、[f1-model-draft.png](f1-model-draft.png)、[f1-pinned-version.png](f1-pinned-version.png)、[f2-authorization.log](f2-authorization.log) |
| 2. 持久化业务流程与人机协同 | 通过 | [f2-todo-created.png](f2-todo-created.png)、[f2-todo-after-reopen.png](f2-todo-after-reopen.png)、[f2-approved-history.png](f2-approved-history.png)、[f2-business-row.log](f2-business-row.log)、[f2-return-idempotency.log](f2-return-idempotency.log)、[f2-authorization.log](f2-authorization.log) |
| 3. 企业应用资产与依赖治理 | 通过 | [f3-dependency-governance.log](f3-dependency-governance.log)、[f3-dependency-console.png](f3-dependency-console.png)、[f2-authorization.log](f2-authorization.log) |
| 4. 发布表单离线录入与恢复同步 | 通过（实测范围见下） | [f4-offline-sync.log](f4-offline-sync.log)、[f4-pending.png](f4-pending.png)、[f4-after-reopen.png](f4-after-reopen.png)、[f4-synced.png](f4-synced.png)、[f4-ui-database-rows.log](f4-ui-database-rows.log) |

所有功能均从正式 Dopame 应用窗口进入：登录 ToolJet 后在工作区首页点 **Enterprise Console**，页面顶部显示真实会话 `ToolJet Reviewer · review-q10@example.test · admin`，见 [entry-console.png](entry-console.png)。

---

## 1. 企业统一数据模型与语义层

**结果：通过。**

- 模型“采购申请”从真实 ToolJet Database 表 `purchase_requests` 发布，包含 10 个业务字段、可用筛选条件和共享指标“已批准金额”。
- 已发布版本为 v1；当前草稿为 v2，草稿指标为 `已批准金额-草稿v2 / avg / USD`。
- 两个真实已发布应用均绑定 v1：
  - `Star Hunter Q10 Form` / v2，appId `77f329bd-2851-4b6e-8f6d-02dab984bfb0`
  - `采购审批看板` / v1，appId `8b67c0dd-c4aa-4671-9bb4-2742feb63351`
- 两个应用的统一查询都返回 `已批准金额 / sum / CNY`，值 `12000.00`，`definitionVersion: 1`。创建草稿后再次查询，两边仍然读取 v1，未受草稿影响。
- 另一工作区账号访问 `/models` 返回 403；非管理员发布模型返回 403，确认看不到该工作区模型和数据。

证据摘录：

```text
model {"name":"采购申请","status":"draft","version":2,"publishedVersion":1,
       "draftMetric":{"name":"已批准金额-草稿v2","unit":"USD",...},"draftFields":10}
boundQuery {"appId":"77f329bd-...","boundVersion":1,
            "metric":{"name":"已批准金额","unit":"CNY","aggregate":"sum","value":"12000.00"},
            "definitionVersion":1,"rows":3}
boundQuery {"appId":"8b67c0dd-...","boundVersion":1,
            "metric":{"name":"已批准金额","unit":"CNY","aggregate":"sum","value":"12000.00"},
            "definitionVersion":1,"rows":3}
otherWorkspace 403 "Not a workspace member"
```

---

## 2. 持久化业务流程与人机协同引擎

**结果：通过。**

- 提交采购申请 `PO-2026-Q10-001`（金额 12000）后，“我的待办”生成任务，见 [f2-todo-created.png](f2-todo-created.png)。
- 完全退出并重新打开应用后，待办仍存在且可处理，见 [f2-todo-after-reopen.png](f2-todo-after-reopen.png)。
- 有权账号批准后，业务表行更新为：

```json
{"request_no":"PO-2026-Q10-001","amount":"12000.00","status":"approved",
 "approved_amount":"12000.00","approver":"ToolJet Reviewer","note":"预算已核对，批准"}
```

- 历史记录显示 `submitted` 和 `approved` 两个动作、处理人及时间，见 [f2-approved-history.png](f2-approved-history.png) 和 [f2-business-row.log](f2-business-row.log)。
- 退回流程：新申请提交后由指定审批人退回，状态变为 `returned`，原因为“发票信息不完整”；对同一待办再次点批准返回 `duplicate: true`，历史只新增一条 `returned`，见 [f2-return-idempotency.log](f2-return-idempotency.log)。

```text
submit 200 pending false
todo true
return 200 returned false
repeat click 200 returned true
history [["submitted","需退回测试"],["returned","发票信息不完整"]]
```

- 权限边界：viewer 会话可读取，但审批他人待办返回 403；伪造会话返回 401；其他工作区返回 403，见 [f2-authorization.log](f2-authorization.log)。

```text
viewerSession 200 "ok"
viewerApprove 403 "This approval is assigned to another user"
malformedSession 401 "Invalid session payload"
otherWorkspace 403 "Not a workspace member"
```

---

## 3. 企业应用资产与依赖治理中心

**结果：通过。**

- 读取真实已发布版本元数据：
  - `Star Hunter Q10 Form` / v2：数据源 6 个，内置表 `workshop_submissions`、`purchase_requests`。
  - `采购审批看板` / v1：数据源 6 个，内置表 `purchase_requests`。
- 从资产 `purchase_requests` 反查到两个应用及版本，见 [f3-dependency-console.png](f3-dependency-console.png) 和日志中的 `reverseLookup`。
- 发布前影响预览区分四类结果：
  - **新增依赖**：向 `采购审批看板` / v1 增加 `workshop_submissions` 引用，报告定位到查询 `addedDependencyTest-1796536103174`。
  - **移除依赖**：删除该测试查询后，报告在“移除”中列出同一表引用。
  - **失效引用**：`brokenReferenceTest-...` 指向不存在的表 ID，报告定位到应用、版本和查询。
  - **待核对**：`expressionReviewTest-...` 只在动态表达式中出现 UUID，标记 `动态表达式引用，待核对`。
- 修改 `采购审批看板` 的测试元数据后，`Star Hunter Q10 Form` 的依赖仍为 `workshop_submissions` + `purchase_requests`，确认另一应用未受影响。
- 非管理员不能制造失效引用，见 [f2-authorization.log](f2-authorization.log)。

证据见 [f3-dependency-governance.log](f3-dependency-governance.log)。测试按钮写入的是名称以 `addedDependencyTest`、`expressionReviewTest`、`brokenReferenceTest` 开头的真实元数据行，便于复验定位，不替代编辑器中的手工改动。

---

## 4. 发布表单离线录入与恢复同步

**结果：通过（按下列实测范围）。**

### 4.1 服务端去重与失败请求

- `/offline/unavailable` 实际返回 HTTP 503：`Submit service temporarily unavailable`。
- 两条记录首次补传成功且不重复；同一 `clientSubmissionId` 再次提交返回 `duplicate: true`。
- ToolJet Database 与应用队列表对每个提交 ID / 申请编号都只有 1 行，见 [f4-offline-sync.log](f4-offline-sync.log)。

```text
failedSubmit {"requestNo":"OFF-EVID-1796536155459-1","status":503,"error":"Submit service temporarily unavailable"}
lostConfirmationRetry {"clientSubmissionId":"off-evidence-1796536155459-1","duplicate":true,"status":"synced"}
databaseCount {"requestNo":"OFF-EVID-1796536155459-1","queueRows":1,"businessRows":1}
databaseCount {"requestNo":"OFF-EVID-1796536155459-2","queueRows":1,"businessRows":1}
```

### 4.2 界面持久化与恢复

- 勾选“模拟提交服务不可达”后，在已打开的企业中心录入两条采购记录，界面显示“待同步”和真实 503 原因，见 [f4-pending.png](f4-pending.png)。
- 完全关闭窗口后重新打开同一 Dopame 应用，再进入企业中心，两条“待同步”记录仍在，见 [f4-after-reopen.png](f4-after-reopen.png)。
- 服务恢复后点“同步全部”，两条记录都变为“已同步”，见 [f4-synced.png](f4-synced.png)。
- 在 ToolJet Database 中核对两条 UI 录入记录，各 1 行：

```json
{"requestNo":"OFF-UI-1796536200-1","count":1,"rows":[{"request_no":"OFF-UI-1796536200-1","amount":"101.00","status":"submitted","note":"offline ui one"}]}
{"requestNo":"OFF-UI-1796536200-2","count":1,"rows":[{"request_no":"OFF-UI-1796536200-2","amount":"202.00","status":"submitted","note":"offline ui two"}]}
```

见 [f4-ui-database-rows.log](f4-ui-database-rows.log)。

### 4.3 已实测与未实测范围

- **已实测**：页面已打开时提交服务不可达；同页录入两条；关窗重开同一浏览器配置文件后队列仍在；恢复后同步；服务端稳定 ID 去重；服务端已写入但客户端未收到确认的重试。
- **未实测**：换浏览器配置文件或设备的冷启动；清除浏览器站点数据；Service Worker 后台同步。队列使用 `localStorage`，清除站点存储会丢失尚未补传的记录；服务端去重只在稳定提交 ID 到达服务器后生效。

---

## 已知限制

见 README“已知问题”。要点：企业中心不是 ToolJet 编辑器插件；审批引擎不是上游 Workflows；依赖预览只读取已保存的版本元数据，动态表达式只标记“待核对”；依赖测试按钮会写入真实测试元数据；离线队列只在当前浏览器配置文件中持久化。
