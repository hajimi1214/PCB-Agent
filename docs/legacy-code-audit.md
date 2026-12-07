# 原 PCB 项目审查与迁移资产清单

审查日期：2026-12-07。来源为 [hajimi1214/PCB](https://github.com/hajimi1214/PCB)，固定提交为 `3f7712a78d2478a82b8379d508c33fb77213727b`。本报告中的源码行号均指该提交；源工作区的未提交更改和未跟踪模块不纳入该迁移基线。审查只读取原仓库，测试在 PCB-Agent 被忽略的独立源码快照中执行。

审查方式为全部核心模块的结构、依赖、入口及测试清点，关键数据路径和失败恢复代码人工阅读，历史提交与阶段报告交叉核对，以及定向运行。它不是所有历史版本逐行形式化证明，也不把本轮辅助代码测试计作真实 EDA 工程验收。源提交下的 34 个工具 Python 模块、59 个固定 EDA JavaScript 文件、31 个 Python 测试文件均已建立字节哈希清单；静态发现 683 个 `test_` 方法。相关目录和报告共 147 份文件的审查快照保存在 ignored `local/legacy-audit/`，未复制原 CAD、原网表或账户运行材料。

## 一、架构还原：模块划分与数据流

### 1. 项目实际组成

旧项目是 Python 标准库工具集、固定 EDA 动作、stdio MCP 服务、研究知识库和离线布局实验的组合。它没有 Web 前端、数据库服务或完整独立的长期 Agent Runtime。规划、角色协调和外部调用由宿主 Agent 执行，项目代码提供有界操作与证据保存。依据：`tools/pcb_mcp.py:1270` 的 `PcbMcpServer`、`:3140` 的 `serve`，`tools/eda_client.py:325` 的 `EdaClient`，`.mcp.json` 和 `.codex-plugin/plugin.json`。

```mermaid
flowchart TD
    A[宿主 Agent / stdio MCP] --> B[PcbMcpServer 参数与目标检查]
    B --> K[知识检索 / 来源验证]
    B --> F[epro2 只读归档解析]
    F --> I[PCB-IR / 原生记录与证据]
    I --> C[规则评估 / 声明比较]
    B --> T[EdaClient 固定动作传输]
    T --> E[Pro 官方 CLI / 可选本机 Gateway]
    E --> N[工程树 / 原生网表 / 实时 Pin 与 Pad]
    N --> C
    B --> D[DrawingService 副本 / 计划 / 恢复]
    D --> T
    D --> R[原生路由作业 / 保存 / 制造导出]
    R --> V[独立读回 / 文件结构检查]
    B --> P[离线布局输入与确定性优化]
    P --> Q[独立几何 / 质量 / 来源重放]
    Q --> H[本地不可覆盖实验回执]
```

这张图描述旧实现，不表示新仓库已迁入全部路径。新仓库的实际代码范围以 [迁移清单](migration-manifest.json) 和 [架构文档](architecture.md) 为准。

### 2. 原理图、真实 Pin、物理 Pad 和 Net 的模型

`tools/pcb_ir.py:17` 定义 observed、derived、candidate、unknown、conflict、unsupported 六类证据状态；`:85` 的 `Quantity` 使用 Decimal 并校验量纲，`:114` 的 `Coordinate2D` 带 `frame_id`，`:131` 的 `Pose2D` 保留原始角度约定。它能避免把原理图坐标、PCB 坐标和不同量纲直接混算。

模型将 `SchematicPin`（`:163`）、`PhysicalPad`（`:258`）、`PinPadBinding`（`:271`）分开。一个逻辑 Pin 可以对应多个有独立 ID 的物理 Pad。显式 NC 是带来源的布尔事实，不能从空网络、器件名或封装外观推断。`validate_ir`（`:645`）检查重复文档/组件/Pad 身份、孤立 Pad、Board-SCH 引用、NC 证据、源摘要和记录保留数量。`NativeRecord`、`NativeDocument` 和 `ConversionAudit` 保留未理解的原文语义，而非丢弃未知记录后宣称完整转换。

这一核心已经按字节迁入 `src/pcb_agent/core/model.py`，来源与 SHA 见迁移清单。现有类型中的 `native_payload`、UUID 字段和 `source_format` 是源追溯能力；后续 vendor-neutral 投影仍应把 Pro 特有解释留在 adapter。类型齐备不意味着所有字段都有真实观测值。

### 3. `.epro2` 归档和原生日志解析

`tools/epro2.py` 是结构解析器。`:68` 的 `_inspect_zip` 校验路径穿越、重复 ZIP 成员、加密、大小、压缩比和 CRC；`:138` 和 `:794` 在前后检查输入文件哈希。它读取归档中的 project JSON 和单一原生日志，不能把 `.epro2` 改名后当原生索引打开。

`:194` 的 `_split_log_record` 先用 JSON 解码器识别完整 header，再定位外部 `||`，允许分隔符出现在字符串中。末行缺终结竖线以警告保留；原生 bare-empty payload 作为 tombstone 保留。`:285` 的 `_document_records` 合并同一逻辑文档的多个 DOCHEAD 段，按 ticket 最大、同 ticket 的 client 字典序较小选择记录，保留删除和来源。通用读模式对同 ticket/client 的不同 payload 给警告并取最后一项；它不是无歧义认证。`DELETE_DOC` 语义保留为 unsupported，不推断整文档删除已被正确重放。

`tools/eprj3_schematic_bindings.py:337` 复用日志解析，并在 `:398` 开启 `reject_ambiguous_conflicts=True`。其库绑定路径比一般结构读取严格，拒绝歧义与不支持的文档删除。该模块创建新的 schematic-only 工程，将精确库文档和每实例 Footprint 关联写入副本，不复制参考 PCB 位姿或铜几何；这是受限格式改造器，不能作为通用官方工程编辑接口。

`tools/pcb_ir_adapters.py:266` 将解析模型转为 IR，计算保留/归一化/opaque 记录数量。`:747` 的原理图几何推导用 union-find 合并线段、同点引脚和具名网标，明确标 candidate、unknown 或 conflict；`:1152` 的按相同逻辑编号生成 Pin-Pad 绑定也标 candidate。它不能覆盖原生 SCH 网表的电气声明，不能把同号候选当库内部通用十字表。

### 4. 声明比较与完整身份验证是两条合同

`tools/pcb_ir_adapters.py:1269` 用 `Counter` 比较 physical PAD_NET 多重集；`:1292` 的 SCH-native 对归档 PCB 比较额外核对 capture receipt、源哈希、工程/Board/SCH/页身份、编辑器版本和网表字节。它比较的是声明，未计算铜连接。

`tools/schematic_pcb_compare.py:106` 则比较两端原生组件、逐逻辑 Pin 的网络、全部实时物理 Pad 和精确 Device/Footprint 解析结果。所有重复编号的物理 Pad 都逐条检查。机械孔和特殊 Pad 单独解释；空网 Pin 必须有实时显式 NC；无法解释的额外 Pad 导致失败。实际键为 `(designator, pin number, net)`，不是完整实例身份键。

本轮合成探针发现三个必须由上层补足的边界，输入均由旧合成 fixture 构造，没有访问 EDA：

| 探针 | 原比较器结果 | 工程含义 |
|---|---|---|
| SCH、PCB-native 与实时组件的 `Unique ID` 故意不一致 | pass，diagnostics 为空 | 九个迁移比较函数没有完成实例 Unique ID 一致性校验 |
| PCB-native 中增加相同 designator 的第二个组件 | pass；native 组件数为2，实时为1 | native 重复位号未作为独立失败门槛处理 |
| 两端都移除 `projectId` | pass，diagnostics 为空 | `None == None` 不能认证共同工程身份 |

探针回执 SHA-256 为 `c715344ca74b3483cc3b874c3d01b4233f5416192bb94386235953befa6fe975`，本地文件为 `local/legacy-audit/comparator-boundary-probes.json`。这些结果不否定旧 G0 的真实外层身份回执，但说明抽出的比较器不能独立承担新 G0 全部验收。迁移运行链须先验证非空项目身份、唯一位号与 Unique ID，或为比较器补足专门检查和负向测试。

旧 `tools/eda_actions/schematic_import_validation.js:25` 的连接指纹包含 Unique ID，`:98` 的 expected inventory 也要求实例身份；`verify_imported_board.js:63` 复用这套验证。迁移时应保留这一独立身份门槛，不能只保留宽松声明比较器的 pass。

### 5. EDA 适配、动作执行与恢复

`tools/eda_client.py:345` 对 CLI 进程、输出和超时设界；`:272` 分开传输成功与业务状态；`:297` 将备用 Gateway 限定为 loopback origin。`:563` 的 `_action_script` 仅生成固定文件动作，拒绝未知参数和原始调用者 JS；`:985` 的 `invoke_script` 显式绑定会话并记录动作源码 SHA。较长代码使用临时代码文件，参数经 JSON 序列化传递，不以 shell 拼接执行。凭据样式字段与日志在结果层过滤，但脱敏不能替代本地证据隔离。

`DrawingService`（`tools/drawing.py:474`）已经膨胀为 6,169 行，混合副本登记、项目导入、恢复、库审计、G0、布局、有限几何写入、路由和制造。其文件锁、attempt/result、单次执行和基线读回是可复用的工程机制；整体照搬会把历史特定工程路径、版本分支和 G1 耦合带入新项目。

`tools/pcb_mcp.py:2402` 的 `_capture_g0` 依次执行精确焦点、实时 PCB 模型、PCB-native 网表、库绑定、精确 SCH 页、实时 Pin/NC、SCH-native 网表和焦点恢复，最后调用 Python 比较器。各 artifact 带字节数和 SHA，失败阶段留 incomplete 回执。该复合工具明确返回 `g0_acceptance_status=not_pass`，因为独立保存/重开和通用库跨表验证是额外门槛，不能仅凭 comparison pass 改成 G0 pass。

`drawing.py:2744` 的 `_verify_saved_board_in_fresh_session` 创建独立会话，拒绝复用旧 session，核对项目与 Board，运行 `verify_imported_board`，并区分用户会话与任务拥有会话。`verify_imported_board.js:80` 真正调用 save 并要求返回 true；它还检查层清单保存前后稳定。新迁移必须按新版本重新执行，不能搬运旧 JSON 当作新调用。

库身份处理在 `verify_component_library_bindings.js:34` 明确区分 project selector 与 item owner。显式十六进制 owner 要和 item UUID 在同一个返回对象中匹配；无 owner 的兼容路径只认证 UUID。这是一项保守本地 policy，并未证明组件关联 namespace 必然等于库 item owner。只捕获 Device ZIP、按名字找到 Footprint 或 owner 不匹配，都不能自动升级为完整映射认证。

### 6. 布局、路由、规则、制造和经验系统的真实边界

旧布局器的算法标识是 `constructive-grid+simulated-annealing-v13`，引擎版本 `0.3.29`（`tools/placement_engine.py:15`）。输入包含组件、局部 Pad/包络、Net、板框、孔、keepout、关系和证据。`:1281` 的优化路径采用有界初始构造、退火、可重复 seed 和 Pareto 候选；`:1524` 的初始化包含有界回溯。它不是 LLM 直接编坐标，也没有独立 PCB 详细布线引擎。

`placement_verifier.py:16` 独立重算建模几何；`placement_evaluator.py:23` 独立重算 HPWL、拥塞代理、关系和占用等目标。独立几何运算有价值，但与优化器共享输入类型，均依赖模型是否完整；代理分数、HPWL 或几何零违规不能证明实际可布、DRC 或制造。`placement_pipeline.py:23` 绑定输入、来源、候选、验证和实验，`placement_preflight.py` 重新读哈希链并重放优化器来源。`placement_eda_adapter.py:340` 的准备函数要求全局硬可行、精确目标、跨表和坐标框架，还会确定性重放候选；它本身不调用 EDA。

路由实现是官方 EDA 作业适配。`start_auto_route.js:1` 要求显式选择现有网络与启用 SIGNAL 层，使用 `existingPrimitiveMode=keep`；`auto_route_status.js:1` 轮询 job 终态，再完整分页读取 ratline。零飞线只支持“该原生引擎未发现未布连接”的结论；必须单独做网络、短路/间距、fresh DRC、制造和功能检查。新项目应复用这个生命周期合同并调用官方能力，不为 G0 重写 Lee/A* 或详细路由器。

`pcb_rules.py:96` 区分 hard、conditional、objective，`:195` 的 evaluator 对缺失事实、无匹配目标和单位不兼容返回 unknown。源规则文本保留不等于通用 predicate 已实现；目标制造订单叠层也不能从板层名字推断。规则引擎可重构迁移，具体模板参数仅供示范，不能变成默认制造目标。

`inspect_drc.js:1` 将 cached 与 run=true 区分，要求完整结果及严格新鲜 timestamp；它也说明 timestamp 单位/文档 revision 的限制。`manufacturing.py:40`、`:73`、`:158` 检查 Gerber/钻孔、BOM 和坐标表结构与数值；识别到文件、铜层或钻孔不等于几何对位和 CAM/DFM 已通过。

`placement_experiments.py:38` 保存按输入和候选绑定的实验，`:278` 后的 learning policy 区分 `case_scoped_review_ready` 与 `recorded_no_promotion`，禁止经验覆盖硬约束。它不是已验证会自动学习并改善真实板设计的系统。当前 G0 不迁入经验晋升、候选布局或训练/评测流程的执行路径。

### 7. 历史成果与技术债的交叉核对

固定基线可达历史为30个提交。审查读取了完整提交序列，重点核对以下承载核心实现或门槛变化的提交。来源历史原样保留，不根据报告内的阶段日期伪造更细的提交历史。

| 提交 | 可核实变化与迁移影响 |
|---|---|
| `b3b4183` | 最初插件/工具大快照，历史树包含本地资料与运行材料；因此新仓库采用逐文件审查迁移，不复制整个旧 Git 对象图 |
| `7cfe805` | 汇入 PCB-IR、规则、G0 报告、布局和大量动作/测试，是现有核心审查的主要历史入口；一个大提交不能细分成虚构的每日研发提交 |
| `54dc882` | 加强日志历史、歧义拒绝、硬关系与原生重开恢复 |
| `6d8994b` | 库 namespace/owner 检查与捕获失败持久化；旧 UUID-only 通过不等同于该 stricter policy 通过 |
| `2883356` | 增加 project-only Device 包探针，包捕获是来源素材而非泛化 Pin-Pad 认证 |
| `23ab8d7` | 记录安装端升级到 Pro4.1.126；版本升级不继承旧4.1.100工程成功 |
| `dc981a8` | 增加已登记原生项目上下文诊断与测试 |
| `3f7712a` | 增加有界初始化回溯；属于旧 G1 算法进展，不是本迁移 G0 完成证据 |

阶段报告中存在真实成功与真实失败，不能以最新大标题覆盖历史失败：

- `docs/phase-2-report.md:28` 起记录了归档 IR 与原生 SCH/PCB 的声明比较成功，同时保留几何连接 partial、opaque 记录和未知规则。它支持模型/声明层复用。
- `docs/phase-3-report.md:5`、`:31` 起区分已有设计副本的制造导出、DRC/ratline 记录，与插件从 SCH 构建的新候选未通过整板闭环。自动布局超时、路由取消和剩余飞线、DRC 失败均有记录。
- `docs/phase-4-report.md:7`、`docs/phase-5-report.md:13` 起记录真实导入未确认、`importChanges=false`、空 PCB、错误 Board-SCH 关联和回滚限制。空板 ratline=0 未计成功。参考坐标布局不能记成自主布局。
- `docs/phase-6-report.md:7` 起明确前置条件未满足，没有可信经验晋升/泛化结果。
- `docs/g0-report.md:79` 起记录后来完成的 Pro4.1.100 最小真实 G0：14器件、84逻辑Pin、96物理Pad、19网络、8显式NC，原生保存与独立新 GUI 会话重开后比较通过；没有声称同一目标路由、DRC或制造通过。通用 Device 内部独立 Pin-Pad 十字表仍未取得。该窄范围历史 PASS 是有效来源事实，不能作为新4.1.126迁移 PASS。
- `docs/g1-placement-engine.md` 后续记录的来源绑定、几何、owner、坐标框架和实验门槛仍有未知项。本迁移不进入 G1，也不把更大参考板的库问题替换原14器件回归目标。

另有三项可直接定位的维护债务：`pcb_ir_adapters.py` 顶层的 `_decimal`、`_coord`、`_evidence`、`_attribute_map`、`_text` 各定义两次，后定义覆盖前定义；MCP 服务与 DrawingService 混合多阶段职责；能力文档数量漂移。基线实际 server catalog 与 `.mcp.json` 都为61个PCB工具、集合相同且无重复，但旧 `docs/architecture.md` 写34、入口说明另写旧数量。工具发现应读取实际 catalog，不能依赖过时段落。

## 二、环境依赖清单

| 项目 | 旧项目事实 | 迁移要求 |
|---|---|---|
| Python | 核心运行使用标准库；旧 CI 为3.12 | 新包声明 `>=3.11`；本轮隔离审查实际使用3.12.14 |
| Node.js | 固定动作模拟回归使用内置 `node:test`；旧 CI指定22 | 本轮实际24.14.1；Node只验证动作契约，不能代表EDA执行 |
| 嘉立创EDA专业版 | `EdaClient` 可调用原生CLI，旧真实G0为4.1.100 | 当前目标4.1.126必须重采；先核实doctor、session、版本及设计业务结果 |
| 官方本机CLI | 支持会话/固定动作调用；命令封套与业务结果分开 | 新仓库只读CLI骨架目前允许doctor/session/doc；设计操作应逐动作扩展 |
| 备用Gateway | 仅loopback且严格健康/窗口身份验证 | 非G0必需，不默认为跨版本通用后端 |
| 本地原生工程 | `.eprj2` 或完整 `.eprj3`目录；`.epro2`是归档 | 只操作登记隔离副本，保留源manifest与新旧会话身份 |
| 本地研究素材 | 原文快照、来源哈希和案例数据大量被Git忽略 | 干净克隆没有这些输入；须显式准备并验证，不能默认为随代码存在 |
| 外部服务 | 本地解析、合成比较无需服务；在线EDA能力受客户端/账户状态影响 | 不写入令牌、不迁入会话配置；账号授权缺失要单独记录 |
| Windows-MCP | 旧项目以隔离环境和固定allowlist启动 | 新迁移G0不必整体搬入；优先官方CLI，UI需明确目标与权限 |
| 数据库/LLM SDK | 旧核心没有数据库，也没有必须安装的LLM SDK | 不为架构图预先叠加框架；后续Runtime以实际闭环需要引入 |

旧 `.github/workflows/check.yml` 执行来源校验、仓库检查、全Python和三份Node测试文件。该工作流的存在不证明无本地素材的全新克隆一定全绿；本轮已实际复现下面的输入依赖问题。

## 三、运行手册与实际验证

### 1. 可重复的本地基础运行

1. 在 PCB-Agent 根目录用 `py -3.11 -m venv .venv` 建虚拟环境，运行 `.\.venv\Scripts\python.exe -m pip install -e .`。成功标志是包安装成功且 `pcb-agent --help` 能列出当前已实现命令。新包运行依赖为空。
2. 运行 `.\.venv\Scripts\python.exe -m unittest discover -s tests -v`，检查新仓库当前实现；运行README的三个合成compare输入。成功标志分别为一致重复Pad pass、错网fail、未明确NC fail。它们只验证软件输入合同。
3. 通过 `pcb-agent doctor --executable <本机Pro程序> --receipt local/runtime/<新文件>.json` 检查本机连接；成功标志须同时包括顶层布尔ok和 connected/versionMatch/resultChannel业务字段，不以退出码0替代。证据输出只能进入ignored local，新文件不得覆盖已有回执。
4. 用 `pcb-agent doc api` / `doc format` 查询安装端关键对象，保留参数、版本、响应哈希与失败记录。查询成功只证明当前文档可查询；真实工程能力另测。

新CLI命令和参数的最终使用说明以 [README](../README.md) 为准。本手册中的占位可执行文件路径需由本机已核实安装位置替换，不含账号配置或真实工程标识。

### 2. 本轮旧代码隔离验证记录

本轮从固定 Git 提交取出工具、测试、相关文档和配置到 `local/legacy-audit/source-3f7712a78d24/`。没有直接在源工作区执行写证据的命令，没有运行真实EDA动作，没有复制缺失CAD输入，也没有将失败测试改skip。Python子进程设置 `PYTHONDONTWRITEBYTECODE=1`。

| 测试范围 | 用例 | 结果 |
|---|---:|---|
| 归档/原生日志 `test_epro2.py` | 21 | 通过 |
| IR类型/转换 `test_pcb_ir.py` | 10 | 通过 |
| 原生网表身份/IR MCP `test_pcb_ir_mcp.py` | 5 | 通过 |
| 三态规则 `test_pcb_rules.py` | 7 | 补齐同一提交的公开示例规则包后通过；首轮缺fixture失败原样留存 |
| SCH/PCB声明比较 `test_schematic_pcb_compare.py` | 13 | 通过 |
| 原生日志库绑定 `test_eprj3_schematic_bindings.py` | 13 | 通过 |
| 制造文件结构 `test_manufacturing.py` | 8 | 通过 |
| 固定CLI传输/动作参数 `test_eda_client.py` | 47 | 46通过；1例依赖ignored参考ZIP，缺输入报错 |
| 副本/恢复/有限写入 `test_drawing.py` | 103 | 98通过；5例依赖ignored派生SCH，缺输入报错 |
| 电路角色推断 `test_circuit_understanding.py` | 7 | 通过 |
| KiCad与EAGLE结构/连接 | 35 | 通过 |
| 三份固定JS动作测试 | 184 | 全通过 |

共检查269个不同Python用例，263通过、6个因未随Git交付的本地参考输入缺失而报错；Node184项全部通过。未重复计入规则fixture修复后的7项。没有运行完整旧G1套件。这个结果识别了干净环境的可复现性债务，不能写成“旧项目全套通过”。运行时为Python3.12.14、Node24.14.1；本轮只证实辅助软件合同，不证实任何新工程。

完整首次日志、失败路径和后续回执仅存ignored目录。可复核摘要如下：

| 本地证据 | SHA-256 | 作用 |
|---|---|---|
| `source-inventory.json` | `21dc216184e296ac6e708f2bed6e78e893cf18dbfe4a91af0564b782ecfd6de8` | 147份固定提交文件的大小、SHA、AST入口与测试索引；执行后全部原字节复查未变 |
| `targeted-verification.json` | `575f426901249eef11df57ea5a7800383dad8b12975941bfa196bd1a20e32b28` | 初始264项Python及Node原始输出哈希；保留首轮fixture失败 |
| `verification-followup.json` | `001847621c2bac697f0b5dfa7924829516ca68cac64117893fd0b1d5d4be4f0e` | 规则包闭包修复、额外5项IR测试、Node184项重新解析计数 |
| `comparator-boundary-probes.json` | `c715344ca74b3483cc3b874c3d01b4233f5416192bb94386235953befa6fe975` | 三个合成身份边界探针 |

### 3. 真实G0回归必须另行完成的运行链

1. 从旧G0的本机登记/回执定位14器件真实输入，不使用更大的G1参考工程代替。先核对源文件与原生工程完整manifest；在新仓库本地证据中记录副本来源与新目标。
2. 探测实际4.1.126方法并确认精确工程、Board、SCH、PCB及页关联。核对客户端/CLI版本、会话ownership和焦点；遇到身份漂移先停止该批次。
3. 在登记隔离副本捕获PCB-native、SCH-native、所有组件、全部物理Pad、页级Pin/NC及精确库关联。捕获前后复查稳定源码，原始字节内容寻址存本地；对8显式NC和重复编号Pad逐实例保留。
4. 运行独立身份门槛和声明比较，严格核对14/84/96/19/8及所有差异为0。单独记录当前版本的库getter、selector、owner与不能解析的映射；unknown不能被解释成pass。
5. 固定动作调用原生save并确认业务结果，同时记录持久化证据。使用独立新EDA会话打开同一副本，拒绝复用原会话/原缓存，自新会话重采并重算完整数据；保留用户原会话。
6. 核对保存/重开前后工程数据、层、Pin/Pad/Net/NC及源副本边界，形成真实验收回执。兼容性问题记录参数/返回/版本/错误并修复；不能放宽计数、删NC或改网络以通过。

这条链是从已审代码和历史失败中还原出的执行合同，尚不意味着PCB-Agent当前已实现并通过。其结果应写入 [G0验收报告](g0-acceptance-report.md)。

## 四、模块资产清单：可复用、需改造与风险

分类以当前G0范围为准。“进一步研究”或“本阶段不使用”不表示删除源代码。全部源资产保留在原仓库；引入代码仍需逐文件来源、哈希、许可证和变换记录。

| 源模块 | 分类 | 已有价值 / 迁移动作与限制 |
|---|---|---|
| `pcb_ir.py` | 可以直接迁移 | 单位、身份、证据和Pin/Pad分离的基础已按字节迁入；保留schema及真实unknown |
| `schematic_pcb_compare.py` 的九个比较函数 | 需要重构后迁移 | 已抽取声明比较器；补足独立project/Unique ID/重复native位号门槛，不把pass扩大为完整身份认证 |
| `pcb_rules.py` | 需要重构后迁移 | 三态规则和量纲逻辑可复用；改包内import，模板事实/参数和validator身份另审 |
| `epro2.py` | 需要重构后迁移 | 归档安全、日志history/tombstone可复用；拆分语法、历史解析和模型生成，明确strict/non-strict策略，补duplicate-key等输入边界 |
| `pcb_ir_adapters.py` | 需要重构后迁移 | 保留IR转换和native oracle比较；删除同名覆盖式helper重复定义，拆SCH几何候选和原生事实路径 |
| `pcb_ir_cli.py` | 需要重构后迁移 | 内容寻址/输入路径/IR持久化合同可借鉴；去仓库固定路径，接新证据存储API |
| `eda_client.py` | 需要重构后迁移 | 固定动作allowlist、业务状态、限流、hash、loopback机制；设计调用拆出专门adapter，避免将旧全动作集默认开放 |
| `drawing.py` | 需要重构后迁移 | 仅抽取G0副本登记、保存/重开、attempt/recovery；拆服务，排除具体参考工程常量与G1布局执行 |
| `pcb_mcp.py` | 需要重构后迁移 | schema、分页、证据摘要和复合捕获是资产；传输入口与领域服务分离，不整体复制3,181行服务及宿主配置 |
| `manufacturing.py` | 需要重构后迁移 | 有界ZIP/BOM/CPL结构检查；与CAM/DFM结论分开，可待G0必要官方能力验证后单独迁入 |
| `eprj3_schematic_bindings.py` | 需要进一步研究 | 只对已验证日志格式/副本适用；优先研究官方Source或库绑定API，不直接将格式重写器作为通用迁移编辑器 |
| `embedded_binding_validation.py` | 本阶段不使用 | 特定参考工程路径/数量/hash合同，不是14器件G0通用fallback；不以embedded结构通过冒充库getter通过 |
| `board_challenge.py`、`eagle_challenge.py` | 需要进一步研究 | 可提供未来KiCad/EAGLE输入研究；当前解析覆盖受限，不能先迁入就称第二EDA后端完成 |
| `board_mechanics.py` | 本阶段不使用 | 特定参考工程机械输入提取；保留研究方法，G0不做布局几何挑战 |
| `circuit_understanding.py` | 需要进一步研究 | 基于图的功能角色和软关系推断有证据状态；属于heuristic，不覆盖厂家硬规则，G0仅记录架构接口 |
| `placement_engine.py`、`placement_inputs.py`、`placement_cli.py` | 本阶段不使用 | 旧G1候选生成、输入提取和搜索；不迁入G0执行，不因已有实现提前启动G1 |
| `placement_verifier.py`、`placement_evaluator.py`、`placement_verification.py` | 需要进一步研究 | 独立建模几何和质量机制值得后续借鉴；本阶段只审查，覆盖不含真实路由/制造 |
| `placement_pair_evaluator.py`、`placement_reference_evaluator.py`、`placement_congestion_diagnostic.py` | 本阶段不使用 | 受控实验和held-out效果研究，不能作为真实工程验收替代 |
| `placement_experiments.py`、`placement_pipeline.py`、`placement_preflight.py`、`placement_provenance.py` | 需要进一步研究 | 不可覆盖回执、来源认证、optimizer-origin重放和unknown门槛有价值；先抽象证据服务，不启动学习晋升 |
| `placement_eda_adapter.py`、`placement_pad_geometry.py` | 本阶段不使用 | G1候选/坐标框架/全板写入合同；没有当前G0需要的通用实时布局验收闭环 |
| `pcb.py`、`check_repo.py` | 需要重构后迁移 | 来源哈希、链接/知识索引检查可复用；wiki/research旧布局应改为新研究manifest，而非复制全部知识树 |
| `windows_mcp_launcher.py` | 本阶段不使用 | 旧隔离UI环境启动器；不复制全局设置，不把新项目绑定旧个人路径 |

固定JavaScript按职责迁移，不能将“源码文件存在”计作当前版本真实可用：

| 动作组 | 分类 | 决定 |
|---|---|---|
| `inspect_environment`、`inspect_project`、`inspect_registered_project_context`、`inspect_source_stability`、`open_project_*` | 需要重构后迁移 | 保留精确身份、类型/字段检查和稳定源码；由官方工程/文档API实施 |
| `capture_native_netlist`、`capture_pcb_live_model`、`capture_schematic_live_pins`、相关snapshot与physical-pad读取 | 需要重构后迁移 | G0最小必要闭包，保留全部物理实例、哈希与焦点guard；用新证据目录重新捕获 |
| `verify_component_library_bindings`、`capture_*library*`、`probe_device_package_by_uuid` | 需要进一步研究 | 当前版本逐项查证selector/owner/association；严格保留未支持与失败，不通过猜测库等价消除失败 |
| `schematic_import_validation`、`verify_imported_board` | 需要重构后迁移 | 抽取精确实例比较、保存和重开必要部分；不继承仅对fresh-layout成立的空几何假设到任意工程 |
| `create_*`、`initialize_layout_board`、`import_*`、`associate_reference_layout_board` | 应由官方能力替代 | 官方创建/导入/关联API负责执行；只保留本项目目标、写前清单、一次尝试、恢复和读回合同 |
| `apply_drawing_batch`、`drawing_common/state`、outline/层/铜区修改 | 本阶段不使用 | G0没有几何优化授权需求；以后按每动作版本和原子/回滚能力独立接入 |
| `start_auto_route`、`auto_route_status`、`cancel_auto_route`、native auto-layout动作 | 应由官方能力替代 | 调用官方作业与终态接口；不迁旧布局模板，不重写底层路由 |
| `inspect_drc`、`inspect_ratlines`、`inspect_copper`、`export_*` | 需要重构后迁移 | 官方执行与本项目独立验证分离；保存新鲜度、全分页和输出结构证据 |
| visual-only注册、footprint-only创建、特定source NC修改、gui-copy清理 | 本阶段不使用 | 不作为真实器件、原理图导入或自主设计fallback，不借历史例外修改本G0电气输入 |

旧合成测试中可直接借用模型、比较、规则与安全输入案例；需改造模块import、去仓库绝对路径，并为依赖外部参考输入的集成测试建立显式prepare命令、许可/哈希manifest和缺输入状态。真实验收测试必须保持必需门槛，不能通过把6项资料依赖错误统一改skip制造全绿。

推荐的G0最小迁移闭包为：已迁核心类型 → 独立工程/实例身份检查 → 固定原生采集adapter → 内容寻址本地证据存储 → 声明/Pin/物理Pad/NC比较 → 原生save → 独立session reopen → 全量重采比较。规则未知门槛与发布扫描贯穿该链。布局搜索、详细路由器、经验学习和第三方CAD转换均可留在已审架构边界之后，等待G0全部核心真实验收通过。

许可依据为源 `THIRD_PARTY.md`：原项目未为自有代码选择开源许可证；公开可见不等于获得再分发授权。本迁移来自同一负责人明确授权，继续保留来源与未选许可证状态。官方文档全文、第三方工程和SDK代码分别按自己的许可审查，不与自有代码混同。
