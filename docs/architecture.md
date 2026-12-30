# PCB-Agent 架构

设计基线：2026-12-07，更新日期：2026-12-08，G0 迁移与重建阶段。来源提交、逐文件变换和许可由 [迁移清单](migration-manifest.json) 记录；旧实现与技术债见 [原项目审查](legacy-code-audit.md)。本文件同时描述当前代码和后续接口，标为“设计合同”的模块尚未实现，不能据架构图认定功能完成。

本文件记录 G0 完成时的架构与长期模块边界。已有可运行的 Python 包、工程数据类型、离线声明比较器、受限官方 CLI 包装和固定动作运行层。完整任务规划、约束编译、布局求解、布线求解、自主修复及经验学习仍是设计边界。Pro 4.1.126 的 Device 文件索引路线、原生保存、独立会话重开及完整19文件核验已通过 G0 工程验收；具体限制见 [G0 验收报告](g0-acceptance-report.md)。当前阶段经用户授权进入 G1，在 `codex/g1-native-plugin` 上推进原生扩展与工程数据底座；新的接口设计见 [G1 架构](g1-architecture.md)，实现状态见 [G1 验收台账](g1-acceptance-report.md)。这些规划不表示模块已完成。

## 一、架构总览

### 模块与依赖

```mermaid
flowchart TB
    UI[用户交互与任务管理] --> AG[Agent Runtime：理解、计划、策略]
    AG --> CU[电路理解]
    AG --> CN[约束管理]
    CU --> IR[工程核心与统一 IR]
    CN --> IR
    AG --> PL[布局候选生成]
    AG --> RT[布线策略与候选生成]
    PL --> IR
    RT --> IR
    PL --> CN
    RT --> CN
    AG --> EX[确定性执行协调器]
    EX --> PORT[EDA 操作合同与操作围栏]
    PORT --> LC[嘉立创适配器]
    PORT -. 后续 .-> KC[KiCad 适配器]
    LC --> EDA[官方编辑器与原生工程]
    KC -.-> EDA
    EDA --> CAP[重新采集与内容寻址证据]
    CAP --> VE[独立验证器]
    IR --> VE
    CN --> VE
    VE --> QE[质量评价]
    VE --> AG
    QE --> RE[有界修复与优化]
    RE --> AG
    QE --> XP[已签核经验]
    XP -. 仅提供软建议 .-> AG
```

图中是职责依赖与数据流；不表示每个方框已经有代码。工程核心不导入 EDA、LLM、CLI 或宿主 MCP。适配器与验证器依赖核心类型，任务层通过合同调用它们。优化器不能取得编辑器会话或文件写权限；验证器不复用优化器的“合法”标志作为判定依据。

