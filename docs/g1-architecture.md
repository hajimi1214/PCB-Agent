# G1 原生插件与 PCB 工程数据底座架构

2026-12-30 逐 Net 线宽闭环：同一 PCB 的 Net/Class 规则值不再因不同 Net 线宽而整体降为 unknown。只在 Net 覆盖唯一完整、每个 Net 的规则引用可解析、线宽单位明确且每条约束包含相同捕获中的 Net 名称身份证据时，PCB-IR 才输出 Net-scoped width；全板规划值取最大已观测宽度作保守门槛，单 Net 路由和候选 track.create.width_mm 使用该 Net 精确值。未知/冲突/无身份绑定规则仍 fail-closed，不回退全局默认。该行为经 capture→PCB-IR→routing、自动设计候选及面板窄合同回归验证；真实 EDA API 返回、真实 PCB DRC 与工程写回仍 **NOT VERIFIED**。

状态：**设计合同，附软件实现快照；不代表真实 EDA 验收。** 本文以冻结 G0 提交 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06` 为基线。现有 `ProjectIR` 1.0.0、只读 CLI 封装、固定动作运行层和 G0 回归继续有效；本设计不会修改它们的既有序列化语义。G1 已有 TypeScript 面板/捕获/任务模块、Python IPC 服务、PCB-IR V1 Schema/校验器和确定性几何基础的**软件实现及自动化测试**。完整官方 SDK 1.6.31 已对冻结提交 `0efea4c98f442bdd7a80094f40fbd20408bb9c85` 编译并打包十项资源，资源逐项核对通过。产物 35,688 bytes，SHA-256 `5f47636b359eec5551e32c90206fc3a5935e17bfda3e83db338b0c30df06b2c1`；构建回执留在忽略目录。该提交之后的改动需要各自构建验证。官方 Pro 导入器尚未实测。截至本修订，这些还没有在目标 Pro 客户端安装和运行，插件宿主 WebSocket 到 Python 服务也没有端到端验证；更没有执行 G1 隔离工程写入、保存和独立重开。每个接口只有经目标 JLCEDA 版本实际安装、运行和读回后，才可在能力记录中标成通过。

阶段研发不再串行封锁核心算法。除原生扩展产品骨架和真实事实接线外，独立确定性布局/布线、电路理解、约束、纠错、成本与学习能力均可并行交付；算法软件结果和真实 EDA 宿主验收分别记录。当前 `autodesign` 已把显式器件矩形包络/位姿、空板模型、Pad 姿态变换、多层布线与独立网格复核串成 CLI 及 `design.autoplan` 内核任务。PCB-IR 路径支持带同板证据的圆形镀通孔候选，但仅限原生 ROUND drill 与 typed 直径一致、零偏移、完整活动铜层跨度和可分辨环形附着格；unknown、矛盾孔事实和不可分辨几何均 fail-closed。THT 钻孔留有全层间距障碍，端点接触另行复核。该网格候选不证明原生导通或 DRC；真实捕获尚未映射 `MULTI` Pad 到完整层栈。真实 IFrame→内核运行仍待验证。

长期核心研发包含独立的 **BOM Cost Optimizer**。G1 已开始交付确定性成本计算、原理图页 BOM 草稿、报价 CSV 导入/导出与三方案展示；候选器件参数库、官方价格/库存/阶梯采购/SMT 实时接口仍待研究和接入。数据接口需携带来源、币种、采购数量和更新时间；接口或报价未实测时标记未知/估算。本机 Pro 4.1.126 安装端 API 文档搜索 `price` 与 `stock` 均返回 0 项；目前没有已验证的价格/库存 API，不预设其存在或可用，成本输入中的报价继续由用户提供并保留证据来源。

成本优化服务提供 `optimize_bom(bom, quantity, budget, brand_preferences, objectives)` 本地确定性计算能力，输入 BOM 与价格事实、硬约束和用户偏好，输出原始方案、经济方案、稳定供应方案及替换理由、成本分解和证据状态。该核心函数已实现于 `src/pcb_agent/core/bom_cost.py`，并由 `bom.cost.optimize` IPC task 接入原理图 BOM 面板和离线 CLI；当前输入的价格、库存与兼容事实仍由用户提供。候选必须先通过电气参数、Pin 定义、封装、温度、功耗、安全/可靠性和制造规则等硬门槛，再由确定性多目标排序考虑成本、性能、库存、交期、生命周期、制造难度，以及候选对 PCB 面积、布线、散热和制造成本的影响。大模型仅辅助需求分析、权衡解释和决策说明，不负责推断兼容性或改写设计；任何已确定器件的原理图替换均须用户明确确认。优化引擎将与电路理解、约束管理、布局布线和经验学习通过结构化 BOM/候选/成本证据协同，作为后续路线而非 G1 验收要求。

## 一、架构总览

```mermaid
flowchart LR
    U[用户] --> UI[嘉立创 EDA 原生扩展 UI]
    UI --> HOST[扩展 Host / 生命周期 / 菜单]
    HOST --> API[官方 EDA API Facade]
    API --> EDA[当前 JLCEDA 会话]
    HOST --> TRANSPORT[KernelTransport 抽象]
    TRANSPORT --> SERVICE[本机 Python Kernel Service]
    SERVICE --> CORE[EDA 无关 PCB Core]
    CORE --> IR[PCB-IR V1 + Schema]
    CORE --> GEO[确定性几何基础]
    SERVICE --> TASK[Task / Receipt Store]
    TASK --> UI
    API --> VERIFY[独立读取与操作后置条件核验]
    VERIFY --> SERVICE
