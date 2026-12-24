# 嘉立创 EDA Pro 能力矩阵

本表主要归档 G0 基线期间对 Windows 嘉立创 EDA 专业版 **4.1.126** / CLI/bridge **4.1.126.e878aa07** 的能力状态；每项区分官方文档声明、安装端文档查询、真实环境观察和工程业务验收。当前阶段已进入 G1，新增插件能力必须单列版本与真实安装端证据；API 文档能查询不代表当前工程可调用成功。

2026-12-24 增补：固定 `@jlceda/pro-api-types` 0.4.29 声明 `pcb_Drc.getAllNetClasses()` 与 `getNetRules()` 为 Beta。Pro 4.1.126 安装端 help 对 `getNetRules()` 说明根记录为 `netClass`（含 `sub` 成员规则）或独立 `net`，规则字段是规则配置名称；null 表示未设置，`default` 表示默认规则。PCB-Agent 保留九类文档字段的命名引用和层级，未知字段只记名称并使覆盖 partial；成员名仅唯一精确匹配时关联 PCB-IR Net。未解析规则配置值、单位和优先级，不把名称转换成尺寸或路由约束。上述是安装端帮助/软件合同，不是目标工程真实 API 返回证据。

冻结的工程G0为 **PASS**：最终 `/2` 真实完整比较通过，联合验收确认保存、独立重开及全部19文件完整性。冻结提交为 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06`，最终 push CI 为 [run 47910697464](https://github.com/hajimi1214/PCB-Agent/actions/runs/47910697464)。这只证明 G0 声明迁移范围，不授予 DRC、铜连通、制造、功能或赛事资格结论，也不替代下列 G1 门槛。

## G1 客户端启动探测（2026-12-08）

- 新增的 `easyeda-cli` skill 的 detector 唯一发现 mainland `lceda-pro`，产品为嘉立创 EDA Pro，路径 `D:/嘉立创EDA/lceda-pro/lceda-pro.exe`，版本 `4.1.126.e878aa07`、build `v41.2.1-jlc-sa-win-x64.6`、CLI probe 成功，没有版本歧义。
- 当前 `doctor` 返回 top-level `ok=true`、`connected=true`、`versionMatch=true`，bridge 版本 `4.1.126.e878aa07`；`mode query` 返回 `HALF_OFFLINE`。未修改全局模式。receipt 保存在 ignored `local/g1-runtime/client-probe/`。
- 本机逐类查询 `SYS_HeaderMenu`、`SYS_PanelControl`、`SYS_Window`、`SYS_WebSocket` 的安装端 API 文档，查询本身成功；这只证明安装端文档可提供这些 API 描述。尚未安装扩展、运行 SDK 构建或调用这些方法，不代表实际权限、通信、菜单或面板行为已通过。
- 官方扩展入口参考：[扩展 API 指南](https://prodocs.lceda.cn/cn/api/guide/)、[开始](https://prodocs.lceda.cn/cn/api/guide/how-to-start.html)、[SDK 辅助项目](https://prodocs.lceda.cn/cn/api/guide/ancillary-projects/easyeda-api-sdk.html)、[扩展配置](https://prodocs.lceda.cn/cn/api/guide/extension-json.html)、[扩展广场/发布](https://prodocs.lceda.cn/cn/api/guide/extensions-marketplace.html)。官方 SDK 仓库：[easyeda/easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk)。具体安装/构建行为待当前版本真实验证。

本批官方研究索引包含159条来源记录，其中141份本机可用来源快照 SHA-256 核验一致。安装端研究批次进行了28类/类名查询（24成功、4个 Source/PCB Source 查询失败）、16项精确方法查询（全部顶层 `ok=true`）、8项文件系统方法查询（7成功、1个错误类别失败）和4项 CLI 帮助命令。早期基础批次另有32项查询；它们与新批次分别登记，不能把两批合并后冒充单一完整覆盖。详细记录见[CLI 研究](research/lceda-cli-research.md)、[API 研究](research/lceda-api-research.md)和[来源索引](research/source-index.json)。

## G1 样例导入与 DRC 类型字段（2026-12-14 更新）

本机安装端只读查询（2026-12-14）确认嘉立创 EDA Pro CLI/Bridge **4.1.126.e878aa07**，`doctor` 为 `connected=true`、`versionMatch=true`，当前 `mode query` 为 **ONLINE**。`lceda-pro open` 接受原生 `.eprj`、`.eprj2`、`.eprj3`、`.elib` 路径，不直接打开 EAGLE `.brd`。安装端文档列出 Beta `SYS_FileManager.importProjectByProjectFile(..., fileType="EAGLE", ...)`；其 `Offline Client Local Path` 目标仅适用于 OFFLINE 模式。本次未调用导入 API、未导入样例且未更改全局模式；导入、数据保真与 Pro 插件读取仍未验证，故不能据此计为 G1 样例验收。CLI 文档查询也不能替代原生插件界面读取或真实宿主 IPC 验收。

安装端 `IPCB_DrcViolation.obj1Type` 与 `obj2Type` 被声明为普通字符串，官方文档未定义允许值枚举；因此 DRC 类型与 PCB 图元类型的对应关系不能仅凭通用图元枚举推断。未知或未确认的类型应保守排除。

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
| 项目导入与原生工程创建 | `SYS_FileManager.importProjectByProjectFile` 签名文档可查；文件格式文档说明 V3 工程结构 | 分块导入返回 `local_project_imported`、`local_only=true`、`cloud_upload=false`，登记副本含19个文件；后续新 `/2` 与联合验收通过 | 本目标隔离导入与G0声明完整性通过；不推广为任意归档兼容 |
| SCH/PCB 数据与实时 Pin/Pad | `PCB_Document`、`SCH_Document`、实时 Component/Pad、netlist 方法可查询；Source API 部分类返回 unknown | 最终保存后独立重开真实捕获取得14/84/96/19/8，实例身份与完整 `/2` 比较通过；联合验收重新计算payload和来源链 | 本目标声明读取及完整比较PASS；仍不承诺事务级跨文档快照 |
| 元器件库和 Pin/Pad 交叉表 | Device、Footprint、library/source 方法文档可查询 | 原8组Device getter共24次Error、0组成功，Symbol/选定Footprint各8/8精确命中；旧完整比较14条库绑定异常FAIL保留。最终文件索引路线核验同一8精确组合通过 | getter仍失败，替代证据路线不改写它；owner/通用Pin→Pad crosswalk仍unknown，当前逐物理Pad声明核验通过 |
| 精确 Device 文件与索引验证 | `SYS_FileManager.getDeviceFileByDeviceUuid` 签名、下载库权限要求已查询；`getDocumentSource`无参，批量搜索排除工程库 | 8/8 `.elibz2`取得后，集成验证器重读原始库观察、文件动作与归档，核验精确目标、摘要和 `device2.json` 关联；最终 `/2` 完整比较PASS，3默认/5原理图显式覆盖分别保留 | 本目标 `device-file-index/1` 路线通过；`.elibu`保留opaque，原getter失败、owner和generic Pin→Pad unknown不变 |
| Source API 与格式 | Source 类/方法逐项查询；V3 格式包含日志、DOCHEAD、ticket/client 和删除记录 | 固定动作 `capture_document_source_bytes` 只读捕获目标PCB与page Source。与原生磁盘section记录不等价：PCB live/disk 365/320行，磁盘META1/LAYER60，live LAYER89/RULE_SELECTOR20；page live/disk 568/690行，磁盘META1/ELE_PLACEHOLDER121 | 获取已观察，完整序列化等价为false且差异解释待研究；不宣称任一侧损坏。G0另行核验声明一致及全部19磁盘文件未变，未把这两种表示等价作为门槛 |
| PCB 保存与独立重开 | save/import/change 方法签名可查；持久化和ready barrier文档可查 | 原始save返回true、前后19文件清单/大小/SHA一致；联合验收复核旧会话close、新独立会话open、精确路径/ready和当前19文件，确认新旧会话不同及重开后完整 `/2` PASS | 联合验收的save/reopen均true；采集runner自身仍为false，不混用两类回执 |
| 多层板与设计约束 | Pro 4.1.126 的 `PCB_Layer.getStackup()` 为无参异步 Beta API，返回含 `layers`、`totalThickness`、`unit` 的 `IPCB_Stackup`；层声明 `zIndex`、`kind`、材料、厚度、介电常数、损耗角正切等字段 | 本次只查询安装端 `doc api`；未在真实扩展/工程调用，故返回值、单位、权限和失败形态均未实测。既有 G0 工程没有叠层捕获 | 官方签名可查；Beta 能力仍未知，未读取的工程参数必须保留 unknown。Layer 清单不能替代物理叠层 |
| 自动布线与过孔 | 旧版和当前文档含 routing job/state/signature；新 engineConfig 语义需按本机版本核验 | 本次未启动真实 route job | 未验证；本轮 G0 不需要改变布线 |
| DRC 与 ratline | DRC cached/fresh 方法、完整结果、ratline 分页与job状态可查询 | 本次未对迁移目标运行fresh DRC，也未捕获当前ratline | unknown，非本阶段G0声明迁移门槛；零飞线、DRC、铜连通和制造各自验收 |
| 铺铜、制造导出 | 铜区和Gerber/BOM/坐标/网表导出方法可查询；结构检查条件见API研究 | 本次未对目标运行操作或导出 | unknown，非本阶段G0退出门槛；工程G0 PASS不证明制造或功能通过 |
| 官方 SDK/扩展构建与发布 | 官方 SDK 1.6.31 指定 Node >=20.17.0，`.eext` 构建、调试和审核流程已研究 | 当前项目未安装 SDK 依赖、构建或发布扩展 | 研究完成；实际构建/上架未验证 |
| CLI MCP | 安装端 `--mcp --help` 提供 stdio 和 stateless HTTP 帮助 | 本轮未启动服务或修改配置 | 文档/帮助级；未运行 |

### 物理叠层与编辑器图层 ID（2026-12-11）

Pro **4.1.126.e878aa07** 随附类型包 **`@jlceda/pro-api-types` 0.4.29** 将 `IPCB_LayerItem.id` 声明为 `EPCB_LayerId`（`extension/node_modules/@jlceda/pro-api-types/index.d.ts:10446`），将 `IPCB_StackupLayer.layerId` 声明为 `number`（同文件 `:10551`）。两处说明均称“图层 ID”，但类型与安装端 API 文档没有声明二者共享 ID 命名空间或外键关系；因此原始值相等只能显示为**候选对应**，不能称为已确认的语义映射。`PCB_Layer.getStackup()` 仍为 Beta，尚未对任何工程调用；真实返回值及 ID 对应关系均为 unknown。

## 查询与运行边界

- 官方 CLI 和客户端版本号分别记录。在线 GUI、HALF_OFFLINE headless、全离线窗口属于不同实际运行状态；不能用一个会话的观察替另一个会话背书。
- `doc api` / `doc format` 证明安装端能提供特定参考文档。写 API 时必须同时检查外层布尔 `ok`、`value` 业务结果、异步终态、磁盘结果和独立读回。
- `invoke` 的等待超时只停止 CLI 等待，并不保证编辑器代码停止。导入、保存或修改的 timeout/异常一律可能是未知结果，不可自动重放。
- `--code-file` 避免 Windows 命令行长度限制，但客户端本身对脚本字节有 1 MiB 实际上限。本目标已通过固定动作分块传输；该次成功不取消每块、全档哈希、顺序及未知结果围栏，也不自动认证其他归档。
- `.epro2` 是归档，不是 `.eprj3` 文件夹工程索引。原生 project read/write、导出、重开必须基于相应工程格式和当前 API 业务回执。
- 公共CLI仍向用户开放诊断、文档查询与离线比较命令。固定设计动作处于内部受限执行层；本目标的导入、保存、独立重开与最终完整比较已有实际通过证据，不作为任意工程或通用自主设计能力承诺。

最终真实采集回执位于 ignored `local/g0-runtime/device-file-final-6462b4bb2ee1458eb5c7f4500a71aa02/liveg0-receipt.json`，SHA-256 `702c2c6913a161d7e694053ca4df76c0ee27daeaa91e443d9481e8dc5d4119ac`；规范化输入SHA `b2535754056f74ca76cd00a1f41772454a68f95ef0e0b8d0250facaa299c3bd9`，完整比较结果SHA `cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d`。同目录 `joint-verification/g0-final-acceptance.json` 为18,075字节，SHA `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`，联合确认工程G0 PASS。真实执行有主执行链观察与原始回执支持，hash链不宣称密码学执行认证。

早期真实诊断摘要保留在 ignored `local/g0-runtime/saved-reopened-g0-capture-20261207/diagnostic-summary.json`，SHA-256 `0dcb063bf41ea422458b7ef1ddcb903fb3006b875ed4f6497bbee44d93f686c3`，其完整比较仍为FAIL。各批保存、独立会话核验、Device文件8/8及失败路径分别见[G0验收报告](g0-acceptance-report.md)；文件读取、索引解析和unknown边界见[库身份兼容核查](research/library-identity-compatibility.md)。

Source/disk 对照摘要在 ignored `local/g0-runtime/native-save-reopen-20261207/source-disk-difference.json`，SHA-256 `471a0c7983a078c8a50b9314d430ba2e84a70199d156d457c64d4894647131b4`；独立重开确认在同目录 `independent-reopen-confirmed.json`，SHA-256 `3c52a7bc4021ac22d7837aab2df0e9de11615443169a63826319c92d6d9c931f`。两者均属私有回执，仅文档中公开哈希与必要摘要。

Device文件早期统一清单位于 ignored `local/g0-runtime/device-file-eight-0db8394c9a2a493fbe738a98e9a2a5da/inventory.json`，SHA-256 `4e97fd14f55c5ae812e002b98f66098e9f8010e09e688d56780db36e95e65daa`；该生成时点的身份解析pending不改写。其后独立诊断检查8份身份与引用，再由最终 `/2` 验证器重新核验原始证据并取得本目标PASS；owner/generic Pin→Pad unknown、`.elibu` opaque和原getter失败保留。

最终本地预检Python172项（171通过、1环境skip）、六Node235/235及wheel隔离安装通过，回执SHA `ed6f464e1778cf7e9f0be29a84471a3e3f3dc491862e263afb887faa71c7096d`。冻结提交 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06` 的 push run `47910697464` 两平台全SUCCESS：Windows Python172/172，Ubuntu Python169通过、3项 Windows 专属测试skip，两平台 Node 各235/235；wheel独立安装、迁移/动作哈希、3案例及公开/历史扫描步骤均成功。原始日志在 ignored `local/devops-preflight/ci-closing-3bdd1a2-20261207T202349Z/`，终端汇总 SHA `f0a3c19e96061ab560ef4aaf2162630be7333dafbffd920bb47735a9e72290a0`。较早 G0 各批次的启动失败和首次 Windows fixture 失败仍按[G0报告](g0-acceptance-report.md)保留。

