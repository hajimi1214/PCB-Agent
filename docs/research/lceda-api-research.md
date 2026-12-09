# 嘉立创 EDA Pro 官方 API 深度研究

研究批次：2026-12-07；分项证据更新：2026-12-08。目标客户端：嘉立创 EDA Pro 4.1.126，CLI `4.1.126.e878aa07`。本页把三类证据分开：**官方声明**（文档/官方仓库写明）、**本机实测**（当前安装端的只读 CLI 查询或既有隔离回执）、**未验证**（没有对目标工程调用，不能从类型名推断实现）。官方网页、SDK 与快照只保存在被 Git 忽略的 `local/research/official-research-20261207/`；tracked 文档只保留 URL、摘要和哈希定位。此次更新只核对既有回执，没有重新执行 EDA；原研究批次没有设计业务调用的范围不变。

## 结论

第一适配入口应是本机 Pro 客户端内置 CLI/MCP；它可管理会话、查询当前 API/格式并在指定 session 中执行扩展 API。工程核心仍必须保持 EDA 无关，所有设计写入都要经过隔离副本、目标身份核对、异步屏障、保存和独立重开。Pro 的 schematic Source API 是官方明确推荐的批量建模入口；PCB/DMT Source API 在当前客户端帮助空间中没有可调用签名，必须视为 unknown/alpha，不能把在线文档或类型包当作实现保证。

## 官方来源与版本