```

扩展和计算内核有意分开。当前软件包开放 EDA 只读捕获、身份与库存展示，以及发送给 Python 内核的 `model.validate`、`geometry.evaluate`、`bom.cost.optimize` 和 `design.autoplan` 任务。BOM 成本优化器按用户提供的报价与五项硬兼容事实生成原始、经济、稳定供应方案；它不联网认证报价，也不替换原理图器件。几何输入既可由用户编辑，也可从当前 PCB-IR 中唯一匹配的已知走线/过孔加载；提交前会对当前 Board 和原生图元 ID 重新读取，再用最新端点、宽度或过孔外径构造试算输入。PCB-IR 自动布局/路由适配现支持完整观测的 Polygon cutout 和圆形 HOLE/CUTOUT：变换到 Board frame 后取外环/圆的 AABB，保守地阻挡所有有用铜层，孔洞轮廓不重建；unknown/越板事实拒绝。TRACK/ARC/VIA/COPPER_REGION/KEEPOUT 仍拒绝，故已有铜板尚无增量路由。`design.autoplan` 交付布局候选→姿态变换→多层布线→独立网格复核；生成的操作候选只合并端点连续、同层同网络同宽度且同向共线的 track segments，拐点、断点、过孔和属性差异均保留。合成任务经 Python 服务和 JS IPC 客户端往返通过，但来自真实 PCB-IR 的几何自动提取及 EDA 宿主 IPC 仍未验证。算法网格复核仅适用于明示子集，不代表 DRC、电气间距、铜连通或制造检查；过孔是外径圆盘模型，未表示钻孔环形铜或跨层导通。当前没有 PCB 写入 dispatcher。当前官方 API 缺少可信的宿主 session 与工程路径 attestation，因此相同 UUID、手填 session/path 或 CLI session inventory 都不能授权写入。未来若恢复写入，仍须通过可信目标绑定和隔离副本复核；BOM 优化只用确定性核心算法处理用户报价，缺失价格保持 unknown，替换方案必须由用户确认；Python 内核不得返回可执行脚本。

2026-12-24 软件捕获切片：利用安装版 4.1.126 的公开 `PCB_Drc.getCurrentRuleConfigurationName` + `getRuleConfiguration(name)` 读取命名规则配置，并用 Beta `getNetRules` 读取当前 Net/Class 引用；本机 CLI 文档确认后者仍为 Beta，因此不得把该读取链路当作正式生产验收。在同一只读快照中只解析全体 PCB Net 可唯一对账且所有有效规则数值一致的线宽、过孔外径、Track/Via 到全部导电障碍类别的最大 Safe Spacing；单 Net `default`/`unset` 按宿主优先级继承所属 Net Class，再回退到唯一 `isSetDefault` 规则，规则名悬空、Net 覆盖不全、Track 层默认值缺失或不同层默认值且首层值未被其余层完整 minValue/maxValue 范围覆盖、Safe Spacing 表缺项时保留 `unknown`，启用的多层表按最严格最大值聚合。板边距单独提取：只有规则矩阵含唯一 `Board Outline` 行，且其到全部已识别导电类别的单元值完整时，才取启用层最大值作为带证据的 `edge_clearance_mm`；否则保留 `unknown`，绝不从普通 Track/Pad 间距推断。此配对语义依据官方导入映射 `Board Outline Clearance → Spacing - Safe Spacing → Board Frame Safe Spacing`，实现用的矩阵布局还受本机 `lceda-pro doc format TRuleContext` 约束；[官方映射说明](https://prodocs.easyeda.com/en/import-export/import-altium-designer/)。PCB-IR 将板边值标为 board 级 mechanical 约束。当前仍是软件/API 合同证据，真实宿主规则捕获、原生 DRC 和生产均 **NOT VERIFIED**。 2026-12-30 via drill 规则：命名 Via Size 规则提供显式单位默认内径，且 0 < 内径 < 外径并在全体 PCB Net 规则中一致时，捕获为可选、带证据的 `via_drill_mm`；缺少、无效或冲突时保留 unknown，面板提示制造规则未闭合。官方文档说明 Via OD/ID 均有最小/默认/最大尺寸，越界由 DRC 检查；当前仍是软件/API 合同接线，真实宿主、原生 DRC 与制造仍 NOT VERIFIED。

当前安装端 Pro **4.1.126.e878aa07** 提供公开 `SYS_WebSocket.register/send/close`，示例 URI 使用 `ws://127.0.0.1`；扩展须获用户开启的“外部交互”权限，否则方法会抛错。安装端签名为 `register(id, serviceUri, receiveMessageCallFn?, connectedCallFn?, protocols?)`；它没有可依赖的返回字段，连接状态由回调判断；同 ID 连接活跃时，再以不同参数注册不会更新既有连接，URI 变化时应先 `close` 再按真实行为重连。Pro V3 官方使用指南指出在 **Advanced → Extension Manager → Installed → 选择该扩展 → enabled/permissions** 管理开关；V2 入口不同，不硬编码旧版路径。`SYS_MessageBus` 的 RPC/topic/service 是扩展内 RPC，不能作为 Python 服务传输；`SYS_IFrame` 当前参考没有 message callback 合同；SDK 的 `ws://localhost:59394` 仅为开发热推送，不能用于产品数据通道。故 G1 应以官方 `SYS_WebSocket` 作为 Extension → 本机 Python kernel 的正式传输入口，同时验证连接生命周期、权限 UI、三种 EDA 运行模式和断连恢复。扩展没有已证实的启动本机进程 API，服务必须由单独安装的用户态 kernel launcher/service 启动；不能假设 `fetch`、Node `child_process`、任意文件访问或私有宿主接口可用。

更新 2026-12-18：上段路由对象范围为较早的软件状态。现 standalone PCB-IR 路由可将观测到的 Track、Arc、Via、Copper region 外环和 Keepout 变成保守障碍；未建模铜层对象或未完整盘点的图元库存仍阻断自动路由。design.autoplan 对既有铜依然 fail-closed；实际宿主目录 API、插件采集、原生 DRC 和写回仍 NOT VERIFIED。

更新 2026-12-21：`design.autoplan` 的完整布局路径仍要求空铜板。另有显式 `incremental_locked_route` 模式复用 PCB-IR ratline pair 路由器，不调用布局器；要求完整当前捕获哈希、完整原生飞线对、所有组件同源 `locked=true`，并将现有铜作为障碍，输出仅追加的路由候选。它不证明全 Net 连通、与既有铜的连接、原生 DRC 或制造合规，真实宿主捕获/执行仍未验收。