任务headless清理已确认只关闭任务自有1个会话、0个用户会话，19文件manifest不变；清理回执SHA `5cefe29b90f443ceda6df54334afa11c033e95759cf46c83fc120077de83699e`。

## 如何升格为实测通过

每项业务能力须有版本、目标工程与对象身份、固定请求参数、外层响应、业务值、终态/错误表现、原生文件哈希和适用限制。写操作还须保存写前清单、唯一 attempt、写后读回，以及必要时的新独立会话证据。只有本机实测通过才可标为“实际通过”；文档查询、模拟测试、旧版 G0 回放和在线 UI 打开项目树都不能替代当前完整 G0 验收。

## G1 CLI Agent 只读实测补充（2026-12-10）

本机官方 `lceda-pro` **4.1.126.e878aa07** 的 `doctor` 返回连接成功且 Bridge 版本匹配；`mode query` 当前为 `ONLINE`。对唯一用户会话执行固定只读 `invoke`，实际返回运行时版本 `4.1.126`、桌面客户端 `true`、半离线 `false`。调用未读取工程对象或执行设计操作；CLI 会话信息仍不能证明插件 IFrame 与具体工程身份的可信绑定。

安装端 `doc api` 确认 `PCB_PrimitiveComponent.getAll()` 返回当前 PCB 的器件；其 `getState_Footprint()` 给出精确的 `libraryUuid` 与封装 `uuid`（内存绑定）。Beta `LIB_Footprint.getGeometry(footprintUuid, libraryUuid)` 返回结构化焊盘几何；`undefined` 表示库项/工程/库不可用，参数错误抛 `INVALID_PARAM`。焊盘坐标是封装局部坐标、单位 mil，焊盘自身旋转不含器件姿态。以上为本机文档查询证据；插件真实宿主中的封装查询及返回数据仍待验证，身份缺失/查询失败继续保留 `unknown`。