| 模块 | 职责与输入输出 | 当前状态 / 实现边界 |
|---|---|---|
| 用户交互与任务管理 | 记录目标、范围、授权、验收门槛、预算；输出版本化任务 | `__main__.py` 仅提供诊断、文档查询与离线比较 CLI；长期任务服务未实现 |
| AI Agent Runtime | 电路意图解释、任务分解、策略选择与失败解释；输出具名计划 | 当前宿主承担编排；`FixedRuntime` 是受限 EDA 执行器，不是自主 Agent |
| 统一工程核心 | 工程、Board、SCH、器件、逻辑 Pin、物理 Pad、Net、量纲、坐标框架、证据 | `core/model.py` 已迁入；完整格式适配器和所有语义转换未迁入 |
| 电路理解引擎 | 从结构化电路图与已核验资料提功能块、信号角色和候选约束 | 合同设计；旧启发式仅审查，不把名称猜测转为电气事实 |
| 工程约束管理 | 维护硬约束、适用条件、冲突、未知和软目标；输出冻结规则包 | 核心已有 `ConstraintReference`，尚无完整规则表达式、编译器与求值服务 |
| 智能布局引擎 | 在冻结问题和规则上生成位置/姿态候选、不可行原因和目标分量 | G0 不实现、不迁入旧 G1 搜索执行路径 |
| 智能布线引擎 | 选择路由策略，管理网络范围、作业与候选；优先复用已验证官方引擎 | G0 仅研究；不把旧版路由成功视为本版后端能力 |
| 质量评价引擎 | 先报告硬门槛，再列连通、几何、制造和软质量的独立结果 | 已有声明比较；综合评价服务未实现 |
| 自主修复与优化 | 将已定位问题转为受限修复计划、回归和停止条件 | 合同设计；无任意 JS、无限重试或自主放宽规则入口 |
| 设计经验学习 | 保存已核验成功/失败的条件、策略、成本和来源，检索软建议 | 合同设计；没有从原私有工程批量吸收数据或训练模型 |
| EDA 统一适配层 | 能力探测、身份转换、原生读取、受限执行、保存与重开 | 嘉立创已有部分实现；KiCad 尚未接入 |
| 独立工程验证 | 从新采集证据核对身份、声明、全部 Pad、NC、保存/重开和适用规则 | 离线比较可运行；当前目标的真实声明、实例及保存/重开/完整性联合G0已PASS，通用几何与规则验证未实现 |
| 测试与评测 | 合成合同、历史回放、包安装、真实 EDA 和后续留出板评测分层 | Python/Node 定向测试存在；结果不能互相替代 |

### 当前目录与迁移边界

| 路径 | 当前责任 |
|---|---|
| `src/pcb_agent/core/model.py` | IR 1.0.0 数据类型、序列化、摘要与结构验证；保存未解释原生记录及转换审计 |
| `src/pcb_agent/adapters/lceda/cli.py` | 有界、无 shell 的 `doctor`、会话列表及精确文档查询；严格 JSON 封套检查 |
| `src/pcb_agent/adapters/lceda/connectivity.py` | 旧比较器的声明级核心；不单独承担完整实例身份认证 |
| `src/pcb_agent/adapters/lceda/g0_capture.py` | 有界读取、独立身份预检、六类采集输入的哈希绑定与离线比较 |
| `src/pcb_agent/adapters/lceda/device_file_evidence.py` | 已集成并实测的 Device 文件证据验证器；从原始动作与归档重算精确索引关联，不重放 `.elibu` |
| `src/pcb_agent/adapters/lceda/runtime.py` | 固定动作哈希检查、参数白名单、私有不可覆盖回执、任务会话及隔离副本登记、写入围栏 |
| `src/pcb_agent/adapters/lceda/actions/` | 经审查的嘉立创固定动作与 manifest；包含只读设计观察、焦点切换和需额外门槛的写动作 |
| `src/pcb_agent/__main__.py` | 面向使用者的诊断与离线比较入口，只输出安全摘要 |
| `tests/`、`examples/` | 合成合同与负向案例；不包含私有真实板快照 |
| `local/` | Git 忽略的真实工程、副本登记、采集、完整差异、会话与恢复回执 |

`EdaAdapter.read(source) -> ProjectIR` 和 `NetlistAdapter.read(source)` 已是核心 Protocol，但尚未形成完整可互换的会话/写入后端。不要让后续代码直接依赖 `FixedRuntime` 的嘉立创动作名；先在下述操作合同后封装，再增加第二个 EDA。G0 不为此提前引入插件注册框架、消息队列或远程服务。

### 数据与事实分层