更新 2026-12-28：routing.ir.plan 可选接收严格 hash/Board/capture 绑定的 tscircuit pcb_trace_hint bundle；只有用户提供的 (pcb_component_id, pcb_port_id)→PCB-IR component/pad crosswalk 唯一、Pad-Net 与当前 ratline pair 一致、坐标变换显式且提示点在板内时，才把有序 x/y 作为单共同铜层、零过孔的软 waypoint 候选。Via/层/线宽提示暂拒绝；任何不可行提示回退原 A* 路径，最终仍走现有独立 verifier。此为适配层与算法软件证据，不是 tscircuit/EDA 来源认证、真实宿主写入或原生 DRC。

### 模块划分与依赖方向

| 模块 | 职责与接口 | 依赖 / 当前状态 |
|---|---|---|
| 原生扩展 `extension/` | SDK 类型合同下的扩展入口、扩展 ID/版本、菜单、中文面板、当前范围捕获、PCB-IR 构造、模型校验任务状态/取消 | 冻结提交已通过完整官方 SDK 构建十项资源；面板、编辑器和代码合同测试通过，客户端导入/安装/启动尚未实测 |
| EDA Facade | 读取当前 project/board/焦点 SCH 或 PCB 身份、组件/Pin/Pad/Net 部分统计 | 当前只实现只读捕获子集；没有连接到面板的写入执行器；多项工程事实仍为 unknown |
| Extension UI | 当前目标信息、统计与覆盖状态、模型校验任务、连接和错误状态 | 基础面板行为由 DOM 合同测试覆盖；真实宿主行为和可见工程统计尚未实测；没有已启用的写入控件 |
| `KernelTransport` | TypeScript IPC 客户端实现官方 `SYS_WebSocket.register/send/close` 调用合同、配对/HMAC、任务请求/状态/取消 | `SYS_WebSocket` 方法声明和参数已在 Pro 4.1.126 安装端文档查询；客户端模拟合同测试通过；真实宿主 WebSocket 连接和 Origin/权限尚未实测 |
| Python Kernel Service | 本机 WebSocket、版本握手、认证、封套验证、单连接任务队列/事件/取消 | Python 单测覆盖 `model.validate`、用户输入 JSON 的 `geometry.evaluate`、用户报价输入的 `bom.cost.optimize` 及认证协议；进程安装/启动与来自真实 EDA 扩展的连接未实测。几何试算不证明输入图形来自当前工程，也不认证当前 EDA session、焦点文档或工程路径 |
| PCB Core | G0 事实类型、校验器、版本转换器；G1 PCB-IR V1 dataclass/JSON Schema、unknown/coverage/evidence 语义和输入目标绑定检查 | 软件模型与回归测试实现；各层 API 捕获完整度有限；这些测试不证明任意真实工程已完整建模 |
| 几何基础 `core/geometry/` | 确定性 Decimal 基础 shape、frame graph、关系谓词和精度/容差诊断 | `geometry.evaluate` 已通过认证软件 IPC 暴露，并可在面板用用户提供的 JSON 图形试算；输入不是工程自动提取图元，真实 EDA 宿主 IPC 尚未验证。该能力不实现 DRC、铜几何连通、完整铜区布尔或布局/布线 |
| JLCEDA Adapter | 将官方当前文档捕获转换为带 `observed/unknown/unsupported` 的 PCB-IR 子集 | 当前插件适配器只读；独立 CLI runtime 的已有能力不构成插件 IPC 写入通道，也不证明 IFrame 的目标绑定 |
| 独立验证器 | 检查原始目标、操作后几何、读回事实、保存与独立重开 | PCB-IR 结构/语义校验可在软件中运行；G1 写后独立验证尚未实现；不能用 handler 的 `valid` 代替 EDA 读回 |
| 本地任务记录 | 任务状态、事件序号、输入摘要和目标摘要 | Python 服务当前为进程内内存记录，未建立持久化回执库；不含 EDA 写入 attempt |

预期完整数据流顺序是：扩展核对 SDK 与目标身份 → 捕获事实并计算输入摘要 → Kernel Service 校验 IPC/schema 与输入声明的一致性 → Core 构造/校验 PCB-IR → UI 展示数据和 unknown → （待可信目标绑定可用后）用户授权一次 typed operation → 扩展复核目标并调用固定官方 API → EDA 读回 → 独立 verifier 校验 → 保存并在新会话重新读取。当前软件闭环已实现捕获子集 → PCB-IR 构造 → 通过 IPC 执行 `model.validate`、用户 JSON 输入的 `geometry.evaluate` 或单一 schematic target 的 `bom.cost.optimize` → 查询/取消纯计算任务；写入操作未暴露。几何试算的输入形状由用户提供，不代表当前工程图元；软件 IPC/面板路径虽有定向验证，真实 EDA 宿主 IPC 尚未验证，结果不等同于 DRC 或铜几何连通。目标摘要内的 `identity_sha256` 不会从 IR 重新认证；当前最多能报告 IR 原生 ID、版本及 evidence 捕获摘要与调用方 target 的**输入声明一致**，不代表 EDA 已认证身份、IFrame 所属 session 或工程路径。几何候选、执行结果、持久化结果是三个不同状态，不合并为一个 `done` 标志。

### 工程模型 V1 合同

PCB-IR V1 用独立版本化 JSON Schema 和 typed Python model 表示，不覆写 G0 `ProjectIR`。已冻结的 schema 标识为 `pcb-agent-project-ir/1`，并以 `schema_version`、适配器 ID、编辑器/API/SDK 版本及规范化负载摘要识别。G0 到 V1 的转换是显式、单向、保留审计的；没有来源证明的值不得被填成 observed。

模型至少包含：