同一安装端的 Beta `PCB_PrimitiveComponent.getAllPinsByPrimitiveId(primitiveId)` 文档声明返回该器件的 Pad 图元数组（不包含封装中的非 Pad 图元）。插件捕获仅在实例 `getAllPins()` 缺失、抛错或返回非数组时调用此静态 API；软件回退定向测试通过。没有对当前用户工程调用该 API，真实插件宿主返回、Pad 身份与完整性仍待验证。

安装端还提供 Beta `LIB_Footprint.getRenderImage({footprintUuid, libraryUuid})`，文档返回 `Blob | undefined`（示例为 PNG），可由插件 IFrame 直接显示。已接入用户按需按钮，渲染图只作为视觉参考，不用于几何校验；本次仅查询了安装端签名并以 fixture 验证 UI，未在真实 EDA 插件宿主调用或显示真实封装图。

同一安装端 Pro **4.1.126.e878aa07**（类型包 **0.3.99.0eaabe05**）的 `getState_Pad()` / `TPCB_PrimitivePadShape` 与 `ILIB_FootprintPadGeometry` 文档映射显示：`ELLIPSE`、`OVAL` 及圆角比例为零的 `RECT` 可按类别和宽高比较；`OVAL` 官方定义为胶囊形，PCB-IR 将其与非圆 `ELLIPSE` 分开表示；等宽高的 `ELLIPSE` 映射为 circle。矩形圆角比例范围为 0–100，实际半径为 `round × min(width,height) / 200`。非零圆角 `RECT` 的实例圆角比例在库几何中不可表示；`NGON` 和复杂 `POLYGON` 只能对齐到库侧 `POLYGON` 类别，不能据此确认边数或轮廓。封装几何 API 声明 Pad `x/y` 为封装局部坐标、单位 mil，Pad 自身旋转不含封装旋转；其 `bbox` 单独声明为 PCB 坐标系 mil，本项目现将其作为独立原始字段捕获和导出，不与局部 `x/y` 合并或变换。当前预览保留 Pad 原始角度且不把它宣称为完整板级坐标。此处不作 Pad 电气绑定或完整轮廓比较。文档枚举语义亦对应 `EPCB_PrimitivePadType` 的 `NORMAL` / `TEST` / `MARK_POINT` 与 `ELIB_FootprintPadType` 的 `NORMAL` / `TEST` / `MARKER`。以上是安装端 CLI 文档及随附类型定义的映射，不是对真实插件宿主 Pad 值的观察；宿主返回仍待验证。