1. **源事实保留。** `ProjectIR` 绑定源字节 SHA、原生 payload SHA、编辑器版本、原生文档与转换审计。无法解释的记录保留为 opaque/unknown，保留字节不代表已经理解其制造或电气语义。
2. **逻辑与物理分离。** `SchematicPin`、`PhysicalPad`、`PinPadBinding` 分别表示逻辑引脚、物理实例和映射证据。相同焊盘编号的多个物理 Pad 各有身份，不能压成一个字典项。显式 NC 必须来自原理图实例证据；空网络不能自动转为 NC。
3. **身份先于比较。** 适配器保留工程/Board/SCH/页/PCB 的原生身份和转换映射；组件的位号、Unique ID、Pad 父组件必须一致且无歧义。后续跨 EDA 使用带命名空间的源身份映射，不能假设不同格式里的 UUID 相等。目前 IR 的若干 `*_uuid` 及 `native_payload` 字段是迁移兼容结构，仍需逐步隔离厂商语义，不能声称完全消除了 Pro 耦合。
4. **量纲与坐标明确。** `Quantity` 使用有限 Decimal 和量纲；`Coordinate2D` 带 `frame_id`，`Pose2D` 保留角度约定和镜像信息。转换由适配器按当前文档实施。现有类型并未自动证明两个 frame 等价；任何跨 frame 几何运算还需显式、可验证的变换合同。
5. **证据状态不当置信概率。** `observed`、`derived`、`candidate`、`unknown`、`conflict`、`unsupported` 表示来源性质。`observed` 也不自动意味着完整、最新或可制造；每个验证仍绑定精确输入和适用范围。
6. **硬门槛与软优化分离。** 硬约束判定为满足、违反、未知或明确不适用；需要的硬条件未知即阻断相应执行/验收。只有全部适用硬门槛满足，才比较线长、过孔、拥塞、运行成本等软目标。经验和 LLM 输出不能改原理图、删网络、伪造 Pad 或调整规则以提高分数。

### 执行与验证闭环

任务层依次冻结输入与规则、探测能力、登记副本、读取、生成计划、独立预检、执行一次、读回、保存、独立重开与重新验证。每次候选、执行和验证分别绑定输入 SHA；候选经修改后必须重新验证，不能沿用旧结果。

EDA 的“读”仍可能切换页签或焦点；`open_project_*` 不能标为没有环境副作用。几何写入、工程创建/导入、原生保存和 fresh DRC 则分别声明操作类别，只有登记隔离副本和任务拥有会话才能执行受限原生写入。用户已有窗口可以在授权范围内观察，但不把能连接该窗口视为可保存、关闭或修改设计的授权。

同一原生目录的写入采用持久化操作围栏，跨动作、会话和 Runtime 实例共享；不同代理不能绕过该目录的未知操作。派发前保存 attempt、目标、参数、动作 SHA 和写前登记；业务成功并完成读回/重新登记后才追加确认。CLI 超时、异常或缺返回值不表示回滚，未知状态进入恢复流程，后续写入保持阻断。当前没有通用自动解锁或自动回滚入口；恢复须先只读确认真实状态，再追加可审计恢复证据。

运行模式是**会话观察结果**。本机 4.1.126 的已有 GUI 与新建 headless 会话表现可能不同，不能由一次 `mode query` 推断所有窗口。路径存在、`exists=true`、有方法签名和 `readFileFromFileSystem` 返回有效 File 也是不同证据。G0 观察到读取返回 undefined 和 CLI 脚本体 1 MiB 限制，不能通过猜路径、切全局模式或无界脚本绕过。

独立验证至少有三种独立性：比较逻辑不信任执行器自报成功；保存后使用独立新会话重新采集；以后几何与规则 verifier 不复用求解器的代价函数作为真值。新会话仍使用同一官方 EDA 引擎，属于会话与状态隔离，不等同于第二种 EDA 或独立物理 oracle。

G0 的最低退出证据为真实目标的 **14 器件、84 逻辑 Pin、96 物理 Pad、19 个非空网络、8 个显式 NC**，逐项声明一致、原生保存确认、独立会话重开及完整性复比。数量相同只是必要条件。旧 Pro 4.1.100 回放、合成样例和 `live_capture` 标签均不能替代当前 Pro 4.1.126 的调用链。DRC、飞线、铜几何、制造与功能分别报告；一个尚未布局布线的 G0 迁移工程不能因声明完整就被描述为可制造整板。

## 二、接口契约清单