逐 Net 路由尺寸必须绑定明确的 Net 适用对象和同次捕获证据：路由器保留每 Net 线宽、Track 净空、Via 外径、Via 净空与可用钻孔径，不把它们压成一个全局规则。已观测全局默认值对未覆盖的 Net 保持原值，Net-specific override 仅作用于目标；只有全局值未知且完整逐 Net 事实齐全时才为可保守聚合的路由规则生成摘要。Via drill 是精确尺寸，不按 Net 最大值合并。Track/Via 净空不低于已观测板边净空；Via drill 必须大于零且小于该 Net 外径。Net 身份、规则数值、单位或覆盖不完整时保持 unknown 并阻止路由；这只是 API/软件合同，不是宿主或 DRC 验收。

- Project、多个 Board、原理图文档/页和 PCB 文档，均使用命名空间化 `NativeIdentity(adapter_id, document_type, native_id)` 与内部 `entity_id`；不同 board/document 的对象 ID 不混用。
- Component、Symbol、Device、Footprint、Pin、Physical Pad、Net、明确的 PinPadBinding。每个 Pad 是独立实例，多对多 binding 可表达重复编号，不以 `pad_number` 当主键。
- 组件原生属性可选保留 API `component_type` 原始字符串和 `add_into_bom` 布尔 Fact，分别绑定字段证据；不解释类型枚举，`false` 与 `unknown` 不合并，旧 IR 记录允许缺失。
- Board outline、cutout/hole、机械边界、keepout、铜层、物理叠层、track/arc/via/copper region、禁布区、已知 rule 与原生 opaque rule。每种对象包含所属 board、frame、层/网络引用和读取证据。
- Component pose（位置、角度约定、镜像和板面）、lock/fixed 状态；Pad local 坐标、形状、孔径、层和尺寸。单位、角度正方向、原点、Y 轴方向和映射是否已验证都显式建模。
- `CoordinateFrame(id, kind, parent_id, to_parent, handedness, evidence)` 形成无环的 frame tree。至少区分 project、board、footprint-local、schematic-page 与 layer frame；不允许在缺少可验证变换路径时对点或形状做跨 frame 运算。
- 每个可缺失字段用 `Fact<T> = {status, value?, evidence_refs[], limitation_codes[]}`：`observed/derived/candidate` 可以带值；`unknown/unsupported` 不带臆造值；`conflict` 必须携带互相冲突的证据引用。集合的完整性另用 `Coverage{status, expected?, observed?, omitted_reason?}` 表达，因此空数组表示确知为空，不能表示“接口没读到”。
- EvidenceRef 绑定哈希、原生文档/对象、适配器、版本、采集批次和字段定位。私有绝对路径、会话 ID 和账号信息只出现在忽略目录回执中，不进公开样例。
- 网表成员和 NC 使用有身份的边/事实，不以字符串名称为唯一身份。引脚到焊盘若无法证明，就保留 `unknown` binding；不能按号码、显示名或 footprint 顺序推导。
- PCB Net 可选提供 `native_length_json`，原样保存当前捕获的 API 长度 JSON 值并绑定字段证据；其单位、EDA 计算含义及是否包含未布部分均未知，不能据此推导路由完成或连通性。旧 IR 未提供该字段时仍兼容。

Schema 校验为结构门槛，语义校验另检查引用完整性、跨 Board 污染、重复对象 ID、重复 pad 编号保真、binding 一致性、层/网络归属、单位维度、frame 连通、unknown 值约束与 evidence 输入摘要。所有诊断有稳定 code；不合法或不完整的工程对象不得静默丢弃。PCB-IR `Geometry.holes` 使用带证据状态的 typed ring 列表：`observed`/`derived` 的空列表表示已确认无洞，未知洞集合保持 `unknown` 且不得参与几何转换。`ir_geometry_to_polygon` 将有证据的外环与内环单向转换为确定性几何 `Polygon`，复用其环拓扑检查。当前 EDA 捕获适配器尚未生成 `holes` 字段；未读取的洞集合仍保持未知，不推断为实心区域。

### 接口契约清单

每条 IPC 消息都使用 JSON UTF-8 与封套 `protocol: "pcb-agent-ipc/1"`，通过 `SYS_WebSocket.send` 传输。认证在应用层握手中完成；WebSocket `protocols` 只协商子协议，官方没有赋予它 token/auth 含义。协议升级不能静默降级。

transport 的安全合同：服务只 bind `127.0.0.1`，不开放 LAN；连上后首个 app message 必须完成配对/版本握手，其他方法一律拒绝。用户首次在插件 UI 中确认与本地 kernel 配对，从用户态 launcher 界面复制/显示 256-bit 随机 pairing token 并粘贴到插件面板；token 只短暂存在 UI 内存，双方用 server/client nonce 做 HMAC-SHA256 proof，成功后只保留内存 session key，重放/跨会话 proof 被拒。token 不落日志、URL、持久化明文、证据回执或 Git；日志只记录 client/task ID 和摘要。服务在握手阶段检查 Origin（以三模式实测出的官方 extension origins 配置 allowlist），并以认证为主防线；Origin 检查不当作身份认证。产品默认端口选 `49621`，与官方 CLI Skill 示例端口 `49620` 区分；它不是系统保留端口。若绑定失败立即报 `service_port_unavailable`，不自动扫描端口/访问其他服务。只暴露健康、任务、模型检查及版本化 typed operation，不接受任意 URL、路径、命令或脚本。取消配对、服务重启、扩展卸载和用户切换均使旧 session 失效。注意：官方示例使用 `ws://`，HMAC 只验证对端/消息来源，不提供数据保密；loopback 不会跨网卡暴露，但不能保护数据免受同机有权进程或管理员的网络观测。只要该 threat model 不适用，就必须先实现并验收 `wss://`/可信本机证书或其他官方支持的保密通道，不能把 HMAC 写成加密。HMAC/配对实现基于 Python 标准库，但在实际握手与重放测试通过前不得宣称 authenticated。