2026-12-10：封装库 Pad 的 `bbox` 已加入只读捕获、面板原值展示、footprint Pad CSV `/2` 和 PCB-IR V1 原始几何载荷。捕获只接受 `minX/minY/maxX/maxY` 四个有限数值且边界有序；字段作为独立 Fact 保存，无法确认时为 unknown；进入 PCB-IR 后保留 `native_bbox_frame_not_projected` 限制，不投影到局部坐标系。上述内容是软件 fixture/CLI 文档验证，不是当前 EDA 工程的真实宿主捕获。

2026-12-11：当前 Pro 4.1.126 内置 `doc api` 分别声明 `IPCB_PrimitiveComponent.getState_X/Y()` 与 `IPCB_PrimitivePad.getState_X/Y()` 返回 number，方法标题分别称 PCB 器件坐标与 Pad 位置；类型没有说明两者的原点/坐标框架变换，也未明确 Pad X/Y 是几何中心。PCB API 的长度单位资料指向 mil，但不足以证明两个 getter 可直接叠加。插件按唯一 Pad ID 和唯一器件归属提供 API 原始 X/Y 文本导航；没有叠加到器件空间图，也不作为 Pad 几何或工程正确性证据。尚未在真实插件宿主验证。

同版 Pro **4.1.126.e878aa07** 内置 `doc api` 与扩展类型包 **0.4.29** 声明 `PCB_Net.highlightNet(net)` / `unhighlightNet(net)` 为 Beta 方法：按网络名称高亮或取消高亮该网络，返回 `Promise<boolean>`；官方备注指出重复高亮或取消未高亮网络仍可能返回 `true`。该文档查询及类型声明仅证明接口契约。面板可基于唯一已捕获 Net 提供用户主动触发的画布辅助；真实插件宿主调用尚未验证，画布高亮不证明铜几何连通或 DRC 通过。