### 已实现的 G0 接口

以下名称对应现有代码。错误为安全的稳定类别，完整原始响应只保存在 `local/`；调用者不能依异常文本猜测设计是否已变更。

| 接口 | 输入 / 输出 | 前置与边界行为 | 错误与副作用 |
|---|---|---|---|
| `validate_ir(project)` | `ProjectIR -> tuple[Diagnostic, ...]` | 检查摘要、引用、重复身份、显式 NC 来源和转换审计 | 返回诊断，不修正数据；不是电气/制造认证 |
| `decode_project_ir` / `decode_ir_artifact` | JSON 字节或字符串 -> `ProjectIR` | schema 必须支持；artifact 封套还检查 canonical payload SHA | 结构或摘要失败抛 `ValueError`；不读取 EDA |
| `OfficialCli.doctor/sessions/documentation` | 可执行程序、超时、精确 class/method -> CLI 封套 | 无 shell、只读命令白名单；外层 `ok` 必须为布尔 true，仍需业务字段检查 | `cli_timeout`、`cli_reported_failure`、`invalid_json_envelope` 等；帮助纯文本目前不符合此 JSON 包装合同 |
| `read_json_artifact(path)` | 本地 JSON 路径 -> `JsonArtifact(value, sha256, size)` | 单次有界读取后同字节解析/哈希；默认每份不超过 8 MiB；拒绝重复键、非有限数、过深结构 | `capture_artifact_size_invalid`、`capture_duplicate_json_key` 等；无设计写入 |
| `compare_capture(input_artifact, reference?, manifest?, workspace?, source_roots?)` | 六类输入及可选来源/回放清单 -> `pcb-agent-g0-comparison/1` | 先验证非空共同工程、唯一实例与父关系，再比较声明多重集；非合成 manifest 要求完整实例身份 | 不匹配输出 `status=fail`；坏输入抛 `CaptureError`；始终不自认 fresh EDA、save 或 reopen |
| `verify_capture_manifest(...)` | `pcb-agent-g0-capture/1`或显式`/2`与规范化输入 -> 来源链摘要 | 六来源的 path/size/SHA/可选 JSON pointer 逐项匹配；默认仅 `local/`，额外根须明确授权 | `capture_source_digest_mismatch`、`capture_source_outside_authorized_roots` 等；`live_execution_authenticated=false` |
| `FixedRuntime.invoke(name, session, arguments, allow_save=False, allow_write=False, allow_drc=False)` | 固定动作名、精确 session、白名单参数 -> 业务对象 | action manifest 字节校验；必需字段及身份校验；额外参数拒绝；save/create/fresh DRC 还需副本、ownership 和围栏 | `fixed_action_hash_mismatch`、`runtime_action_required_arguments_missing`、`native_write_requires_registered_owned_copy`；读或写由具体动作声明 |
| `FixedRuntime.open_blank / close_owned` | 无参数 / 任务 session -> 新 session / 关闭回执 | 新身份不得出现在调用前清单；只认有回执的 CLI headless 任务会话；关闭后复查 | `fresh_session_identity_not_confirmed`、`refuse_close_unowned_session`；不关闭用户窗口 |
| `FixedRuntime.import_pinned_archive(...)` | 任务空会话、精确本地归档及 SHA、目标目录、显式写标志 -> 导入结果 | 只允许 G0 指定归档和新目标；构造脚本先受 1 MiB 上限检查，再登记派发；不自动拆包或重试 | `pinned_archive_exceeds_cli_code_limit`、`pinned_import_target_not_fresh`；该入口不保证大归档可导入 |
| `FixedRuntime.open_native_copy(registration_reference)` | 本地不可变副本登记引用 -> 独立新 session | 精确 `local/g0/native-project`、唯一原生索引和文件树 SHA；旧任务会话须关闭且路径不在其他活动会话；重开后核对CLI返回的`path`与工程身份 | `registered_native_copy_changed`、`native_reopen_requires_old_session_closed` 等；仅重开受登记副本，不授权导入任意外部工程 |

