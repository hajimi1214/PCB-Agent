# 嘉立创 EDA Pro 能力矩阵

目标安装：Windows 嘉立创 EDA 专业版 **4.1.126**；本机 CLI/bridge 版本 **4.1.126.e878aa07**。每项区分官方文档声明、安装端文档查询、真实环境观察和工程业务验收。API 文档能查询不代表当前工程可调用成功。

本批官方研究索引包含159条来源记录，其中141份本机可用来源快照 SHA-256 核验一致。安装端研究批次进行了28类/类名查询（24成功、4个 Source/PCB Source 查询失败）、16项精确方法查询（全部顶层 `ok=true`）、8项文件系统方法查询（7成功、1个错误类别失败）和4项 CLI 帮助命令。早期基础批次另有32项查询；它们与新批次分别登记，不能把两批合并后冒充单一完整覆盖。详细记录见[CLI 研究](research/lceda-cli-research.md)、[API 研究](research/lceda-api-research.md)和[来源索引](research/source-index.json)。

## 当前能力状态

| 能力 | 官方/安装端文档证据 | Pro 4.1.126 真实观察 | G0 状态 |
|---|---|---|---|
| CLI 连接与版本 | `doctor` 返回封套中含连接、版本和结果通道字段 | 只读查询返回 `ok=true`，三个业务字段均为 true | 当前客户端传输可用；不代表工程兼容 |
| 会话列表 | CLI `session list` 支持列举窗口 | 各批查询记录会话来源、headless、状态与路径；早期列表中的两个窗口不是当前固定数量 | 查询可用；只关闭已认证为任务创建的会话，用户会话不属任务拥有 |
| GUI 在线工程打开 | 官方工程 API/编辑器能力说明可查询 | 用户已有 online GUI 会话打开旧 G0 云工程；工程树3个 Board，目标 Board 身份只读唯一匹配，后续导出精确目标 | 工程可见性和本目标导出已观察，不等于整板验收 |
| 新建 headless 会话 | CLI 文档支持新建空/headless editor session | 实际新建窗口为 HALF_OFFLINE；半离线模式不代表现有 GUI online 会话模式 | 允许安全空白会话；不能按该路径继承在线云工程状态 |
| 云工程 CLI 打开 | `openProject` 文档/签名可查 | headless 半离线会话对旧云工程返回 false；未改工程 | 业务打开失败；不能据此认定 GUI 或所有导出路径都不可用 |
| 本地归档读取 | `SYS_FileSystem.readFileFromFileSystem` 文档要求完整绝对路径，并返回 File 或 undefined；受项目根/外部交互权限约束 | 早期 headless 探针路径读回 undefined；两种路径存在检查为 true，第三种为 false。该观察不足以归因于单一原因 | 此 FileSystem 读取路线未通过；后续分块传输成功是另一条分别记录的路径 |
| 大归档传递/导入 | `invoke --code-file` 支持固定脚本文件；没有 args-file 声明 | 早期整档嵌入脚本因 1 MiB 上限 `CODE_TOO_LARGE` 在分派前失败；后续 6,482,920 字节真实目标归档已通过块哈希/全档哈希分块传输 | 整档脚本路径失败；受限分块路径对本目标成功，不推广为任意归档兼容 |
| 项目导入与原生工程创建 | `SYS_FileManager.importProjectByProjectFile` 签名文档可查；文件格式文档说明 V3 工程结构 | 分块导入返回 `local_project_imported`、`local_only=true`、`cloud_upload=false`，登记副本含19个文件 | 本目标隔离导入已观察；数据和库完整比较仍失败 |
| SCH/PCB 数据与实时 Pin/Pad | `PCB_Document`、`SCH_Document`、实时 Component/Pad、netlist 方法可查询；Source API 部分类返回 unknown | 最新保存后独立重开读取使用修后 Pad 动作，目标板 14/84/96/19/8、身份通过，所列器件/Pad/网络/NC 差异为零；完整比较因库绑定失败 | 业务读取和声明分项已观察；完整 G0 未通过，不具有事务级跨文档快照保证 |
| 元器件库和 Pin/Pad 交叉表 | Device、Footprint、library/source 方法文档可查询 | 导入副本8组 Device getter 共24次 `Error`，0组成功；Symbol/所选 Footprint各8/8精确命中，完整比较14条库绑定异常 | Device 解析失败；owner/通用 Pin-Pad crosswalk 仍 unknown；禁止按名称或静态文档存在冒充 getter 成功 |
| 精确 Device 文件读取 | `SYS_FileManager.getDeviceFileByDeviceUuid` 签名、下载库权限要求已在安装端查询；`getDocumentSource` 无参，批量搜索排除工程库 | 固定只读动作取得8/8 `.elibz2`，大小6,287–10,670字节，前后19文件manifest不变并已登记统一inventory。首份ZIP两entry：Device在 `device2.json.devices`，`.elibu` 含Symbol/Footprint、无DEVICE DOCHEAD；随后全部8份的UUID/路径/Symbol引用经独立诊断匹配，生产验证器集成待完成 | 本目标文件取得8/8实测；类型化归档解析器和新比较链未完成，getter失败、owner认证unknown和generic Pin→Pad unknown保持原样 |
| Source API 与格式 | Source 类/方法逐项查询；V3 格式包含日志、DOCHEAD、ticket/client 和删除记录 | 新固定动作 `capture_document_source_bytes` 已只读捕获目标焦点 PCB 与 page Source。与原生磁盘 section 的比较显示记录不等价：PCB live/disk 365/320 行，磁盘侧 `META` 1、`LAYER` 60，live侧 `LAYER` 89、`RULE_SELECTOR` 20；page live/disk 568/690 行，磁盘侧 `META` 1、`ELE_PLACEHOLDER` 121 | 实时 Source 获取已观察；与磁盘表示的差异尚未解释；不把任一侧当作完整等价记录流 |
| PCB 保存与独立重开 | save/import/change 方法签名可查；持久化和 ready barrier 文档可查 | 原生 save 返回 true，保存前后19个落盘文件哈希相同；`independent-reopen-confirmed.json` 确认新会话的精确路径、manifest、ready、旧会话关闭、pending-open 恢复及19个文件。独立会话重新采集后的完整比较仍为 Device 库绑定 FAIL | 保存/独立重开分项已确认；数据完整比较与库解析尚未通过 |
| 多层板与设计约束 | Layer、Stackup 和 Rule 对象方法有安装端文档；API/规则研究记录版本和适用条件 | 未在目标迁移板上读取/修改叠层或约束 | 文档级；工程值 unknown |
| 自动布线与过孔 | 旧版和当前文档含 routing job/state/signature；新 engineConfig 语义需按本机版本核验 | 本次未启动真实 route job | 未验证；本轮 G0 不需要改变布线 |
| DRC 与 ratline | DRC cached/fresh 方法、完整结果、ratline 分页与 job 状态可查询 | 本次未对迁移目标运行 fresh DRC，也未捕获当前 ratline | 未验证；零飞线、DRC、电气和制造是不同证据 |
| 铺铜、制造导出 | 铜区和 Gerber/BOM/坐标/网表导出方法可查询；结构检查条件见 API 研究 | 本次未对目标运行操作或导出 | 文档级，业务结果 unknown |
| 官方 SDK/扩展构建与发布 | 官方 SDK 1.6.31 指定 Node >=20.17.0，`.eext` 构建、调试和审核流程已研究 | 当前项目未安装 SDK 依赖、构建或发布扩展 | 研究完成；实际构建/上架未验证 |
| CLI MCP | 安装端 `--mcp --help` 提供 stdio 和 stateless HTTP 帮助 | 本轮未启动服务或修改配置 | 文档/帮助级；未运行 |