同版 Pro **4.1.126.e878aa07** 内置 `doc api` 与扩展类型包 **0.4.29** 声明 `PCB_SelectControl.doSelectPrimitives(primitiveIds)` 为 Beta，参数类型为 `string | string[]`、返回 `Promise<boolean>`；官方示例按 Pad 图元 ID 选择焊盘。`getAllSelectedPrimitives_PrimitiveId()` 也是 Beta，返回当前已选图元 ID 数组 `Promise<string[]>`，面板可用它确认 Pad ID 是否仍处于选中集。`clearSelected()` 同为 Beta 且会清空全部选中项；未发现单独取消一个图元选择的接口。真实宿主调用及已有选择交互仍未验证；类型和文档查询不构成运行证据。

2026-12-11：同版 Pro 内置 CLI `doc api` 声明 `PCB_Net.selectNet(net)` 为 Beta 异步接口，参数为网络名称字符串、返回 boolean；`PCB_SelectControl.getAllSelectedPrimitives_PrimitiveId()` 为 Beta，返回 `Promise<Array<string>>`。PCB Net 清单行的软件实现会在调用后读取选中图元 ID，并仅在命中至少一个已捕获的该 Net 图元时显示读回确认。该切片尚未在真实插件宿主调用，且没有对用户工程执行选择操作；安装端文档与软件测试不构成宿主实测，也不能证明捕获到该 Net 的全部图元或其铜几何连通。