受限 Runtime 与固定动作的实现正在随 G0 回归加固；某接口存在及合成测试通过不等于它已在目标工程通过。具体动作参数以代码的 `ACTION_FIELDS`、`OPTIONAL_FIELDS` 和动作 manifest 为准，避免在通用核心复制一份漂移的厂商参数表。

当前六类比较输入固定为 `schematic_netlist`、`pcb_netlist`、`physical_components`、`physical_pads`、`schematic_pins`、`library_bindings`。缺项、冲突、重复身份和不能解释的额外 Pad 不得用默认空集合掩盖。旧无 Unique ID 的合成例子可作为声明例子，但必须报告 `identity_verified=false`。

### Device 文件证据合同（第二里程碑已验证）

官方 `SYS_FileManager.getDeviceFileByDeviceUuid` 已在登记目标上返回全部 8 份 `.elibz2`，读取前后 19 文件原生清单一致。生产验证器在独立重开的会话重新采集并验证各归档 `device2.json` 的 Device、Symbol、默认 Footprint 和工程路径，完整比较取得 PASS。原始 `LIB_Device.get` 的 8 组、24 次 Error 调用与零成功结果继续保留。详情见 [库身份兼容性研究](research/library-identity-compatibility.md)。

新路线使用 `pcb-agent-g0-capture/2`，保留六类输入，增加 `library_observation_reference`，绑定未改写的原始库观察动作。每个 `library_bindings` 行只新增以下证据引用；路径均相对于受控本地工作区，真实值不进入公开示例：

```text
device_file_evidence.schema_version = "pcb-agent-device-file-index/1"
device_file_evidence.action_reference = {path, size, sha256}
device_file_evidence.archive_reference = {path, size, sha256}
```

`verify_device_file_evidence(*, payload, target, library_observation_reference, workspace) -> VerifiedDeviceFileBindings` 从本地引用重新读取原始动作和归档，独立重算目标的 14 器件、8 个精确 Device/选定 Footprint 组合及全板关联摘要。删除新增证据字段后的库行必须逐项等于原观察；Symbol 与选定 Footprint 的成功 getter attempt 必须返回请求的精确 UUID。文件动作还须匹配目标、工程库 selector、全板绑定摘要，原始 Base64 与归档字节、大小和 SHA 必须一致；不能信任预先填写的索引或 `verified=true`。

验证器有界解析 ZIP 和 `device2.json`，核对唯一 Device、工程路径、Symbol、默认 Footprint，以及单一默认 Symbol/Footprint 条目的精确身份、路径和文档类型。`.elibu` 仅保留字节与摘要并视为 opaque，不解析或重放其库日志，也不要求其中出现 DEVICE DOCHEAD。器件默认 Footprint 和原理图实例选定 Footprint 分别保存；目标中 3 个默认选择与 5 个显式覆盖属于本次观察，不能把默认值改写成选定值，也不能推导为其他工程的通用比例。覆盖必须保留原理图实例来源并通过比较门槛。

新比较路线显式报告 `device_resolution_route="device-file-index/1"`。比较器仅接受验证器生成且绑定全部六类比较输入摘要的 `VerifiedDeviceFileBindings`，输入改变后旧证明失效；普通字典或调用者成功标志不能取得同等权限。旧 `capture/1` 保持其语义和原结果哈希，不自动回退到文件路线，不改写失败的 getter。此路线只证明所述索引关联：库 owner 与通用 Pin→Pad 映射仍为 unknown，离线输出的 live、save、reopen 认证仍为 false；实际保存和重开须引用各自的真实运行证据。

软件验收已覆盖错 UUID/工程/目标、原观察改写、摘要或归档变更、危险或重复 ZIP 路径、重复 JSON 键、超限输入、多索引、缺失覆盖来源、CRC损坏和跨六项输入挪用证明等失败情况。新封套的真实目标完整比较结果 SHA-256 为 `cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d`；保存/重开/完整性联合回执为 `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`，独立审查复核全部55项引用大小与哈希。