```json
{
  "protocol": "pcb-agent-ipc/1",
  "kind": "request",
  "message_id": "uuid",
  "task_id": "uuid or null for handshake/readiness",
  "sent_at": "RFC3339 UTC",
  "deadline_ms": 30000,
  "target": {
    "adapter_id": "lceda",
    "editor_version": "observed version",
    "run_mode": "online|half_offline|offline|unknown",
    "project": {"native_id": "opaque", "identity_sha256": "..."},
    "board": {"native_id": "opaque", "identity_sha256": "..."},
    "documents": [{"kind": "schematic|pcb", "native_id": "opaque", "source_sha256": "..."}],
    "target_sha256": "..."
  },
  "operation": "health.get|session.hello|session.prove|task.submit|task.status|task.cancel",
  "payload": {}
}
```

`response` 消息复用 `protocol`，包含 `message_id`, `in_reply_to`, `task_id`, `status`, `result` 或 `{error:{code,retryable,details?}}`，`result` 与 `error` 只能有一个；`event` 消息包含 `message_id`, `task_id`, 单调递增 `sequence`, `event_type`, `occurred_at` 和 `payload`。`details` 不得携带未经脱敏的工程记录、绝对路径或认证材料。request/response 以 message ID 配对，任务去重以稳定 `task_id` + request SHA 配对，event 断连后按 sequence 补读。

| 接口 | 输入 → 输出 | 前置、后置与边界 | 稳定错误码 |
|---|---|---|---|
| `health.get` | 无工程敏感字段 → 服务版本、协议版本、ready 与基本能力 | 可认证前仅返回最小 readiness，不能透露工程/账号数据 | `unauthenticated`, `service_not_ready` |
| `session.hello` / `session.prove` | 插件/核心/协议/能力版本、nonce challenge、proof → negotiated versions 与临时 session | 不兼容 major 拒绝；nonce 单次有效、短期过期；认证后连接内身份固定 | `protocol_version_unsupported`, `client_version_unsupported`, `pairing_required`, `authentication_failed`, `replay_rejected` |
| `task.submit` | 唯一 `task_id`、固定任务种类 `model.validate`、`geometry.evaluate` 或 `bom.cost.optimize`、EDA target、输入 artifact digest、期限 → `TaskAccepted` | `model.validate` 要求 target 与 PCB-IR 的项目/Board/文档原生 ID、适配器/版本及 EvidenceRef 捕获声明一致；`geometry.evaluate` 使用用户提供的 JSON 图形作为输入，不代表图形来自当前工程。这些任务均不认证 target 的 `identity_sha256` 或当前 EDA 身份。相同 task ID + 请求摘要幂等返回原状态；同 ID 不同摘要冲突。离线 G0 比较仍使用原 CLI。 | `invalid_request`, `target_mismatch`, `capability_unavailable`, `idempotency_conflict` |
| `task.status` | task ID 与事件游标 → 状态、事件、结果引用 | 结果只引用受控 workspace 中带 SHA 的 artifact；不返回绝对路径 | `task_not_found`, `event_cursor_invalid` |
| `task.cancel` | task ID → `cancel_requested` / terminal receipt | 内核可取消纯计算；EDA API 调用一旦派发则不能声称 rollback。无法证明未派发时 terminal 状态必须是 `outcome_unknown` | `task_not_found`, `cancel_not_supported`, `outcome_unknown` |
| `project.read` task | 未来计划，当前未经 IPC 暴露 | 当前只读捕获由扩展面板本地执行；捕获数据随后作为 `model.validate` 输入 | — |
| `model.validate` task | 带摘要的 PCB-IR V1 → 诊断及覆盖率 | 核心执行结构与语义验证；不判制造通过，也不补造 unknown | `schema_invalid`, `reference_invalid`, `frame_transform_missing` |
| `geometry.evaluate` task | 用户提供的 JSON 几何输入与关系操作 → 确定性几何关系 | 几何计算试算；输入不是工程捕获图元，结果不是 DRC 或铜几何连通证据；软件 IPC/面板路径已定向验证，真实 EDA 宿主 IPC 未验证 | `geometry_invalid`, `target_mismatch` |
| `bom.cost.optimize` task | 单一 schematic target 与用户提供的 BOM 行、五项硬兼容事实、报价/阶梯、库存和采购量 → 原始/经济/稳定供应方案 | 确定性成本与候选排序；只有五项兼容事实全为 true 的替代候选可入选；报价按 observed/estimated/unknown 携带来源、币种、数量和时间；不联网核验、不改原理图，替换需用户确认；软件 IPC 有真实 Python 进程 loopback 测试，EDA 宿主尚未验证 | `bom_cost_input_invalid`, `target_mismatch` |
| `eda.apply` | 未来计划，当前未实现或开放 | 可信宿主目标绑定未解决前保持关闭；调用方提供 UUID、session/path 或 CLI inventory 都不能证明 IFrame 指向隔离副本 | — |
| `task.event` | task ID、单调递增 `sequence`、状态变更或结果引用 | WebSocket 消息按连接发出；客户端断连后使用 `task.status(after_sequence)` 补读事件。令牌、完整工程 UUID 和个人路径脱敏 | `task_not_found`, `event_cursor_invalid`, `deadline_exceeded` |

任务状态为 `accepted → running → succeeded|failed|cancelled|outcome_unknown`；中途可以发出 `cancel_requested`。`model.validate` 的 `succeeded` 表示校验执行完成，模型结论由 `result.valid` 单独表达。返回的 `input_target_claims_matched: true` 仅表示输入声明一致，`identity_sha256_revalidated: false` 与 `identity_caveat` 明确指出没有认证当前 EDA session、焦点文档或工程路径；它们不提供写入授权。transport timeout、断连或 IPC 结果丢失不能推导为失败、取消、回滚或可安全重放。

后续写入设计中的 typed `Operation` 采用封闭联合，不接收 JavaScript、shell、CLI 参数、文件路径、任意 method name 或模型生成代码。Core 只返回数据，Extension Host 负责可信 EDA 身份复核、隔离副本授权、执行及写后读回；当前未暴露此接口。日志记录协议版本、message/task ID、状态、摘要、耗时和错误码；令牌、原生凭据、私有工程值均不进公开日志。