2026-12-11：同版 Pro 内置 CLI `doc api` 还声明 `PCB_Net.unselectNet(net)` 为 Beta 异步接口，参数为网络名称字符串、返回 boolean。Net 清单行可请求取消选择该唯一匹配的已观测 Net，并读取当前选中 Primitive ID；仅当本次捕获的该 Net 图元 ID 全部不在选中集中时，才确认已捕获范围内取消选择。捕获可能不完整，故不能确认整个 Net 的选择状态；真实插件宿主及用户工程操作均未验证。

同日，CLI 健康查询除 `doctor` 的连接/Bridge 数据和 `mode query` 外，现从固定 `--help` 纯文本首行提取客户端版本；无法识别时保留 unknown。返回面板前只保留版本、连接、版本匹配与运行模式，不暴露 CLI endpoint、会话 ID 或工程路径。此为本机 CLI 只读调用和软件 IPC 的验证，不证明扩展 IFrame 所属工程身份。

同日，Pro **4.1.126.e878aa07** 内置 CLI `doc api` 声明 `DMT_Board.getAllBoardsInfo()` 无参异步返回 `Array<IDMT_BoardItem>`，内容为当前工程内所有 Board 的详细属性数组。官方说明工程树异步更新后若读到旧数据，应先等待 `DMT_Project.waitForReady` 再读取。该文档查询只证明安装端 API 契约可查，不证明插件宿主调用已通过，也不表示其中所有 Board 的器件、Pin、Pad、Net 或铜对象都已捕获；若面板展示 Board 关系清单，应将未聚焦 Board 的对象数据范围标为未读取/unknown。

同一版本 `doc api` 声明 `IDMT_SchematicItem.page` 是 `IDMT_SchematicPageItem[]`，每项具有原理图页 UUID；`DMT_EditorControl.openDocument(documentUuid)` 的官方示例以图页 UUID 打开原理图，返回标签页 ID，画布读取前须等待 `waitForDocumentReady(documentUuidOrTabId, timeoutMs?)`；`activateDocument(tabId)` 将指定标签设为活动焦点并返回 boolean。Board 清单可据此提供用户点击触发的原理图页与 PCB 导航，但插件中的真实宿主执行仍未验证；产品实现需在导航后重新读取并核对当前工程和文档身份，且该能力不构成 PCB 编辑/写入验证。