### 后续通用合同（尚未实现）

下列是实施边界，不是现有 Python API 或 MCP 工具承诺。采用 Python Protocol 与版本化 JSON 记录即可起步；增加实现前先定义 schema 和正反样例。

| 合同 | 入参 -> 出参 | 必须满足的后置条件 / 错误 |
|---|---|---|
| `TaskService.submit(TaskSpec)` | 目标、授权范围、输入引用、验收门槛、预算 -> `TaskRecord` | 任务绑定输入/规则版本；缺必需工程输入返回 `required_input_unknown`，不填造默认值 |
| `Planner.plan(TaskRecord, CircuitFacts, CapabilityProfile)` | 已冻结事实、能力、预算 -> `Plan` | 每步有具名操作、目标、前后条件、风险类别和验证方法；LLM 无权提供可执行 JS、修改硬门槛或直接调用 EDA |
| `CircuitUnderstanding.analyze(ProjectIR, SourceRefs)` | 原理图事实与已授权资料 -> `CircuitFacts` | 推断保留 evidence 与 candidate/unknown；对同名网络、器件角色或电源意图的歧义返回冲突 |
| `ConstraintCompiler.compile(ProjectIR, RuleSources, Intent)` | 制造/器件/机械/电气来源与意图 -> `FrozenConstraintSet` | 每条含 ID、版本、量纲、适用条件、hard/soft、来源与求值器；冲突返回 `hard_constraint_conflict`；经验不能覆写 hard |
| `ConstraintEvaluator.check(subject_sha, FrozenConstraintSet)` | 冻结对象与规则 -> 各规则的满足/违反/未知/不适用结果 | 必需 hard 未知返回不可执行；不得把 unknown 平均成可接受分数 |
| `PlacementSolver.solve(PlacementProblem, ConstraintSet, Budget, Seed)` | 几何/网络/固定器件及规则 -> `CandidateSet` 或不可行证据 | 候选仅数据，无 EDA 句柄；记录 seed、资源预算、完整目标分量和全部硬门槛；超时返回最佳已验证候选或无候选 |
| `RoutingService.plan/run(RouteProblem, CapabilityProfile, Budget)` | 精确网络、层、via/规则和后端配置 -> 路由计划/作业回执 | 优先采用已实测原生作业；只在终态、完整结果、读回一致时确认；`job_outcome_unknown` 阻断重放 |
| `EdaReadPort.probe/capture(TargetRef, CaptureSpec)` | session + 原生身份映射 + 所需事实 -> `CapabilityProfile` / `CaptureBundle` | 能力绑定产品、编辑器/CLI/API版本、会话模式、工程类型、方法及参数；焦点漂移返回 `target_changed`，缺字段为 incomplete |
| `EdaMutationPort.apply(RegisteredCopy, OperationPlan, PreflightReceipt)` | 精确副本、冻结基线与动作 -> `OperationReceipt` | 目标/规则/候选 SHA 都须匹配；派发前持久化 attempt；确认或 outcome_unknown，绝不默认为原子事务 |
| `EdaPersistencePort.save/reopen(...)` | 已登记副本和当前状态 -> `SaveReceipt` / 新会话 `CaptureBundle` | save 的业务确认、持久化屏障与磁盘证据分开；reopen 不能复用旧 session/capture；任一缺失为 `persistence_unconfirmed` |
| `IndependentVerifier.verify(ExpectedFacts, CaptureBundle, ConstraintSet)` | 原输入、重新采集及规则 -> `VerificationBundle` | 分别验证身份/Pin/Pad/Net/NC、几何/规则、保存/重开；每项绑定采集 SHA 与 verifier 版本；不调用优化器自评 |
| `QualityEvaluator.evaluate(VerificationBundle, Metrics)` | 各门槛结果、单位化指标 -> `QualityVector` | hard 未通过先报告不可行；仅对可行候选给软指标和 Pareto 比较，不生成掩盖失败的单一总分 |
| `RepairPlanner.propose(FailureBundle, Budget)` | 可定位错误与可执行能力 -> 有界 `RepairPlan` | 只能修改授权目标/参数；同因重复、预算耗尽、未知写入或硬约束冲突时停止；每次修复重验 |
| `ExperienceStore.record/query(ReviewedOutcome / Context)` | 已签核案例/上下文 -> 带来源的软策略建议 | 保留成功与失败、适用板类、版本、规则、成本和许可；未验收案例不晋升，私有 CAD 不默认用于训练 |