### PCB 几何基础

几何实现放在 `src/pcb_agent/core/geometry/`，使用现有 `Quantity` 与 `Coordinate2D` 做互操作，但不直接把现有 frame_id 当成已经有变换语义。新 API 都要求输入 frame、单位、精度 profile 和证据状态。

首期类型：Point、Segment、Arc、AABB、Circle、Slot/Capsule、RotatedRectangle、Polygon-with-holes、Track、Via、CopperRegion。首期操作：单位转换、frame 变换与逆变换、旋转/镜像、bounds、point containment、segment-region relation、shape intersection 和 component clearance envelope overlap。重叠算法分 broad-phase bounds 与 narrow-phase shape predicate；数据不足或拓扑歧义返回 `unknown`，不将保守包围盒相交宣称为真实碰撞。

计算不得用二进制浮点值作为序列化事实。输入十进制使用有限 Decimal；适配器需给出真实原生分辨率/网格后，再确定 `PrecisionProfile` 的量化单位和容差。旋转使用角度规范化并由一个版本化确定性函数计算；所有舍入方向和最大误差写入策略。精度边界内“相交”或“分离”不能由单次舍入翻转；若误差区间跨越阈值，输出 `unknown: tolerance_unresolved`。矩阵变换保存 source convention、reflection/side rule 与 to-parent 顺序；奇异矩阵、frame 不连通、board 不同或单位维度不匹配一律拒绝。

第三方几何库暂不纳入运行依赖。原因是要先在可授权板集上比较双精度精度控制、曲线/offset/boolean 覆盖、Windows/Ubuntu wheel 构建、性能和逐依赖许可证；Context7 本轮超出配额，不据此宣称完成了 Shapely/GEOS 或 Clipper API/许可复核。首个可运行版本限定为上列基本谓词，任何新增内核要另立 ADR 并保留独立 verifier。此决定避免 G1 把 GPL 或未审传递依赖带进公开插件；若内建 Decimal 实现不能满足经过实测的操作精度，则几何库选择是 G1 的显式未完成门槛。

### 测试与安全验收

- TypeScript 扩展：严格类型检查；构建 `.eext`；检验扩展配置、entry、ID/版本、资源和发布排除清单；实际在目标客户端安装、升级、卸载并启动面板。
- IPC：不兼容 major、无认证、过期认证、重放/重复 task ID、idempotency conflict、大小/深度限制、未知字段、坏摘要、目标漂移、断连、超时、取消、服务重启、异常码和日志脱敏。
- 数据模型：Schema happy/negative 样例；未知/不支持/冲突 Fact；引用错误；重复编号 Pad；两块 Board 同号对象；跨层、镜像、多页面、hole、区块/规则 opaque；坐标 precision/frame/单位验证。
- 几何：变换与逆变换、复合顺序、镜像面、整角与任意角旋转、边界包含、相切/相交/分离、孔洞、空/退化 shape、阈值内外与误差带；验证跨平台输出稳定。
- EDA 集成：至少 G0 一例和另两例分别从实时工程读取；每例注明来源、授权、客户端版本、可读覆盖/unknown；隔离副本上完成一项器件 pose 修改与一项铜图元修改，保存后独立新会话重开并读回精确后置条件。只读测试不替代上述真实写入闭环。
- 双平台 CI：Windows 与 Ubuntu 分别执行适用软件测试、SDK/扩展构建、Python wheels、协议/几何和扩展安装包结构检查；平台专属 skip 与原因为明细，不把 mock 测试写成 EDA 通过。

## 二、技术选型表

| 选型 | 理由 | 备选 / 放弃原因 |
|---|---|---|
| 官方 `easyeda-api-sdk` + TypeScript | 官方扩展引擎、包结构、类型和构建器是发布 `.eext` 的基准；构建时锁精确版本及 lockfile，不依赖漂移的 `latest` | 手工重写 `.eext` package 或只用 JS 字符串脚本无法获得同等类型和 manifest 检查；确切版本以本机验证选定 |
| 现有 Python Core 作为本地计算内核 | G0 已有可运行模型、比较器和安全回执代码；无须重写成 Node，也不让模型代码接近 EDA API | 重做第二套核心或引入重型 Agent framework 会造成两份真值和额外依赖 |
| 插件 UI 只走 `KernelTransport` 抽象 | 约束 SDK 的网络/文件权限变化；运输协议与本地服务解耦，实测失败可替换 host adapter 而不改 task/schema | 不把产品依赖在未公开的网络调用、开发热更新通道或内部 Extension API 上 |
| IPC 使用官方 `SYS_WebSocket` + 严格 JSON/UTF-8 + 版本化 schema + pairing token | 4.1.126 安装端公开 API 支持 extension 主动连 `127.0.0.1` 的 WebSocket，并明确要求外部交互权限；应用层版本/身份/nonce可跨 Python/TypeScript共享 | 不用共享文件轮询或裸 HTTP；不使用开发热更通道；连接虽有官方接口，目标运行模式、权限提示和配对安全仍待真实扩展集成测试 |
| JSON Schema 与 Python typed model 并行 | 对外协议可由前端构建时验证，Python 侧独立进行结构和领域语义检查；版本演进显式 | 只依赖 TypeScript 类型不足以校验 IPC；Python dataclass 也不能约束 JS 输入 |
| Decimal + 显式 FrameGraph + 有界几何 API | 沿用 G0 量纲模型，跨厂商定义坐标/来源；第一阶段避免不必要的安装/许可成本 | 不让裸 float、像素坐标或 screenshot 变成设计真值；GEOS/Clipper 等须完成许可/精度评估再决定 |
| 只在插件端执行固定 typed EDA operation | 把 SDK 能力、当前焦点和用户确认留在 EDA 受控上下文；kernel/LLM 不取得 raw executor | Python 直接改 `.epcb2`、任意 invoke、raw eval 或把操作代码发回插件均不采用 |
| 结构化 JSONL/append-only operation receipts | 本地单用户规模足够，易检视、重放只读核验、归档摘要；保留 unknown attempt | 不先建数据库或消息代理；持久化介质/ACL 的跨进程安全仍要在实现中测试 |