## 查询与运行边界

- 官方 CLI 和客户端版本号分别记录。在线 GUI、HALF_OFFLINE headless、全离线窗口属于不同实际运行状态；不能用一个会话的观察替另一个会话背书。
- `doc api` / `doc format` 证明安装端能提供特定参考文档。写 API 时必须同时检查外层布尔 `ok`、`value` 业务结果、异步终态、磁盘结果和独立读回。
- `invoke` 的等待超时只停止 CLI 等待，并不保证编辑器代码停止。导入、保存或修改的 timeout/异常一律可能是未知结果，不可自动重放。
- `--code-file` 避免 Windows 命令行长度限制，但客户端本身对脚本字节有 1 MiB 实际上限。本目标已通过固定动作分块传输；该次成功不取消每块、全档哈希、顺序及未知结果围栏，也不自动认证其他归档。
- `.epro2` 是归档，不是 `.eprj3` 文件夹工程索引。原生 project read/write、导出、重开必须基于相应工程格式和当前 API 业务回执。
- 当前 CLI 包装器仍只向用户开放只读查询/比较命令。固定设计动作处于内部受限执行层；登记副本、操作围栏和部分真实链已有证据，但本目标完整比较仍失败，不作为通用设计功能承诺。

最新真实诊断摘要位于 ignored `local/g0-runtime/saved-reopened-g0-capture-20261207/diagnostic-summary.json`，SHA-256 为 `0dcb063bf41ea422458b7ef1ddcb903fb3006b875ed4f6497bbee44d93f686c3`。保存、独立会话核验、Device文件8/8读取和较早失败路径的分别证据见 [G0 验收报告](g0-acceptance-report.md)；文件读取与语义解析的区分见[库身份兼容核查](research/library-identity-compatibility.md)。

Source/disk 对照摘要在 ignored `local/g0-runtime/native-save-reopen-20261207/source-disk-difference.json`，SHA-256 `471a0c7983a078c8a50b9314d430ba2e84a70199d156d457c64d4894647131b4`；独立重开确认在同目录 `independent-reopen-confirmed.json`，SHA-256 `3c52a7bc4021ac22d7837aab2ad0e9de11615443169a63826319c92d6d9c931f`。两者均属私有回执，仅文档中公开哈希与必要摘要。

Device 文件统一清单位于 ignored `local/g0-runtime/device-file-eight-0db8394c9a2a493fbe738a98e9a2a5da/inventory.json`，SHA-256 `4e97fd14f55c5ae812e002b98f66098e9f8010e09e688d56780db36e95e65daa`；该生成时点标记身份解析pending；后续独立诊断已检查全部8份身份与引用匹配，尚未集成版本化验证器。owner/generic Pin→Pad unknown与原getter失败保留，不能升级为完整能力通过。

## 如何升格为实测通过

每项业务能力须有版本、目标工程与对象身份、固定请求参数、外层响应、业务值、终态/错误表现、原生文件哈希和适用限制。写操作还须保存写前清单、唯一 attempt、写后读回，以及必要时的新独立会话证据。只有本机实测通过才可标为“实际通过”；文档查询、模拟测试、旧版 G0 回放和在线 UI 打开项目树都不能替代当前完整 G0 验收。
