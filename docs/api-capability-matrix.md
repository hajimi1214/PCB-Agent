# 嘉立创 EDA Pro 能力矩阵

范围：本机 Windows 客户端 **Pro 4.1.126**，CLI/bridge `4.1.126.e878aa07`。官方说明网页可能滞后，当前安装端 `--help`、`doc api`、`doc format` 优先。该表将文档声明、CLI 查询成功、实际工程行为分别列出。

## 当前记录

| 能力 | 官方声明/当前 CLI 文档 | 4.1.126 运行证据 | 迁移状态 |
|---|---|---|---|
| 客户端连接与版本 | `doctor` 封套 `ok/value` | `ok=true`；connected、versionMatch、resultChannel 均 true | 只读通道通过；未绑定 G0 工程 |
| 会话列表 | `session list` | 顶层 `ok=true`，返回两个会话；未创建或关闭会话 | 只读能力通过；目标会话身份未认证 |
| CLI 帮助 | AI CLI 指南描述通用 JSON 响应 | `lceda-pro --help` 退出码0但 stdout 不是 JSON 封套 | 本包装不将其当成已确认能力；保存原始输出到 ignored local |
| `PCB_Document` | 已查询类及 save/importChanges/ratline/route-job/命令组方法 | 9 个方法查询顶层 `ok=true` | 方法签名已读；无当前版本设计执行回执 |
| `PCB_PrimitiveComponent` | 已查询 get/getAll/modify | 3 项查询顶层 `ok=true` | 无工程读回或写入回执 |
| `PCB_PrimitivePad` | 已查询 getAll | 顶层 `ok=true` | 无当前目标 Pad 实读 |
| `PCB_ManufactureData` | 已查询 netlist/Gerber/贴片坐标导出 | 3 项查询顶层 `ok=true` | 文档声明，不等于当前版本导出成功 |
| `SCH_Document` | 已查询 `waitForAllDocsConsistent` | 顶层 `ok=true` | 文档声明，不表示异步屏障在目标工程执行 |
| Schematic Source | `SCH_SourceDocument` persist 方法、`SCH_SourcePin.getGeometry` | 类和方法查询顶层 `ok=true` | 仅文档合同；没有调用任何 Source 写 API |
| 器件库 | `LIB_Device.get` 可按 Device UUID 查询、可选 libraryUuid | 顶层 `ok=true` | 包裹结构读到了；live owner语义未证明 |
| 文件导入 | `SYS_FileManager.importProjectByProjectFile` | 方法文档查询顶层 `ok=true` | 仅类型合同；没有调用导入 |
| Pro SCH 文件格式 | `TSchAttr`、`TSchPin`、`TMSchComponent` | 三项 `doc format` 查询顶层 `ok=true` | 字段合同可引用；原始工程解析未纳入新仓库 |
| Pro Device 格式 | `TMDevice` | 顶层 `ok=true` | source/attributes 字段合同；不替代库身份交叉验证 |
| 当前迁移 G0 工程 | 原 G0 报告记录 Pro 4.1.100 成功 | 新仓库/4.1.126 的 SCH/PCB/Pad 未捕获 | 未完成 |

13 份类/格式查询与19份具体方法查询的回执和 manifest 位于被忽略 `local/research/cli-4.1.126/`。所有成功 JSON 顶层 `ok` 均真实检查为布尔 true；错误大小写的失败查询留有独立 unknown 回执。原始响应不提交，以避免工程、账户或内部字段混入公共历史。

## API 与实际能力的界限

- `doc api` 列出方法仅说明该版本的可查询接口描述。需要另行验证调用返回、异步状态、对象身份、文件落盘和独立会话读回。
- `doc format` 说明序列化字段而非公开导入格式保证，文件 version/ticket/tombstone/schema 需要专门 parser 与样本回归。
- `invoke` 需要检查顶层 `ok`，并确认 `value` 的业务结果。超时不证明调用已停止。新迁移包暂不开放 `invoke`。
- 提供 `source` API 不表示 PCB 的 Source API 已公开/实现；未查到的入口标为 unknown/unsupported。
- 旧仓库 Pro 4.1.100 的原生运行证据与新版本4.1.126分开记录，不跨版本继承。

## 后续查询重点

覆盖实际可用的工程会话、工程树与 Board 关联、SCH/PCB netlist、实时 Component/Pad、库 Item 与交叉映射、层与 Rule、DRC 明细、布线作业、保存/持久化屏障、制造导出及恢复。每条需要类/方法查询、无工程观察或精确隔离样例实测，并标出证据等级。