## 三、接口契约清单

本节的路径和方法名是 **PCB-Agent 内部接口提案**，不是官方 API 承诺。

| 接口 | 合同 |
|---|---|
| `ExtensionLifecycle.activate()` | 按 SDK 正式 entry/激活 contract 启动，注册官方菜单，探测当前 EDA/服务状态；失败时禁用受影响命令、展示可操作错误，不阻止 GUI 卸载 |
| `ExtensionLifecycle.deactivate()` | 若当前客户端/SDK确有卸载/停用生命周期回调，取消可取消的本地纯计算任务、断开 IPC、清除内存 token；未验证回调前依赖连接失效/短期限约束，不声称一定收到停用通知，也不关闭用户文档或销毁用户 session |
| `EdaFacade.capture(target, fieldMask)` | 输入精确 project/board/schematic/PCB；前后读取 identity 或一致性 token，返回 `CaptureBundle`、coverage 和 evidence hash。target漂移或结构不一致返回错误 |
| `EdaFacade.apply(RegisteredTarget, TypedOperation, Authorization)` | 仅固定 allowlist；执行前 target digest 与保存副本 ownership 匹配，输出 attempt/operation receipt 与后置条件观察。任何异常均可能 outcome_unknown |
| `KernelTransport.connect(handshake)` | 正式 transport 的认证/版本协商；当前具体能力未实测，接口不能自行落成未经授权的 socket/HTTP 实现 |
| `KernelClient.submit/get/cancel` | 通过 IPC 管理任务；submit 需 task ID/input SHA/target digest；重复 ID 幂等；cancel 语义按任务当前操作类别处理 |
| `PcbIrBuilder.fromCapture(CaptureBundle)` | JLCEDA adapter 输入 → PCB-IR V1；保留全部 observability 和未知字段，不做规则推理 |
| `validate_pcb_ir_v1(PcbProject)` | 返回稳定诊断与覆盖矩阵；结构合法不等于制造或电气通过 |
| `transform_point(point, target_frame, FrameGraph)` | 要求唯一、无奇异的变换路径；返回带 target frame 与误差范围的 derived Point；无路径/跨Board返回错误 |
| `geometry_relation(a, b, PrecisionProfile)` | 返回 `disjoint|touching|intersects|contains|unknown` + 证据/误差界限；不将包围盒候选当 narrow-phase 结论 |
| `OperationReceipt` | `attempt_id`, target/input/operation hashes, dispatch state, before/after observations, native response, postcondition, persistence/reopen evidence, error code；不能证明未派发时不得使用 `not_dispatched` |

## 四、ADR 列表

### ADR-G1-001：保留 G0 IR，新增明确版本的 PCB-IR V1

**背景：** G0 `ProjectIR` 1.0.0 已用于兼容/验收；G1 新增多 Board、FrameGraph、具体几何、规则和状态字段将改变 JSON 形状。
**选项：** 原地破坏升级；继续临时扩展既有 arbitrary `Mapping`；新增独立 schema/model 和单向转换。
**决定：** 新增 `pcb-agent-project-ir/1` schema 与 typed Python model；保留 G0 decoder，并编写显式 G0→V1 converter。
**理由：** 基线可以继续重现；有意的缺失/unknown 不会被隐式升级。
**代价：** 维护 converter、两个 schema 和跨版本测试。

### ADR-G1-002：扩展负责 EDA 操作，Python 内核负责数据/计算

**背景：** G1 需插件直连当前工程并复用现有 Python Core，同时避免模型输出成为脚本执行器。
**选项：** 把所有逻辑重写进 TypeScript；让内核调用任意 EDA CLI/JS；扩展读取/执行 typed EDA 操作，内核只计算。
**决定：** 第三项；所有 EDA 读写由扩展 Facade 在当前确认目标下固定执行，Python 服务不持有 EDA 会话。
**理由：** EDA context/focus 与官方 API 能力属于宿主；G0 现有模型和校验适合脱离 EDA 重用。
**代价：** 需验证 async IPC 与一致性障碍；某些结果需在两侧来回传递。

### ADR-G1-003：使用官方 SYS_WebSocket 连接单独安装的本机内核

**背景：** 官方 API guide 的 `SYS_WebSocket` 对扩展开放并可指定 WebSocket URI，当前安装端参考例子绑定 `127.0.0.1`；方法明确要求用户启用扩展 external-interaction 权限。IFrame 没有当前参考的 message callback；`SYS_MessageBus` 作用范围是扩展内部；CLI SDK 热更 WebSocket 是开发工具。扩展没有官方进程启动 API。
**选项：** 自建 HTTP/fetch；扩展私自用 Node `child_process`；由插件调用官方 `SYS_WebSocket` 与单独安装的 Python kernel service 连接，应用层做配对认证。
**决定：** 第三项。`KernelTransport` 抽象仍保留，首个 backend 定为官方 `SYS_WebSocket`；用户态 launcher 单独安装/启动，扩展不得 spawn 未支持进程。运行模式和权限 UI 需在 Pro 4.1.126 真机验证。
**理由：** 复用当前版本公开支持的扩展通信 API，不借用开发端点或未声明的浏览器/Node能力；从安装层看，kernel 的启动和更新是明确、可签核的组件。
**代价：** 外部交互权限由用户开启；当前 API 无 header 参数，需 app-level nonce/HMAC；固定端口冲突要明确失败；正式服务和安装器需单独建设。

### ADR-G1-004：IPC 强目标绑定与未知写操作不可重放

**背景：** 插件任务可能跨工程切换、焦点变化和断连；写操作 timeout 并不表示 EDA 没有修改。
**选项：** 按 UI 当前 focus 重试；让内核发任意调用；每个 typed command 固定 target/input digest/attempt，结果 unknown 时阻断重放。
**决定：** 第三项；写入只在 registered copy，用户确认后一次派发，回读验证。
**理由：** 防止误写当前工程、重复画图或把失败伪装成成功。
**代价：** 恢复需要独立读取和人工理解，不能自动回滚。