|来源|官方事实|适用性与证据|
|---|---|---|
|[Pro API Guide](https://prodocs.lceda.cn/cn/api/guide/)|扩展 API、SDK、CLI、格式和发布指南；版本可能滞后于客户端|中文站本批 TLS 无法重新抓取；旧项目 2026-11-21 快照 `research/eda/snapshots/`，仅作已读来源|
|[For AI CLI guide](https://prodocs.lceda.cn/docs/cli-for-ai.md)|AI 客户端的硬约束、Source 工作流、四类 readiness barrier、格式写入与验证|官方内容可由旧项目快照 `eda-ai-cli-guide-2026-12-06` 和本批国际版交叉读取；不是本机运行结果|
|[国际 API Guide](https://prodocs.easyeda.com/en/api/guide/)|同一官方站的英文版；本批 2026-12-07 通过 HTTPS 抓取|本地快照记录于 `local/research/official-research-20261207/skill-guide-*.txt`，SHA/字节见 `fetch-03.json`|
|[官方 SDK](https://github.com/easyeda/easyeda-api-sdk)|README、package、LICENSE 明确扩展构建链；package 1.6.31、Node >=20.17.0、Apache-2.0|官方仓库 commit `53b8e442452a064418e84ed0abf91f789e3160e2`；本批抓取 `fetch-02.json`|
|[@jlceda/pro-api-types](https://www.npmjs.com/package/@jlceda/pro-api-types)|类型包声明 Apache-2.0；类型不是运行时承诺|旧项目固定 0.4.30 包 SHA `28f9b903...fcb0ce3e`；本机文档查询另行取证|
|[官方格式参考](https://prodocs.easyeda.com/en/format/index/)|V3 是日志/键值格式，V2.2 与 V3 不同|官方 Skill 仓库 `format/*` 快照；原始全文不再分发|
|[Extensions Marketplace](https://prodocs.easyeda.com/en/api/guide/extensions-marketplace.html)|上传校验、审核、版本分组和下架管理|官方 Skill 快照 `skill-guide-extensions-marketplace`；未上传本项目扩展|

官方 API 页面多数声明公开访问，不等于允许复制全文；本项目只引用原创总结，复用 SDK/代码仍需按对应 LICENSE/NOTICE。[easyeda-cli-skill](https://github.com/easyeda/easyeda-cli-skill) 固定提交 `becfd43ab17d6456d0d42347324ac88e72c54651` 已核实 Apache-2.0，LICENSE Git Blob SHA-256 为 `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4`，详见 [CLI Skill 核查](easyeda-cli-skill-review.md)。另一仓库 [easyeda-api-skill](https://github.com/easyeda/easyeda-api-skill) 的原研究批次 LICENSE 路径404、统一授权未确认；前者许可不能自动覆盖后者，也不改变迁移项目尚未选择开源许可证的状态。

## 已查询的 4.1.126 类别

本机用 `doc api` 查询 28 个类/命名空间，逐个检查顶层 `ok` 布尔值、`value` 形状并保存脱敏外层回执。manifest 位于 ignored `local/research/official-research-20261207/api-4.1.126/class-query-manifest.json`；成功类的文件 SHA 在同目录。24 个常用类返回 `ok=true`，4 个 Source/PCB Source 类查询返回客户端错误，保留为 unknown，而非“没有该能力”的证明。

|领域|4.1.126 查询到的入口|证据状态|工程含义|
|---|---|---|---|
|工程树|`DMT_Project`、`DMT_Board`、`DMT_Schematic`、`DMT_Pcb`|实测查询通过；含 create/copy/get/delete 与 `waitForReady` 等 beta/public 方法|可作为工程/Board/SCH/PCB 身份层；必须用返回 UUID 和 ready barrier|
|文档标签|`DMT_EditorControl`|实测查询通过；含 `openDocument`、`waitForDocumentReady`、渲染图像、缩放|页签就绪和画布图像是独立证据，不替代数据读回|
|原理图 Source|`SCH_SourcePrimitiveComponent`、`SCH_SourcePrimitiveWire`、`SCH_SourcePin`|实测查询通过；add/update/replace/remove、wire add/remove、pin geometry/no-connect|适合批量原理图构建；写入后必须等待持久化和画布一致|
|原理图导出|`SCH_Netlist`、`SCH_ManufactureData`|实测查询通过；网表、BOM、PNG/SVG、Altium 等方法多为 beta|文档存在不等于目标工程导出成功|
|PCB文档/几何|`PCB_Layer`、`PCB_Net`、`PCB_PrimitiveLine/Polyline/Via/Pour`|实测查询通过；线/折线/过孔 create，网络、层、叠层、铺铜重建|几何写入仍需规则、网络和制造检查；Pour 重建不能从对象存在推断填充|
|PCB检查/规则|`PCB_Drc`|实测查询通过；check、checkDetailed、规则/网类/差分对/等长组/焊盘对组|需要 fresh detailed 结果；旧缓存或不完整状态不能通过|
|库|`LIB_Device`、`LIB_Symbol`、`LIB_Footprint`、`LIB_LibrariesList`|实测查询通过；大部分为 beta，支持 get/search/source/geometry|库 UUID、owner namespace、Device-Pin/Footprint-Pad 交叉映射仍须按目标工程取证|
|文件/环境|`SYS_FileSystem`、`SYS_Environment`、`SYS_ExternalApi`|实测查询通过；路径白名单、模式、版本、外部接口注册|读写分别按方法合同；安装端 save 方法有 CLI 创建会话的白名单例外，仍须精确路径授权；模式和版本写进回执|
|PCB Source|`PCB_SourceDocument`、`PCB_SourcePrimitiveComponent`|当前 `doc api` 返回 `ok=false`，无可用回执|按 unknown/alpha 处理；不得绕过 EDA 原生 PCB 文档验证|
|DMT Source|`DMT_SourceProject`、`DMT_SourcePcb`|当前查询失败|在线类型或旧示例不能证明本版本实现|

### 关键 API 的官方声明与使用边界

- **工程创建/读取/保存**：`DMT_Project.createProject/openProject/getCurrentProjectInfo/waitForReady`、`DMT_Board.createBoard/getAllBoardsInfo`、`DMT_Schematic`/`DMT_Pcb` 的 create/get/copy 方法均在 4.1.126 文档查询中可见。`PCB_Document.save()` 是文档级保存；查询成功只表示签名可读。主执行链随后已确认目标 save 返回 true、19 文件清单/大小/SHA 不变，以及独立新会话的精确原生路径、清单与就绪状态；后续新`/2`真实完整比较与保存重开联合验收PASS，分项与范围由G0报告单列。
- **原理图 Source**：官方 AI 指南推荐 `SCH_SourcePrimitiveComponent.add/update/replace`、`SCH_SourcePrimitiveWire.add`、`SCH_SourcePin.getGeometry/setNoConnect`。Source 写入是异步持久化队列，不等于磁盘或画布已更新；组件/导线端点必须使用 `getGeometry()` 读回的精确坐标。
- **PCB 器件/焊盘**：官方文档与本机 `PCB_PrimitiveComponent`/`PCB_PrimitivePad` 查询支持 get/getAll/modify（本批类清单对 component/pad 另有旧本机 manifest）；不能把 `modify` 返回对象视为画布已保存。锁定的 `@jlceda/pro-api-types` 0.4.29 另声明 Pad type、hole offset X/Y、hole rotation 与 metallization getter。当前只读捕获将这些 API 原值写入 PCB-IR；孔偏移单位/坐标框架和客户端 4.1.126 真实插件返回尚未实测，故不映射为焊盘位置或已知单位。应重新 get、读取所有物理 Pad（含同号重复实例）并比较 net。
- **网络**：`PCB_Net.getAllNets/getNet/getAllPrimitivesByNet/getNetlist` 与 `SCH_Netlist.getNetlist` 是声明/图元读接口。网表相同不证明铜几何连通、阻抗、回流或制造可行；这些结论另需 ratline、fresh DRC、专项规则和 CAM 证据。它们不属于本阶段 G0 声明迁移的核心退出门槛，未测试时单列 unknown。
- **走线/过孔/铺铜**：`PCB_PrimitiveLine.create`、`PCB_PrimitivePolyline.create`、`PCB_PrimitiveVia.create` 和 `PCB_PrimitivePour.rebuild*` 均在当前文档中可查。尺寸单位和层/网络必须显式；四层板优先从已签核叠层和工艺生成参数，不从默认值猜测。
- **物理叠层读取**：Pro 4.1.126 安装端将 [`PCB_Layer.getStackup`](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_layer.getstackup.html) 标为 Beta，声明返回层序、铜/介质厚度、材料及介电参数；[`IPCB_Stackup`](https://prodocs.lceda.cn/cn/api/reference/pro-api.ipcb_stackup.html) 和 [`IPCB_StackupLayer`](https://prodocs.lceda.cn/cn/api/reference/pro-api.ipcb_stackuplayer.html) 定义 `layers`、`totalThickness`、`unit` 与各层字段。当前只有安装端文档查询，尚未在真实插件或目标 PCB 调用；数据、单位和失败表现继续标为未验证。实现只读捕获时应按原单位展示，异常/缺字段保留 unknown，不从层数推导叠层。
- **原生自动布线**：官方 AI CLI 示例用 `PCB_Document.startAutoRouting` 返回 jobId，再轮询 `getAutoJobStatus/getAutoJobLog`，仅 `completed` 且 `partial=false` 才提交结果；`failed/canceled/timeout` 不应重放未知作业。4.1.126 当前安装端方法签名应以精确 method query 为准，旧作业证据不可跨版本继承。
- **DRC**：`PCB_Drc.check`/`checkDetailed` 与 `getDrcResult` 可查规则和明细；fresh 运行、终态 `passed`、完整结果、零违规才是 DRC 证据。旧缓存、`notChecked/checking/incomplete`、缺时间戳或失败明细均不能解释为通过。
- **制造输出**：`PCB_ManufactureData.getGerberFile/getBomFile/getPickAndPlaceFile/getNetlistFile` 等方法属于文档声明；返回 Blob 后还必须检查每个 `saveFileToFileSystem` 布尔值、文件存在/大小/SHA、Gerber/钻孔结构和独立 CAM。
- **Source/文件格式**：V3 文档采用日志记录，每行由外层一致性对象、`||`、内层原子对象组成；`DOCHEAD` 标识 document，`ticket` 与 `client` 处理最终一致性，删除由 tombstone/DELETE_DOC 记录而非直接删行。`.eprj3` 是文件夹工程，`.esch2/.epcb2` 需要保留文档头、唯一 ID、ticket、引用完整性和 LF 结尾。直写只在使用当前 `doc format` 查询、`format validate`、编辑器重新载入和独立读回之后才可考虑。

### FileSystem 本地路径权限合同

本机 `SYS_FileSystem.getProjectsPaths()` 的精确文档声明它只在半/全离线客户端有效，调用扩展须启用外部交互权限，返回 `Array<string>`。官方 CLI/AI 指南将半/全离线配置的 `APP_PROJECT_DIR` 概括为文件读写根、`getProjectsPaths()` 返回同一白名单；安装端具体方法还存在下述 save 例外，不能把指南概括当作所有方法的完整合同。`getEdaPath()` 返回客户端文档根，但不等于对该根拥有任意文件访问权。`readFileFromFileSystem(uri)` 要求含完整文件名的绝对路径，返回 `File | undefined`；失败时是 `undefined`。方法文档没有规定 `file:///` URI。`getExtensionFile()` 只能读取安装扩展自己的资源，不能替代任意用户文件读取。

安装端 `saveFileToFileSystem` 的 remarks 明确：写入受客户端路径白名单约束，但由 CLI `open` 创建且携带会话 id 的窗口可凭该身份跳过白名单；用户原有窗口不自动获得例外。该条没有为 read 方法声明同等例外，也不扩大用户授权的写入范围。read 和 save 方法均明确要求外部交互权限；CLI 无头内置 `eda` 扩展须显式追加 `--ext-uuid eda` 才能通过该权限校验，不能仅凭默认扩展名省略。save 返回布尔，路径被拒、目录不存在或不允许覆盖等情况可能为 false，应再核对落地文件的大小与 SHA。

上述 save 方法回执位于 ignored `local/g0-runtime/gui-cloud-readonly/SYS_FileSystem-saveFileToFileSystem.json`，SHA-256 `ce1d01a05e795f9023c2e051b9c094a7357ed7a71390074383c8174f18aedcf4`；read 精确方法回执位于 ignored `local/research/official-research-20261207/api-4.1.126/SYS_FileSystem-readFileFromFileSystem-d99b2ffeab.json`，SHA-256 `d99b2ffeabd5c5d86813d0253eb88557894dcd8366ec7aaa664e93e7683a135b`。

以上是可调用条件和接口合同，不代表一次本地路径实际读取成功。G0 的本地 `.epro2` 文件若不在 `getProjectsPaths()` 返回的某个项目根之下，即使文件存在且 CLI 提供 `--ext-uuid eda`，也不能据现有合同保证 `readFileFromFileSystem` 能读。未经确认不要修改用户 config 或声称 `file:///` 可绕过此白名单。

## SDK、Source、CLI 与发布生命周期

官方 SDK README/代码（1.6.31，Apache-2.0）提供 `npm install`、`npm run build`、`build/dist/<name>_v<version>.eext` 产物；`extension.json` 需 name/uuid/displayName/description/version/license 等字段。`build/dev.ts` 的开发模式在本机 `ws://localhost:59394` 监听构建后 `.eext`，仅用于开发热推送，不能作为生产发布证据。官方 Marketplace 指南要求自定义图标（PNG/JPEG、推荐 1:1，上传上限 5 MiB）、entry 有效、name 不与其他 UUID 重复、README（可选 CHANGELOG）、不含私人信息；上传后进入审核，通过后才列出，历史版本可管理/下架。它没有给出稳定的自动发布 API，本项目不假设存在。

API 稳定性文档规定扩展 API 有独立的 major/minor/patch 版本，不等同于 EDA 产品版本。major 可能删除弃用 API或改变行为，扩展不会自动升级；minor 新接口随最新 EDA 可用；patch 可改文档或修复，也可能调整 TypeScript 类型。开发阶段 API 会明确标记，不能当生产合同。4.1.126 的运行时探测必须与 API 类型包版本分开登记。

## 当前 G0 适配决策

1. `pcb_agent` 的 core 只存单位、几何、器件、Pin/Pad/Net、约束和 evidence 状态；LCEDA adapter 负责 CLI/session/API 转换。
2. 默认先只读探测：`doctor -> session list -> exact project/Board/SCH/PCB identity -> API/format query`。公共 `pcb-agent` CLI 的 EDA 入口为诊断、会话列表与文档查询，另有离线 compare；内部 `FixedRuntime` 已实现哈希固定动作、目标观察、任务会话管理、分块归档导入、受限保存和登记副本独立重开。公共只读入口不代表内部执行层不存在，静态文档查询也不等于设计执行。
3. 真实写入仅登记隔离副本，经固定 action、明确参数、ownership 和持久化操作围栏；禁止 raw JS/eval、任意路径写入、未确认 timeout 后重放。实现存在及合成合同通过不代替该目标的业务回执。
4. 当前 G0 核心门槛为真实目标 14 器件、84 逻辑 Pin、96 物理 Pad、19 网络、8 显式 NC、身份及 SCH/PCB 声明一致、原生保存、独立重开和完整性复比。铜几何/ratline、fresh DRC、制造输出、CAM/DFM 与功能验收单列为 unknown，不作为本阶段 G0 声明迁移的退出门槛；G0 通过也不授予这些结论。

后续真实导出归档为 6,482,920 字节，分块传输与本地导入返回 `local_project_imported`、`local_only=true`、`cloud_upload=false`，登记原生副本共 19 文件。早期 headless 云工程打开 false、本地 read 返回 undefined 和整档脚本 `CODE_TOO_LARGE` 仍为失败路径。原库绑定FAIL原件保留；第二里程碑已集成`pcb-agent-g0-capture/2`并完成新的真实完整比较与联合保存/重开/完整性PASS。原Device getter失败、owner及通用Pin→Pad unknown均保留。

## 覆盖深度与未验证项

本批读取了官方SDK/构建/调试/发布/稳定性/错误处理指南、CLI AI指南关键流程及所列格式页面，并用当前客户端逐类/逐方法查询。API参考有数百类，本批没有逐页阅读所有类型和方法；未查询的接口、未执行的实际工程行为仍明确unknown，不能将本报告称为官方API全量验证。

- 当前 4.1.126 真实迁移工程的 PCB Source、DMT Source、Device association owner、通用 Pin-to-Pad crosswalk、坐标框架和非同号焊盘映射。
- 当前版本中尚未执行的 create/modify、路由、fresh DRC 和制造导出业务结果；已取得的目标工程归档导出、本地导入、原生保存及独立会话重开分项不再笼统列为未知。新`/2`完整比较及保存重开后的完整性已由独立联合证据确认。
- 官方 SDK 构建和 `.eext` 安装/发布；本仓库没有安装 Node 依赖或接触账号。
- 真实四层叠层、阻抗、热/PI/SI、制造 CAM 和功能测试；API 可用不等于工程可制造。

## 置信度

对官方指南、SDK 版本/许可、V3 格式和本机只读类查询：**高**，因有一手来源和哈希回执。本研究批次的文档查询本身不证明设计 API 的业务成功；该批次没有执行工程调用。后续已分别取得本地原生导入、保存确认和独立会话重新打开证据，随后新`/2`比较与联合G0工程验收已PASS，原getter失败保留；当前分项状态以 [G0 验收报告](../g0-acceptance-report.md) 为准。对中文站 2026-12-07 在线内容：**中**，本次 TLS 失败，使用同源国际站与旧项目快照交叉核验。

## 第二里程碑后续实测更新

主执行链完成了新的`pcb-agent-g0-capture/2`真实采集，14器件/84逻辑Pin/96物理Pad/19网络/8显式NC全部重算符合；8组精确Device文件索引通过，3默认/5显式覆盖分别保留。完整比较结果SHA-256 `cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d`。联合保存/独立重开/19文件完整性回执SHA-256 `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`；全部55项引用的大小与SHA经独立审查。原件在ignored `local/g0-runtime/device-file-final-6462b4bb2ee1458eb5c7f4500a71aa02/`，研究子任务未重跑这些业务操作。

G0工程验收PASS的范围是当前精确目标的声明、实例和保存重开完整性。原Device getter的8组失败/24条Error不变，owner与通用Pin→Pad映射unknown，`.elibu`opaque；Source/磁盘完整记录流不作等价结论。DRC、铜几何、制造、功能和赛事资格仍单列未验证。原“本阶段不进入G1”属于G0历史阶段限制；当前用户已授权进入G1，进度见[G1验收台账](../g1-acceptance-report.md)。G0完整依据见[G0验收报告](../g0-acceptance-report.md)。