通用 `TargetRef` 至少包含 adapter ID、session、project/Board/document/page 的源身份映射与预期版本；完整值仅存本地。`ArtifactRef` 包含相对受控根的路径、字节大小、SHA 和 schema；哈希认证内容一致性，不认证作者、权限或执行来源。`OperationReceipt` 应区分 `not_dispatched`、`confirmed`、`partial`、`outcome_unknown`，记录最后阶段和已知产物身份。若底层不能证明“未派发”，不得回退到 `not_dispatched`。

### 非功能合同与验证

- **并发：** 研究、审查与不同文件实现可由多代理并行；同一工程目录的原生写入及会话切换由一个协调者串行。布局求解未来可按 seed 并行，但候选聚合应与完成顺序无关；线程数不提高 EDA 写并发。
- **资源：** 当前传输输出总量默认 2 MiB、CLI 脚本上限 1 MiB、参数有界；不能把资源超限解释为空结果。求解性能目标需在 G0 后以已授权板集测量，本阶段不承诺论文速度或整板成功率。
- **持久化：** 私有回执写入新文件并同步磁盘；符号链接、junction/reparse 路径不得绕过 `local/` 边界。操作围栏需可跨进程识别；当前本地哈希链并非抗恶意本机管理员篡改的数字签名。
- **发布：** wheel 包须包含所有动作与 manifest，在隔离安装环境重新验证字节；CI 合成测试不连接账号或私有 EDA 工程。Git 只保存代码、公开可授权例子、总结与证据摘要。
- **测试：** 合成验证数据形状、身份冲突、丢 Pad、NC、未知写入与错误传播；历史回放验证迁移算法一致性；真实 EDA 验证当前版本行为、保存和独立重开；三层结果单列。
- **冻结基线 CI：** 最终 push run [47910697464](https://github.com/hajimi1214/PCB-Agent/actions/runs/47910697464) 精确绑定 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06`，两平台 SUCCESS。Windows Python172全部通过，Ubuntu Python169通过并skip3项 Windows 专属测试，两平台 Node 各235/235；迁移/动作哈希、wheel隔离安装、3案例与公开/历史扫描均成功。旧 `046f6fa` Windows fixture 失败、`f55fa9e` 的同SHA startup_failure、HTTP403 rerun 和 Actions 事故历史仍保留于[G0报告](g0-acceptance-report.md)。G1 CI 须另行增加扩展、协议、模型与几何检查，不能用此 G0 CI 替代。
- **可迁移：** KiCad 后端以后通过官方 CLI/IPC 的已核验版本接入。DSN/SES、厂商 archive、native directory 不共享“通用文件”语义；任何转换都须记录损失并做往返比较。

## 三、技术选型表

| 选型 | 理由与适用条件 | 备选 / 暂不采用原因 |
|---|---|---|
| Python ≥3.11、标准库、dataclass/Protocol | 现有模型和比较器可审查复用，G0 无运行时第三方依赖；纯函数便于离线重放 | 不先引入 Web 服务、重型 Agent 框架或通用插件容器；尚无部署规模需求 |
| Decimal + 显式单位/frame + 版本化 JSON | 避免量纲混算，记录稳定输入；保持人可审查的互操作边界 | 不把裸 float/像素/截图坐标当工程真值；几何内核精度策略待真实算例确定 |
| 本机官方 CLI + 哈希固定动作 | 官方能力负责工程、图元、保存与检查；项目负责目标、约束、恢复和验证 | 官方 Source 仅在本机签名和实测支持时采用；PCB Source unknown 不兜底到任意脚本或私有格式改写 |
| 有界 subprocess、`shell=False` | 明确可执行程序与 argv；参数不拼 shell；支持可靠输出/超时记录 | 不提供任意命令、raw JS/eval；UI 仅用于确实缺少可用官方接口的受控步骤，须重新读回验证 |
| 本地文件证据与不可覆盖回执 | 当前单机研发规模下可复现且易保密；摘要关联源/候选/结果 | 暂不建数据库、对象存储或分布式队列；未来查询量需要时建立可再生索引，原始证据仍不可覆盖 |
| 默认以官方原生引擎执行底层能力 | 减少重复开发；每个方法/引擎配置仍需当前版本真实测试 | FreeRouting 作为可选的本机 CLI SES 候选后端：独立进程、由 EDA 导出 DSN、不捆绑 GPL-3.0 引擎；当前不导入 EDA、不替代 PCB-Agent 路由或独立复核 |
| 硬门槛 + 多目标向量 | 安全与工程条件不会被线长或模型分数抵消；方便解释取舍 | 不用单一加权总分批准设计；SA/A*/协商拥塞仅为待评估子问题算法 |
| Python unittest + Node 合成动作测试 + 独立真实回归 | 不同层能定位身份、动作和环境兼容问题；保持真实验收不可替代 | 不以 mock 覆盖率或旧版成功率衡量当前整板工程质量 |
| KiCad 外部 CLI/IPC 作为未来边界 | 已研究官方方向，可保留原生 ERC/DRC/导出能力并减少共享内存耦合 | 当前不安装、不实现第二后端；进程边界不免除 GPL/数据许可审查 |

SDK、CLI、文件格式和外部算法的版本/许可依据见 [API 研究](research/lceda-api-research.md)、[CLI 研究](research/lceda-cli-research.md)、[算法研究](research/pcb-algorithm-research.md) 与 [FreeRouting 候选适配](freerouting-candidate.md)。作者或厂商报告的性能不作为本项目选型后的实测收益。

## 四、ADR 列表与待决问题

完整背景、备选、代价与验证要求见 [技术决策记录](technical-decisions.md)。稳定编号包括 TD-001 核心与适配器、TD-002 官方 CLI 与固定动作、TD-003 真实迁移来源、TD-004 实例身份和多重集、TD-005 许可证、TD-006 证据等级、TD-007 硬约束、TD-008 操作围栏、TD-009 异步与保存重开、TD-010 会话能力配置、TD-011 原生引擎与算法边界、TD-012 最小运行栈、TD-013 测试分层、TD-014 私有数据与发布、TD-015 经验与修复、TD-016 schema 演进、TD-017 Device 文件独立证据路线。

当前 6,482,920 字节目标归档已通过分块传输导入登记本地原生工程；原生保存与独立会话重开的精确路径、19 文件清单及就绪观察已有回执，不再将这三项笼统列为未获得能力。直接文件系统读取失败、单脚本 1 MiB 限制及窄 `import_pinned_archive` 入口限制仍如实保留，成功的分块路线不扩展为任意文件导入承诺。

Device 文件路线的完整比较与保存重开后的完整性验收已在本目标通过；库 owner、通用 Pin→Pad 映射继续明确为 unknown。实时 Source 是焦点文档投影，原生磁盘文件含多个文档、META及派生/占位记录，两者不作整流等价结论；本次完整性依据逐Pin/物理Pad声明比较和保存前后、重开后全部19文件字节一致，未删除记录以构造等价。IR sidecar、规则表达、坐标变换和几何容差等通用能力仍属于后续设计，不能从当前G0窄验收推导实现完成。