### ADR-G1-005：坐标 frame graph 先于所有跨文档几何运算

**背景：** 现有 `Coordinate2D.frame_id` 只是标识，不能证明两个 frame 之间存在变换；SCH、PCB、Footprint-local 坐标有不同单位/方向。
**选项：** 假设单位一致；在 adapter 中隐式做坐标换算；保存显式 FrameGraph/仿射关系和证据。
**决定：** 第三项；缺少 frame 或转换来源时返回 unknown/error。
**理由：** 所有边界、pad 位置和碰撞计算依赖正确变换，错一面/一层会直接污染真实设计。
**代价：** V1 converter 需保留多个源坐标约定，并显式暴露未验证跨层关系。

### ADR-G1-006：几何核心先做有界的确定性谓词，不带入未经审计的运行依赖

**背景：** G1 需要基础 geometry API，但几何算法库涉及数值精度、开源义务和 wheel/插件分发成本；本次 Context7 查询额度已满。
**选项：** 直接引入 Shapely/GEOS、Clipper 或现有 IC placement library；只实现有明确定义的基本形状/谓词并将库选择作为评测 gate。
**决定：** 首期采用后者，以现有 Decimal 数据结构为接口，精度/容差配置和比较器版本化；越界或精度不够显示 unknown。选库需另行完成当前版本API、适用性、性能、依赖和LICENSE/NOTICE审查。
**理由：** 不把 PCB 尺寸/离散铜层问题转成未经验证的 IC 库假设；限制 G1 首个 geometries 子集。
**代价：** 首期形状类型少于完整 PCB 支持，需在用例发现不足时转 ADR 决策，不得静默扩展到近似算法。

### ADR-G1-007：硬证据字段与完整性分离

**背景：** 无数据、读数失败和经确认的空集合在 JSON 表面上容易混淆；G0 已定义 EvidenceStatus 并区分各类验证状态。
**选项：** `null` 与 `[]` 约定俗成；全局 evidence 摘要；每个事实使用状态、值、来源和 limitation，集合 coverage 独立。
**决定：** 第三项。
**理由：** unknown 不可静默归为空，也不可被计数相同掩盖。
**代价：** 序列化字段更长，schema 和 UI 需维护状态显示。

### ADR-G1-008：项目许可证未选择，产物不得代替负责人决定

**背景：** G0 项目未选许可证，第三方 SDK 与依赖许可证只覆盖各自组件。
**选项：** 推定 MIT/Apache；把 SDK 许可带入整个仓库；保持无项目 LICENSE 并给负责人提供候选对比。
**决定：** 第三项；项目无 LICENSE，`extension.json` 的 license 不得填入推定值，也不填 `UNLICENSED` 等额外法律表达。先实测 SDK 在字段空缺/省略时能否本地构建和安装；若工具强制要求，则只暂停写这个字段及其发布步骤，G1 代码、测试和本地验证继续。任何 SDK 引入保留 LICENSE/NOTICE 并做传递依赖审核。
**理由：** 这是权利人决策，不由架构设计者推定。
**代价：** 负责人明确选择前项目及 Marketplace package license 字段无法定案；这不阻挡未公开本地构建测试，若 Marketplace 审核强制具体许可则需负责人决定后才能提交。

## 实现前置门

1. 读取/重跑目标安装端的 `lceda-pro --help`、`doctor`、`mode query`，锁定 edition/client/bridge 与 extension SDK/API types 组合；不切换全局模式。
2. 在可安装的最小 SDK spike 验证 extension entry、菜单、IFrame/panel、生命周期、真实 project/document 读数、`SYS_WebSocket` 的 loopback 连接、扩展权限提示与错误显示；只运行在临时扩展与非私有空工程，记录安装、升级和卸载行为。
3. 由分开打包的 kernel launcher/service 开启 loopback WebSocket；通过 challenge、replay、Origin、mode、断连/重连和错误注入测试后，才能把 ADR-G1-003 标成实现通过。
4. 锁定可公开项目 UUID/Publisher/Extension ID 的生成与命名规则；测试 SDK 在 `extension.json` 省略/留空 `license` 时能否本地构建及安装。项目许可等负责人决定，不能把 SDK 的 Apache-2.0 默认值或 `UNLICENSED` 写成项目许可证；仅在发布工具强制时暂停 package license 字段和上架步骤。
5. 第一个公开 PCB-IR V1 schema 与样例通过不同语言校验后冻结；真实工程所有未知字段及两个额外案例的许可/来源进入 coverage matrix。

## 官方资料与可复用基线

- [嘉立创 EDA 扩展 API 指南](https://prodocs.lceda.cn/cn/api/guide/)、[SYS_WebSocket API 参考](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_websocket.html)、[扩展用户指南](https://prodocs.easyeda.com/en/api/user-guide/using-extension.html) 与 [官方 SDK](https://github.com/easyeda/easyeda-api-sdk)：SDK package/SDK source 应再锁提交、版本与 Apache-2.0；此前 G0 资料固定的 SDK 1.6.31 仅是 2026-12-07 的研究快照，不代表目前客户端兼容。安装/升级/卸载在当前官方文档中是 GUI 流程，没有承诺的安装卸载 API。
- SDK 类型包 `@jlceda/pro-api-types`：类型包版本独立于 EDA 产品版本；安装端方法签名和真实调用优先级更高。
- [G0 官方技术研究](research/lceda-api-research.md)、[CLI 研究](research/lceda-cli-research.md)：包含 Pro 4.1.126 的方法声明、IPC 风险点、运行模式和已有真实回执；读取摘要不等于本次重新运行。
- 当前 `src/pcb_agent/core/model.py` 的 `EvidenceStatus`、`Quantity`、`Coordinate2D`、`Pose2D`、Pin/Pad 分离和 `validate_ir` 可以作为纯 Python 基础复用；其 geometry mapping、原生 uuid 和 payload 仍不是完整 PCB-IR V1。