2026-12-11：同版安装端文档将 `SCH_ManufactureData.getBomFile`、`PCB_ManufactureData.getBomFile` 和 `LIB_Device.getByLcscIds` 标为 Beta；`SCH_ManufactureData` 的说明指向当前原理图图页，单页导出不能直接代表多页工程的完整采购 BOM。BOM 文档列出器件属性及 Supplier 字段，但没有声明其提供实时单价、币种、库存、采购阶梯或更新时间。下单 API 生成下单资料或下单页，不等于报价查询。本次只查了安装端方法文档，未导出工程 BOM 或调用器件/下单 API；成本优化器接入真实价格前仍需找到并验证可用的官方价格/库存来源。

同日 G1 BOM 成本功能跟进：本机 Pro `4.1.126.e878aa07` 的 CLI/API schema 另声明 `LIB_Device.batchSearchDevices` 为 Beta，可批量按关键词搜索器件标题、属性及关联封装；当前面板每个关键词请求前五条候选，按已知立创 C 编号时使用 `getByLcscIds`。扩展已实现候选参数展示、库封装 Pad 定义对照、手工价格/供货事实录入和成本方案 CSV；这些是代码与软件层验证，真实插件宿主尚未验证。当前版本文档搜索未发现价格、库存或交期查询 API，故成本输入明确来自用户提供的来源/时间，未知价格不作为零价或真实报价处理。本次没有对工程执行 BOM 导出或器件搜索。

2026-12-11：固定依赖 `@jlceda/pro-api-types` 0.4.29 的本机类型声明包含 `IPCB_PrimitivePad`、`IPCB_PrimitiveLine`、`IPCB_PrimitiveArc`、`IPCB_PrimitiveVia`、`IPCB_PrimitivePolyline` 与 `IPCB_PrimitivePour` 的 `getState_PrimitiveLock(): boolean`（声明位置分别见 `extension/node_modules/@jlceda/pro-api-types/index.d.ts` 第 17531、13930、14672、13303、20741、19408 行）。`IPCB_PrimitivePoured` 的类型声明未见该 getter。此项仅是安装依赖的类型证据，不表示接口在当前 EDA 宿主实际返回成功；相关真实插件运行和字段采集仍未验证。

2026-12-11：本机 `lceda-pro` **4.1.126.e878aa07** 官方 CLI `doc api` 声明 Beta `PCB_Net.getAllNets()` 返回 `Array<IPCB_NetInfo>`，其中 `IPCB_NetInfo.length` 为 number；公开 `PCB_Net.getNetLength(net)` 返回 `number | undefined`，`undefined` 表示网络不存在、`0` 表示无长度，示例称该值为网络布线总长。本次经 CLI `doctor` 确认 Bridge 已连接且版本匹配，`mode query` 为 `ONLINE`，并只查询上述 API 文档；未调用当前用户工程的 Net API。插件 Net 卡片展示捕获的 `getAllNets().length` JSON 原值并明示单位和实际计算含义尚未在插件宿主验证；文档签名和软件合同不等于真实宿主实测。

2026-12-11：本机只读 CLI 检测确认嘉立创 EDA Pro **4.1.126.e878aa07**（build `v41.2.1-jlc-sa-win-x64.6`）；安装端 `--help` 与针对 `PCB_PrimitiveLine`、`PCB_PrimitiveArc`、`PCB_PrimitiveVia` 及相关 getter 的渐进式 `doc api` 查询均返回 `ok=true`。固定类型包 **`@jlceda/pro-api-types` 0.4.29** 与文档示例支持记录 PCB 图元位置、走线宽度及过孔孔径/外径为 mil；类型注释说明 PCB 图元位置通常为笛卡尔坐标、Y 轴向上，但未定义坐标原点或到项目其他坐标系的变换。Line/Arc 的层类型枚举覆盖铜层、自定义层和非铜层，不能直接当作物理叠层映射；Via 未提供图层 getter。Arc 虽提供端点、角度和线宽，当前证据不足以确认其圆心重建或正负角方向语义。以上仅为本机安装端文档与类型声明证据；未调用任何设计 API，也未完成真实插件宿主/工程运行测试。
