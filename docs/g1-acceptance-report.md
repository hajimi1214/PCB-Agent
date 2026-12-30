# G1 验收台账

2026-12-29 tscircuit 路由提示单位修正：固定的 circuit-json Distance 定义使用米；适配包现允许 coordinate_unit=m，转换在 Board frame 栅格映射前完成。现有软 waypoint 端到端回归使用 0.007 m/0.004 m 并仍命中 7/4 mm 网格点，定向用例 1/1 通过。此软件单位合同不代表真实项目捕获或原生 EDA 路由验证。

2026-12-29 坐标矩阵合同补充：同一提示路由用非单位矩阵 [0,-1,1,0] 和毫米偏移 (11,-3) 验证“先米→毫米、再矩阵、再栅格”顺序；定向用例 1/1 通过。真实工程坐标变换仍未在 EDA 宿主验证。

2026-12-29 宿主恢复与 tscircuit 软提示切片：`d95ad89` 接通严格绑定的 `pcb_trace_hint`→A* waypoint，并通过 5 项路由定向回归；`12a18c5` 增加面板提示应用/回退摘要，相关面板用例 1/1 通过；`f3a5e26` 补齐错误恢复提示；`202402d` 增加 README 入口；`088fc06` 前置拒绝 via/层/线宽/subcircuit 指令（`node --check`、`git diff --check` 通过）。官方源码 schema 固定在 tscircuit/circuit-json `3b0d5398e41f62da924ef58f581734ec869e9bb6`，许可证 ISC；未复制其实现。当前 Pro `4.1.126` 已启动到 `cll=warn` 空白首页，扩展管理器“已安装”列表为空；CLI `panel-check` 为 `recognized=false`、dashboard callback 未注册，`open-panel` 不可用；CLI 当前无活动会话，未读取/修改工程。`npm run dev` 当前构建 `v0.1.97-dev.202612290436`（54 成员、617259 bytes，SHA-256 `d3e5892452aa586f06f460207b3d3dcaaed5ae81653e7c2e2ecd7f3dcfb8a82b`）并监听 59394，但当前 `cll=warn` 客户端数 0；开发热推送尚未实测。当前没有已载入真实 PCB；真实原理图读取、规则读取、布局/布线写回、保存重开、原生 DRC、CAM/DFM 和生产仍 **NOT VERIFIED**。

2026-12-24 Net-class / Net-rule 只读数据切片 `v0.1.96`：`getAllNetClasses()` 的显式成员事实和 `getNetRules()` 的类/成员/独立 Net 规则名引用进入面板、PCB-IR typed model 与 schema；当前激活配置名称作为独立带证据 Fact。配置名称在规则读取前后变化时降为 unknown/partial；`configured/default/unset` 不换算为数值或优先级。稀疏数组、非法结构和不能唯一映射到已捕获 PCB Net 的名称 fail-closed；未知字段只保留有界键名并降为 partial，不写入原始未知值。相关捕获、IR 与 UI 窄回归通过；Python PCB-IR 65/65 通过，schema 由生成器重建，本机 `.eext` 候选 51 成员、563,573 bytes，SHA-256 `c1eb4ee9cd1825d5c4f41df9ad8590af21e210ed38ac6a55e30dc07f4bae47a7`。安装端 help 描述规则字段名含义，但实际工程 API 返回、规则配置数值映射、单位与优先级尚未验证；路由不消费这些规则引用。空白 Pro `4.1.126` CLI 会话在线但无工程，开发通道无 EDA 客户端连接；未导入候选，也没有设计写入。真实工程读取、IPC、写回/保存重开、原生 DRC、CAM/DFM 和生产仍 NOT VERIFIED。

2026-12-24 后续源码切片（`f856ce6`、`87648f7`、`381dd48`、`59f3921`）：依据 Pro 4.1.126 安装端 API/格式与静态实现，将规则引用、默认/Net-class 继承、线宽、过孔外径，以及 Track/Via 对全部导电类别的保守最大 Safe Spacing 接入只读捕获和 PCB-IR；未知/悬空/覆盖不全保持 unknown，四项不全或区域约束不完整时路由 coverage 仍 partial。面板现在显示四个数值或“未知/门槛关闭”，不代表 DRC。软件定向捕获、PCB-IR 完整/不完整合同、面板回归各 1/1 通过；`node --check` 与 `git diff --check` 通过。源码已推送至 `59f3921`；manifest 仍 `0.1.96`，旧固定 SDK 候选不含这些后续源码。当前本机热推送服务监听 59394，但 EDA 仍 `cll=warn`、debug 客户端 0；内核端口 8765 监听不等于已认证 IPC。没有设计写入。
2026-12-25 规则数值单位收紧：运行时 API 值只在明确声明 `mm/mil/um/inch` 时归一化；缺失、`internal` 或未知单位保持 unknown，不按存盘格式比例猜测。更新显式毫米合同夹具，并验证缺单位的线宽/过孔事实 fail-closed；该捕获用例 1/1 通过，真实 API 返回形状仍未验证。真实规则 API 实读、真实工程读取、热推送宿主接入/IPC 认证、写回/保存重开、原生 DRC、CAM/DFM 和生产仍 **NOT VERIFIED**。
2026-12-25 自动设计规则接线：自动设计请求可省略线宽、间距、过孔外径/间距及板边距手填值；仅当同一 PCB-IR 的已捕获约束提供完整、可用且带证据的值时才自动采用。请求显式值与捕获值冲突会拒绝；缺失或不完整约束仍 fail-closed。定向内核合同（省略值自动导入与冲突拒绝）1/1 通过，`py_compile` 与 `git diff --check` 通过。此为离线软件证据；真实 API 数值、工程读取/写回、保存重开、原生 DRC、CAM/DFM 与生产仍 **NOT VERIFIED**。
2026-12-25 自动设计输入简化：允许省略重复的 `pad_kinds_by_id` 映射；只按同板镀层、孔径适用性、孔物理障碍和层跨度等已捕获事实推导 SMD/THT/NPTH，无法唯一确认仍拒绝。复用同一 PCB-IR 自动设计集成用例，省略规则与 Pad-kind 映射后候选构建成功（1/1）；没有真实板输入或写回。
2026-12-25 自动设计旋转策略：未提供 `allowed_rotations` 时，对非锁定器件只允许保留 PCB-IR 捕获的当前旋转角；仍可优化平移，显式旋转集合继续由用户策略控制。复用同一自动设计集成用例确认可生成候选且不改变未授权角度（1/1）；真实工程布局未验证。
2026-12-25 封装包络接线：从 Pro `lib_Footprint.getGeometry()` 捕获精确封装 UUID 的 `fullBBox`，以 SDK 记录的 mil 局部坐标为证据进入 PCB-IR；自动设计可省略手写封装矩形，并将 bbox 相对原点的最大绝对 X/Y 扩展成保守对称包络。显式包络优先；bbox 缺失、单位或证据不合格时仍拒绝。自动设计集成回归 1/1、封装捕获回归 2/2 通过，语法与差异检查通过。`fullBBox` 不等于 courtyard，真实宿主数值与真实板布局尚未验证。
2026-12-25 自动设计草稿助手：面板可按当前完整捕获生成未提交的 `design.autoplan` 输入草稿；网络 ID 与铜层名来自捕获，允许层由用户显式多选，每网最大搜索过孔数由用户设置（默认 0、上限 32），求解网格由用户输入。未捕获或 Net 身份不唯一时拒绝生成，未知制造/电气策略不自动推断。面板主集成场景通过；整个 `panel.test.js` 仍有 7 项既有/环境相关失败，包含 `scope_preflight_failed` 与飞线结论旧断言，不能据此宣称全量面板验收通过。候选尚未提交内核或 EDA 写入。
2026-12-25 草稿策略保留：重复生成输入草稿时保留现有同板全局规则、显式封装 envelope、逐网层和 via 搜索策略；仅填补缺失网络策略。若现有 JSON 损坏、Net ID 已过期、层不再可用或对象为增量模式则拒绝覆盖。面板主集成场景检查显式逐网预算保留通过，JS 语法与差异检查通过。
2026-12-25 草稿层清单门禁：要求铜层清单统计与唯一层名数量一致，重名或数量不匹配时拒绝生成草稿；受影响的面板主集成用例 1/1 通过，`panel.js` 语法及 `git diff --check` 通过。
2026-12-25 草稿封装边界提示：面板统计本次捕获中有 `fullBBox` 的唯一封装数，并列出缺少边界的位号；不在 UI 默默当作已可自动布局。覆盖草稿生成的主面板集成用例 1/1 通过，JS 语法和差异检查通过。
2026-12-25 自动设计草稿输入简化：当请求已含所有当前 PCB Net 的合法逐网可用层时，不再要求额外全局铜层选择；缺策略的 Net 仍必须由用户显式多选当前可用层补齐。复用面板主集成用例验证无选择重生成及逐网策略保留 1/1；JS 语法/差异检查通过。
2026-12-25 坏策略保留门禁：现有全局 JSON 若逐网铜层/过孔映射不是对象，草稿助手拒绝覆盖并保留原文。主面板集成用例验证，JS 语法和差异检查通过。
2026-12-25 自动设计规则失败解释：面板为全局硬规则缺失、同板约束 unresolved、手填冲突、封装边界缺失/来源错配及逐网层/via 策略缺项提供中文恢复步骤，并明确求解网格/过孔搜索上限不是制造规则。回执 UI 窄用例 1/1 通过，语法与差异检查通过；仍是软件证据，不代表真实 PCB 输入通过。
2026-12-25 草稿板边距提示：当草稿没有带证据的 `edge_clearance_mm` 时，面板明确要求用户提供硬规则并提醒不得以走线净空代替；受影响回执/草稿面板窄用例 1/1 通过。
2026-12-25 自动设计失败提示补齐：增加全局/布局规则数值非法、封装包络尺寸非法和器件旋转策略未知的具体恢复文案，并将其并入同一面板错误回执用例；该窄用例 1/1 通过。
2026-12-25 自动设计失败回执闭环：导出的失败 task receipt 在保留稳定诊断码与 retryable 状态的同时附带脱敏的 `recovery` 中文恢复指引，不包含原始输入或捕获数据。回执导出窄用例 1/1 通过，JS 语法与差异检查通过。
2026-12-25 自动设计剩余失败类别补齐：对 Board frame、组件身份/位姿、Pad 几何、NPTH/THT、via drill、Polygon/板框障碍及网格输入等稳定 `autodesign_ir_*` 码提供分组 fail-closed 恢复提示；精确错误码文案优先。代表性 Board frame/Via drill/Polygon 错误回执用例通过（1/1）。

2026-12-24 `v0.1.95` PCB 捕获状态细化：面板阶段提示区分铜层、物理叠层、走线/圆弧、过孔、板框、铺铜边界/填充、规则区域与图元清单覆盖。与组件复用共用的定向回归 1/1 通过，断言复用仅读一次且阶段文案出现；`node --check` 对 `capture.js` 通过。官方本机候选 51 成员、549,814 bytes，SHA-256 `329a2f18387f504b8f5bce511f5919be159340167d1b9328e67764376116087a`。阶段 UI 尚未在 EDA 实际显示验证；主机捕获、IPC、写回、保存/重开、DRC、CAM/DFM 与生产仍 NOT VERIFIED。

2026-12-24 `v0.1.94` 内核探测恢复提示：未建立连接时指导检查内核和精确 Origin；WebSocket 已连但 `session.hello` 未响应时提示检查端口/协议，仍不使用配对口令。窄 loopback IPC 探测用例 1/1 通过；`ipc.js` 语法检查通过；本地官方扩展包 51 成员、549,573 bytes、SHA-256 `8131875009dfb5bed227bc539a4f1cd73d3e89c897350b7e06032bebaad5ce5b`。此软件证据不证明真实 EDA Origin、IPC 或认证通过；`v0.1.94` 尚未安装到宿主。

2026-12-24 补充捕获预检复用回归：新增 `capture.test.js` 单用例断言同一 PCB 的预检和完整捕获只调用一次器件清单 API；定向回归 1/1 通过。未改插件运行包；该软件回归不代表真实 EDA 宿主读回。

2026-12-23 `v0.1.83` 将安全预检的内部恢复码映射为中文可执行步骤，安全门槛不变；提交尚未安装到 EDA。官方 SDK 1.6.31 候选 54 成员、545,878 bytes、SHA-256 `7af72da76d0ea29615ae573c95b788f7a703bd063e35dd5a57f197b1e320d43e`，双构建可复现/结构验证通过。真实工程捕获、IPC 配对、写回、保存重开、native DRC、制造仍 NOT VERIFIED。

2026-12-23 `v0.1.82` 安全预检切片已推送至 `e608819`：面板联调回执新增 `pcb-agent-host-preflight/1`，将当前状态分为只读捕获、软件候选和隔离写回三层；未认证内核、未知文档、在线模式或未确认扩展注册均 fail-closed，`writeback_ready` 始终为 false。官方 SDK 1.6.31 候选 54 成员、545,375 bytes、SHA-256 `5e44b642407fd02c8ad24e55c69552723bf4e9e54cb2fe51bc37b61cd6dd2ce6`，双构建可复现/结构验证通过。Pro `4.1.126` 只读状态显示 CLI/Bridge 版本匹配但当前无可绑定焦点工程，Bridge `/health` 不可达；`v0.1.82` 尚未安装，真实工程捕获、IPC 配对、写回、保存重开、native DRC、制造仍 NOT VERIFIED。

2026-12-23 当前源码 `v0.1.81` 以 `native_kind=Poured` 区分实际填充和 `Pour` 边框，且拒绝混合 geometry frame 的多边形环。受影响铜连通模块 12/12 通过，adapter 保持 Pour/Poured 语义合同 2/2 通过。LCEDA Poured 原始路径的单位/frame/曲线/多填充合并及 Net 绑定仍 unknown，不能把当前功能写成真实铜区读取或生产连通验证。固定官方 SDK 1.6.31 本机候选 53 成员、542,505 bytes、SHA-256 `13b9f555696c1bb36a1d5b83b7d82840115e99451de6bde263ab0d70fee8e562`，双构建可复现/结构验证通过；未装入 EDA，非 Actions artifact。真实工程写回/native DRC/保存重开/制造仍未验证。

状态：**IN PROGRESS；未验收，禁止宣称 G1 PASS。** 本表从用户给出的 G1 强制门槛逐项维护。G0 完成及绿色 G0 CI 只能通过第 9 项，不能代替插件、通信、模型、真实写入或演示验收。

2026-12-23 上一源码状态（`v0.1.78`）：增加全板同网精确铜接触门禁，且 full-board retry 只选该门禁与独立网格 verifier 同为 pass 的候选；工作区相关三组 Python 测试 core 11/11、routing-from-IR 66/66、routing-retry 17/17 通过。官方 SDK 1.6.31 候选 53 成员/537,844 bytes、SHA-256 `c2ec2071dc8e51574004c6b0dafcac1c4748e1d6a9de23309edd6053cb33d966`，双构建可复现、结构校验通过；仅本机离线包证据。未在 EDA 安装，未发布 Actions artifact，真实工程读取/写入/保存重开、native DRC、制造与 Pro 宿主内核通信仍 NOT VERIFIED。

2026-12-22 最新宿主观察：Pro `4.1.126` 上的 `v0.1.74` 实际安装启用、允许外部交互；Dashboard 回调注册且面板可见。面板样式正常；空焦点读取受控显示 unavailable 并提示打开文档，EDA 未再卡死或写入。CLI 脱敏诊断确认扩展识别、回调注册和零写入；当前 project observation ambiguous、无焦点文档。ONLINE 模式；IPC 内核未认证。`v0.1.75` 修复 IPC client_version 使用 manifest 版本；握手/联调窄用例通过 1/1。源码 `v0.1.76` 的完整 DRC 快照差分经 34/34 Node 窄回归，拒绝截断与目标漂移。源码 `v0.1.77` 将 Board/Net/Pad/铜层覆盖完整的精确几何接触检查接入选定 ratline pairs：本轮 15/15 Python 定向用例通过（11 个核心铜连通用例和 4 个路由/择优断言）；只判断所选端点是否经实际本次候选连接，并要求网格与接触复核都通过才进入 retry 选择。此为 PCB-IR 离线软件证据，未知几何/工作超限返回 unknown；不证明真实板、整网连通或真实 EDA 行为，也没有 native DRC、写回或保存重开验收。固定 SDK 1.6.31 本机候选 `v0.1.77` 有 53 个成员、537,841 bytes、SHA-256 `41293cdff1f8e4f7f8ff9eb003f89a91f64b6d2036968920dda3ec660e786e86`，双构建可复现且候选验证通过；尚未在 EDA 安装或发布为 Actions artifact。真实工程读取、IPC 配对、工程写回/保存重开、native DRC 与制造仍 NOT VERIFIED。

2026-12-22 CI `run 641`：官方 SDK install-package job 成功并生成 `pcb-agent-official-eext-a2cfd70dc2a4bf8f10c50ca972606f752b17caf1` artifact，SHA-256 `66f43d98e55263290e1196fab6f5475c7990f8e33f428b86d1c1c29f63cb0b46`；Windows/Ubuntu matrix 均在 Python unit-test step 失败。匿名公开摘要仅显示 exit code 1，未暴露失败用例；尚未归因或修复。官方 artifact 只证明包构建成功，不代表 CI 全绿或 EDA 宿主验收。

2026-12-22 同一源码的本机 Python CI 步骤复现：`python -B -m unittest discover -s tests -v` 为 **730 passed, 1 skipped**，未复现 run 641 的 Windows/Ubuntu 失败；run 641 根因仍 unknown。本轮没有再运行扩展 Node 套件。

2026-12-22 `v0.1.73` 门禁修复：设计输入预检现将铜层数量 unknown 判为阻塞，不再把缺失图层事实视作满足至少两层的默认值；本地构建包 51 成员，SHA-256 `e91e451b4b8734a9e77037e238a926e66818aacb38a776a60a28ce41477e1621`。窄 smoke 验证 unknown→blocked、4 层→ready、1 层→blocked；没有运行扩展套件或真实 EDA 操作。

2026-12-22 Actions run 642 为 `v0.1.73` 生成官方 SDK artifact `pcb-agent-official-eext-485069ab813ac9fd9a86a3e36f83dfa425c68c31`，SHA-256 `cc3ab0c45893f3d8c1788f72cda628f5956f5d1d9313237cfdcb1c2baf6681b0`。Windows/Ubuntu 单测步骤均通过，失败在项目包成员合同校验；清单修复后将由后续提交重新触发 CI。

2026-12-21 隔离导入解锁路径：面板新增只读前置检查，脱敏报告 Pro 桌面版、离线模式、空白工程和 API 缺失/未知状态，并给出切换离线、关闭当前工程、重新打开面板等恢复步骤；不自动切换模式，不读取归档，不发起导入或写回。导入入口在前置检查未通过时保持关闭。版本为 v0.1.65；真实宿主导入、工程写回、保存重开、原生 DRC、CAM/DFM 和生产板验证仍 NOT VERIFIED。

2026-12-21 写回事务恢复摘要：成功写回后，面板将严格脱敏的 pcb-agent-native-writeback-receipt/1 摘要写入官方 Storage，并在重载时恢复到生产门槛上下文；字段白名单拒绝额外身份字段，Storage 失败不改变原生事务结果且不自动重试。独立重开仍只接受可信适配器提供的不同会话、目标哈希和重开捕获摘要。定向 independent-reopen 回归 6/6、panel.js 语法和 diff 检查通过；源码/官方候选版本为 v0.1.64，eext 50 成员、281,424 bytes、SHA-256 4f8fca5991c036a096e702e656535cb2a397e836a51dd142b597df3a4f9de575。真实 Pro Storage 持久性、工程写回、独立重开、原生 DRC、CAM/DFM 和生产板验证仍 NOT VERIFIED。

2026-12-21 同步差分过孔切片：受限差分对路由器现在允许共同可用铜层中的同步成对换层，独立 verifier 校验 via 对齐和换层时仍保持中心距；范围仍不包含阻抗、偏斜补偿、原生差分 DRC 或真实工程验收。相关路由/verifier 窄回归 4 项、Python 编译和 diff 检查通过；版本为 v0.1.63。官方候选包 50 成员、280,669 bytes、SHA-256 `1caeab236226c8172499ef8145dfa8050d2e7a9860d58e534f4de40424e5d556`。

2026-12-21 生产门槛状态修正：面板重载恢复 pending 独立重开回执后，production gate 现在明确输出 not_verified 和待核验原因，且设计报告复用恢复状态；不会把 pending 当 pass 或完全未执行。生产门槛定向回归 4/4、面板回归 25/25、语法和 diff 检查通过；版本 v0.1.62。真实 EDA Storage、独立会话重开、写回、原生 DRC、CAM/DFM 和生产板验证仍未完成。

2026-12-21 差分对网格重试接线：routing.ir.retry 现在保留当前捕获绑定的 differential_pair_rules，每个网格试验都重新建立差分对路由状态，并只从联合独立网格复核通过的候选择优；面板提交前后对账差分对库存，仍拒绝与原生飞线限定模式混用。该切片仅扩大软件候选搜索，不增加真实 Pro、原生差分 DRC、写回、保存重开或制造证据。窄 Python 回归 9 项、相关 Python 编译、面板语法和 diff 检查通过；版本为 v0.1.61。

2026-12-21 写回→独立重开交接：面板现在把写回成功后生成的 pcb-agent-independent-reopen/1 pending 回执写入官方扩展 Storage，并在面板重载时恢复；存储失败或回执损坏时保持 unknown/fail-closed。恢复的 pending 只提示用户在不同 EDA 会话中重新打开同一隔离副本并由可信适配器核验，不把同会话读回或用户口头确认当作独立重开通过。独立重开模块定向回归 5/5、面板回归 25/25、语法与 diff 检查通过；源码版本为 v0.1.60。真实 Pro Storage 持久性、独立会话重开、工程写回、原生 DRC、CAM/DFM 和生产板验证仍未完成。

2026-12-12 通过公开 Actions 页面确认提交 `b3d864c0db757a75236c1c2a2fc7c0e0045516d2` 的 [run 48896860112](https://github.com/hajimi1214/PCB-Agent/actions/runs/48896860112) 为 Success：Windows/Ubuntu 软件矩阵与 Official SDK install package 均成功，产生三个插件包 artifact。该结果适用于该提交的软件构建与合同检查，不证明真实宿主安装、通信、工程修改或保存重开。

2026-12-12 本机跨语言传输 smoke：Codex 内置浏览器从 loopback 页加载项目 `KernelConnection`，以浏览器原生 WebSocket 连接 Python `KernelServer`；服务端精确校验该 loopback Origin，配对/HMAC 握手通过，`geometry.evaluate` 面积任务端到端返回 `96 mm^2`。临时 smoke 页面和服务脚本仅在忽略目录 `local/ipc-cross-language-smoke/`；这验证了 JS 协议客户端与 Python 服务端互通，不是嘉立创 `SYS_WebSocket` 宿主 API 实测，不计真实插件通信门槛。

2026-12-13 软件 IPC 集成：`node --test --test-concurrency=1 iframe/live-ipc.test.js` 通过（1/1）。项目 `KernelConnection` 与 `ModelValidationTasks` 经测试 WebSocket 适配器连接实际运行的 Python `KernelServer`；PCB 与原理图合成捕获数据分别通过 `model.validate`，返回有效结果，库存各观察到 1 个元件、1 个物理 Pad、1 个 Net、1 个逻辑 Pin。此结果验证合成 PCB-IR 输入及 target/evidence 声明绑定；`source_sha256` 仍为 null，服务端未重新认证 EDA 会话或工程身份。该 Node WebSocket loopback 不是嘉立创 EDA `SYS_WebSocket` 宿主验证，也不是真实工程捕获，不计为门槛 5 的完成证据。

## 当前验证基线

2026-12-19 用户流程增量：新增认证 IPC 任务 [96m[1mmanufacturing.cost.compare[0m，严格绑定单一 PCB target，只处理用户提供的 BoardSpec/报价事实，保留 [96m[1munknown/estimated/observed[0m，并明确 [96m[1mcaller_supplied_not_supplier_authenticated[0m、[96m[1meda_access=false[0m、[96m[1mdesign_writes=0[0m。面板提供报价比较和候选设计报告导出；报告可由离线启动器重新打开为 [96m[1mdesign_report[0m，继续显示软件独立复核与未完成的原生 DRC、电气连通、制造、保存重开和写回边界。相关提交为 [96m[1mbe3b636[0m、[96m[1m68b7574[0m、[96m[1m7d242b8[0m、[96m[1m1aa304e[0m、[96m[1me2f5286[0m；这些是软件/离线报告证据，不改变真实宿主安装、工程读取、写回、保存重开和原生 DRC 的 NOT VERIFIED 状态。最新官方候选包位于被忽略的 [96m[1mlocal/ci/official-eext/pcb-agent_v0.1.11.eext[0m，SHA-256 为 [96m[1m6921f589c3d478cae648673235cbfc464bc9ec8beeba02dad1b4d60297db50d6[0m；该包校验不等同真实 Pro 导入成功。

- 冻结 G0 提交：`3bdd1a2c8aa445b3c98b0c797270206236ff2a06`。标签 `g0-frozen-2026-12-08` 与 G1 分支 `codex/g1-native-plugin` 均以该提交为基点。
- G0 最终 GitHub Actions：[run 47910697464](https://github.com/hajimi1214/PCB-Agent/actions/runs/47910697464)，push / attempt 1 / head SHA 与冻结提交一致，Windows 和 Ubuntu 两个 job 均为 SUCCESS。
- 原始 Windows 日志：`local/devops-preflight/ci-closing-3bdd1a2-20261207T202349Z/job-146947045577.log`；原始 Ubuntu 日志：同目录 `job-146947046532.log`。它们为忽略的本地证据，不进入公开仓库。
- 原始日志确认 Windows Python 172 项全通过；Ubuntu Python 172 项中 169 通过、3 项平台专属测试 skip；两平台 Node 各 235 项通过。之前交付摘要曾写 Ubuntu 0 skip；本台账按原始日志纠正，不修改原日志或其他历史记录。
- CLI detector：`lceda-pro` mainland / 嘉立创 EDA Pro 4.1.126.e878aa07，build `v41.2.1-jlc-sa-win-x64.6`；CLI capability probe 成功。
- `doctor`：top-level `ok=true`、connected=true、versionMatch=true、bridge 4.1.126.e878aa07。`mode query`：`HALF_OFFLINE`。这是环境基线，不证明插件已加载或目标工程已打开；没有切换全局模式。
- 本轮扩展软件验证：Windows 本地 Python **268 项通过、1 项平台能力专属跳过**；扩展 Node 合同 **12/12**；旧固定 EDA 动作 Node 回归 **235/235**；Python 编译、Schema 生成比对及三个 CLI 文档案例（退出码 0/1/1）通过。项目构建脚本 `.eext` 为 28,104 bytes、9 项成员，连续两次构建哈希一致：`3d59678b956e3d71d6bfe1e5f25355669ba226670282bcd3440b76d85cd67eec`。该 bundle 经官方 SDK 1.6.31 packager 生成的 `.eext` 为 28,424 bytes、9 项成员，SHA-256 `b490c1f1edb87bb398e01af540ff567fcbb7150a5d83849e5e9ee7bf3fbfa8bb`，9 项 ZIP 字节与输入相同。完整 SDK 依赖安装尝试的网络限制见[SDK 研究](research/g1-extension-sdk.md)。发布扫描、历史审计回执在忽略目录，不得提交私有或忽略证据。
- 本轮查阅了官方 API 参考并对比安装端 4.1.126 帮助，但没有安装或卸载扩展，也没有完成插件 UI 启动、真实 IPC 或 PCB 写入。只读运行时探测使用另一个由 CLI 启动、无当前工程的 half-offline 会话；用户发起的全在线 G0 会话只被观察，未切换、改模式或写入。Windows UTF-8 stdin 修复提交 `80c0f1671c602cb49adbda5634396f6c41c3c294` 的 GitHub Actions run [48030333819](https://github.com/hajimi1214/PCB-Agent/actions/runs/48030333819) 在 Windows 与 Ubuntu 均成功；这只证明 workflow 软件门禁通过。
- 后续台账更新提交 `b4a12fb22798a0336f00359b1d0e35e08ae0f6fc` 的专属 GitHub Actions run [48031374159](https://github.com/hajimi1214/PCB-Agent/actions/runs/48031374159) 已成功；页面确认整体成功，Windows/Ubuntu job 均完成。该小提交只更新 CI 证据台账，不代表扩展在 EDA 内安装运行。

- 2026-12-08 只读复查发现：官方 CLI 运行时 API 枚举在隔离的空项目 half-offline 会话中返回元件 `modify`、导线/过孔/折线创建及 PCB `save` 方法存在（固定观察脚本回执 exit 0）；这仅证明方法可见，不证明调用成功。Bridge 端口不可用，用户发起的全在线 G0 GUI 项目不用于 G1 写入；该状态检查未切换会话、模式或 PCB。
- 后续 IPC 审查确认当前版本没有可信 API 证明扩展面板 IFrame 所属 EDA 会话或工程路径；手填 session/path 与 CLI 会话清单不能建立该绑定。服务端 `native-copy.get` 和面板手填绑定已移除；未打包的历史 NativeEditExecutor 模拟实现已从源码删除，真实设计写入保持禁用。门槛 7、8 仍未完成。

2026-12-08 增量：提交 `e3767d9c3b5c8e2520531bb7e54117a6d62ac29c` 加入官方 Storage API 的模型校验任务日志，面板启动后恢复未决任务为 `outcome_unknown`，复用原 task ID 查询，不自动重提；提交前验证写入读回，Storage 不可用时只读捕获仍可用而提交禁用。随后 `3c44d59cd271875524a11e7e3174aa7891bb866d` 将经过 IPC 认证的 `KernelResponseError` 明确拒绝记录为终态失败，错误码持久化；传输/超时等不确定错误仍保持未知。定向测试：`edit.test.js` 25/25、`contract.test.js` 13/13、`panel.test.js` 4/4。以 `3c44d59` 为源码的完整官方 SDK 1.6.31 构建成功，10 项资源；`.eext` 为 37,642 bytes，SHA-256 `582f12b3cb5a3941247461c16b6c202c933b1dd346219c00647f3d258edc606b`，本地忽略目录回执已核对。该 SDK 构建和软件测试不证明 Pro 内 Storage 跨关闭持久性、真实插件安装/运行或端到端 IPC；代码提交 `3c44d59` 的 GitHub Actions run [48055589165](https://github.com/hajimi1214/PCB-Agent/actions/runs/48055589165) 已成功；本台账文档提交 `945c01f` 的 run [48057418882](https://github.com/hajimi1214/PCB-Agent/actions/runs/48057418882) 也已成功。

## 十二项强制门槛

2026-12-13 宿主安装增量：嘉立创 EDA Pro `4.1.126.e878aa07` 扩展管理器显示 PCB-Agent `v0.1.1` 已安装并启用，配置中的“允许外部交互”已勾选。随后只读 CLI `functions` 返回 PCB-Agent UUID `fc2772281b9343f9ad5a1fdcf366c810`、41 项安装资源、`isEnable=true`、`isAllowExternalInteractions=true`；`doctor` connected/versionMatch 均为 true，`mode query` 为 ONLINE。当前 CLI 会话没有选中工程（path=null）。扩展菜单启动和 IFrame 面板尚未观察到；宿主 IPC、真实工程读取及写入闭环仍未验证。安装证据只把门槛 2 从“未安装”推进到“已安装，启动待验证”，不将其标为通过。

| # | 强制验收门槛 | 状态 | 当前证据 / 尚缺证据 |
|---:|---|---|---|
| 1 | 可构建真实 `.eext` 安装包 | **PASS（本地构建/包结构范围）** | 冻结项目提交 `dff484579f5c4966e5a47f810f4180d2efae67d8` 已经 SDK 1.6.31 官方锁文件、esbuild 0.24.2 及完整 `npm run build` 生成 9 项资源包，全部成员字节比对通过，产物哈希 `4b0cba1b6f4ace8cbb77a3b0de7eb12416119bad53e6fbdf239506b5c28f1600`，详见[SDK 研究](research/g1-extension-sdk.md)。后续冻结提交 `f1615dada88b6f94a293fefb1f7ae8734ff187c5` 的 10 项资源也经完整官方 SDK 构建成功：34,291 bytes，SHA-256 `1fd32834d5e2b1d6c0d0940218d5edbe499fd74dfb312e66fc6b2b87403e7328`；所有成员与冻结输入或官方编译产物匹配。尚未由 Pro 4.1.126 官方导入器验证兼容；真实安装属于门槛 2 |
| 2 | 在嘉立创 EDA 专业版中实际安装并启动 | 部分完成（已安装） | 扩展管理器与 CLI 均确认 v0.1.1 已安装、启用且允许外部交互；尚未验证插件菜单动作、面板启动及实际 IFrame 生命周期 |
| 3 | 插件界面读取当前真实工程 | 未完成 | 尚无扩展 UI 的当前工程身份、模式或文档状态读数；CLI/既有 G0 回执不等同于插件执行 |
| 4 | 插件展示真实工程数据 | 未完成 | 尚无由插件产生并可核对的真实器件、Pin、Pad、Net 统计及 unknown 状态界面 |
| 5 | 插件与工程计算内核实际通信 | 未完成（软件 loopback 已验证；真实宿主未验证） | `extension/iframe/live-ipc.test.js` 以当前项目的 `KernelConnection`、`ModelValidationTasks` 和实际运行的 Python `KernelServer` 完成 `model.validate` 请求/结果往返；1 个合成 PCB 和 1 个合成原理图结果均有效，四类库存计数各为 1。仍缺嘉立创 EDA 原生 IFrame 中的 `SYS_WebSocket` 实际通信与真实工程输入，因此本门槛未通过 |
| 6 | PCB 统一数据模型 V1 建立并校验 | **PASS（Schema/软件语义范围）** | PCB-IR V1 dataclass 与 107,833-byte JSON Schema、严格 decoder、unknown/coverage/evidence 与输入目标声明匹配已实现；`Geometry.holes` 现使用 evidence-backed typed polygon holes，并由 `ir_geometry_to_polygon` 转换到确定性几何 `Polygon`；`tests.test_pcb_ir_v1` 定向测试 47/47。当前 EDA 捕获适配器仍不生成洞环字段，因此实际工程未读取到的洞环事实仍为 unknown；没有任何 real EDA 工程的 V1 全对象捕获声明。目标 `identity_sha256` 未重新认证，真实工程捕获范围仍有限；详见架构与适用范围 |
| 7 | 隔离工程中完成器件几何与铜图元修改 | 未完成（软件路径已实现；当前 Pro 在线，宿主未验证） | v0.1.54 仅允许 Pro 桌面离线模式、空白会话、本地新目标归档导入；写回只对本次导入返回且捕获的同一 PCB 目标开放，并在写前/每个原生操作前后/提交与读回时复核 Project、PCB 和复合 Board/SCH/PCB 身份。用户原生确认后先经 EDA extension Storage 持久化 pending attempt，再调用固定 Track/Via/器件 API；pending/unknown 防重放，同进程 Storage 对象内序列化 attempt。写后回读完整 ratline（只在完整时报告数量）及原生 DRC。定向 guard/design-apply/isolated-copy 45/45，panel host gate 1/1；SDK 1.6.31 双构建可复现，48 成员、275,201 bytes，SHA-256 5cb13c5e9c2061c9b2b4aca25a0597822929843eed553d14774d131ffe90f44e。提交 e0dd7c5 的 Actions run 50720429670 整体成功并产出官方 SDK artifact。本机固定 CLI 当前仍为 ONLINE；没有真实 Pro IFrame、Storage 跨 panel/重启持久性、本地导入或工程写回证据。跨独立 IFrame 原子 compare-and-swap 也未验证 |
| 8 | 修改后保存并独立会话重新打开验证 | 未完成 | 代码具备保存后原生逐操作读回，并明确将结果标为 not_independently_verified；本片未在 EDA 执行。尚无 G1 写后隔离工程的独立新会话重开和比较证据 |
| 9 | G0 回归核心门槛保持通过 | **PASS（冻结证据 + 本地软件回归）** | 精确基线 CI run 47910697464 两平台成功；G1 分支当前 Windows Python 268 通过、1 合理 skip 和 Node 固定动作 235/235。G0 真实工程 14/84/96/19/8、原生保存、独立重开和 19 文件完整性仍见[G0 报告](g0-acceptance-report.md)，本轮未写原板。G1 双平台 CI run [48030333819](https://github.com/hajimi1214/PCB-Agent/actions/runs/48030333819) 已 SUCCESS（Windows、Ubuntu）；G0 真实工程门槛仍按冻结报告证据 |
| 10 | 至少两个新增、特征不同的真实工程读取与范围验收 | 未完成（样本已准备） | 已取得 Adafruit MacroPad RP2040 rev D（CC BY-SA 3.0）和 SparkFun Thing Plus RP2040（硬件 CC BY-SA 4.0）的 EAGLE `.sch/.brd` 文件，固定来源提交、许可副本、文件 SHA-256 和 `known-development` 盲测排除状态记录在本机忽略目录 `local/g1-samples/`。Python 标准库 XML 静态解析分别得到 board element/signal 99/79 与 134/62；这只证明输入 XML 可解析，不是 Pro 导入、插件读取或适用范围验收。尚缺 Pro 4.1.126 隔离工程导入、插件读取回执及字段范围核对，因此门槛未通过；CAD 不进入 Git、扩展包或盲测集。 |
| 11 | Windows 和 Ubuntu G1 软件 CI 通过 | **PASS（`70a618d` 基线；后续代码需各自 CI）** | [run 48875135945](https://github.com/hajimi1214/PCB-Agent/actions/runs/48875135945) 精确绑定 `70a618d8b6d3ddfe2a566dab5302182022910ace`；公开运行页显示 Success，Windows、Ubuntu 与 Official SDK install package 三项作业全部成功，生成三份扩展包产物。此后代码变更不能借用该结果。此前失败记录保留 |
| 12 | 真实插件演示、安装包和工程证据 | 未完成 | 已交付本地 Windows 便携 ZIP、源码预览 ZIP 和 `.eext`，使用入口见[预览包快速开始](preview-quickstart.md)；尚无真实 EDA 插件运行截图/视频或完整写后工程验证证据，离线启动器演示不替代真实宿主演示 |

## 当前 G1 开发状态

2026-12-21 v0.1.57 生产门槛清单：面板与脱敏候选设计报告新增 `pcb-agent-production-gate/1`，将软件候选、隔离目标绑定、原生写回、原生 DRC、电气连通、制造/CAM/DFM、持久化保存和独立会话重开分开列项；只有八项均有明确 `pass` 才能标记 `ready_for_production=true`。当前本机 Pro 仍为 ONLINE，未产生真实写回回执，因此该清单不会把软件候选或同会话 `save()` 误报为生产通过。新增模块定向回归 3/3、面板回归 25/25、`panel.js` 语法检查和 diff 检查通过；这仍是软件/包合同证据，不是真实 EDA 验收。

2026-12-21 v0.1.56 官方候选 CI：提交 709ac970dfd772c21766e08c56bc2fb1c4219356 的 Actions run 50731888829（GitHub Actions 页面）整体完成成功；官方 SDK eext artifact 页面 digest 2e661ba2802dd3f8076b7c6cf936717d99aba0a5e60266b0a2775961757a21d5。这确认 CI 构建/合同作业和包产物成功；不验证当前在线 Pro 的真实面板、离线导入、储存持久性、真实写回、独立重开、DRC 或制造。

2026-12-21 journal 容量预检：per-Board 256 attempt 日志满时，inspect 与 begin 都返回 history_full，面板预检因此保持按钮禁用，不再留一个只能点击后拒绝的边缘态。guard/design-apply/isolated-copy 45/45、面板 host gate 1/1、语法检查通过。版本清单/IPC 标识与 v0.1.56 一致，固定 SDK 1.6.31 双构建可复现，48 成员、275,203 bytes，SHA-256 c44815f35fde75bbbdbfc46dbf72e830b54f16808ae9f618d009c6b9d798f505，候选校验通过；真实 Storage 生命周期/真实宿主写入仍未验证。

2026-12-21 在线模式恢复文案：固定 CLI 只读查询证明当前 EDA 为 ONLINE，且 Pro 4.1.126 CLI 帮助将 Online 列为不可切换模式；面板文案不再要求“手动切换”当前在线会话，而提示需由用户另行提供离线启动环境，不关闭、不改模式、不打开工程。定向 panel host-check 1/1、语法检查通过。v0.1.54 固定 SDK 1.6.31 双构建可复现，48 成员、275,201 bytes、SHA-256 5cb13c5e9c2061c9b2b4aca25a0597822929843eed553d14774d131ffe90f44e，候选校验通过；此处记录 CLI/代码事实，不代表插件 UI 实测。

2026-12-21 v0.1.53 可下载候选：提交 65bd1ecc406db8ab3677c9ab13ca4042b2f50a83 的 GitHub Actions [run 50716781905](https://github.com/hajimi1214/PCB-Agent/actions/runs/50716781905) 已显示整体成功；官方 SDK artifact pcb-agent-official-eext-65bd1ecc406db8ab3677c9ab13ca4042b2f50a83 页面摘要显示 269 KB，artifact digest 7adb9fc1b112885a16f907209bf5e159363746eaca1b9ba0e1a82f31cb4e3ac3。本地 official SDK builder 对同源码双构建一致的 eext SHA-256 为 cf8e057baa7d018daf11c82031b792d25427e616a381c65530a543d32a6b85a7。CI/artifact 只证明软件与交付包构建成功，不证明 Pro 内真实插件运行、导入、写回、保存重开、DRC 或制造通过。

2026-12-21 attempt journal 重新探测：每次针对当前自动设计任务重新生成写回计划时撤销旧的 guard probe generation/key/state，避免同 plan 摘要重建后复用旧成功/错误缓存；随后重新从 EDA extension storage 读取 journal。panel host gate 1/1 与 panel.js 语法检查通过。v0.1.53 固定 SDK 1.6.31 双构建可复现，48 成员、275,036 bytes、SHA-256 cf8e057baa7d018daf11c82031b792d25427e616a381c65530a543d32a6b85a7，候选校验通过；本地 UI 合同不证明真实 storage 多窗口一致性。

2026-12-21 面板预检持久化 attempt：生成有效的隔离 PCB 写回计划后，写回按钮保持禁用并异步检查 per-Board journal；checking/Storage 错误/pending/unknown/同计划已成功均显示具体 blocked 状态，只有无 unresolved attempt 且不是重复计划时才可点击。点击 handler 仍再检查并以 begin 原子序列化，作为纵深防御。面板 host gate 定向回归 1/1、语法检查通过。v0.1.52 固定 SDK 1.6.31 双构建可复现，48 成员、275,020 bytes，SHA-256 db8bcf847dae6738192bbd66b808e017427b7436ac51a4b95b81e04df866f51c，候选校验通过；这只验证软件和包，不证明宿主 Storage 生命周期。

2026-12-21 当前安装端模式只读复核：固定 lceda-pro mode query 返回 ONLINE；本次未切换全局模式、未导入归档、未读取/打开 PCB 工程、未写设计或运行 DRC。软件写回路径要求 OFFLINE，因此本机真实隔离导入/写回仍未验证，不能把代码/SDK 合同测试视作 EDA 生产验收。

Storage/guard 说明：日志中的“重开仍锁定”仅是同一 storage mock、重建 guard 实例的 Node 合同回归；扩展使用官方 storage API 的真实持久性、API readback 语义、单个项目多个 panel realm 的并发原子性，均未在 EDA 验证。它不能代替真实保存重开验收。

2026-12-21 写回同进程并发 guard：不同 guard 对象但共用同一 sys_Storage 对象时，以 per-Board promise queue 串行 inspect/begin/settle；并发 begin 最多一个创建 pending，其余看到 recovery-required。该锁不提供 EDA 多窗口/多 IFrame 之间的原子 compare-and-swap，不能据此宣称跨上下文并发写入已验证。guard/design-apply/isolated-copy 45/45，v0.1.51 固定 SDK 1.6.31 双构建可复现，48 成员、274,615 bytes、SHA-256 a195723765430435304dd83acec94c39a3992a9d90d192ba255c7e3845a039f2，候选校验通过。

2026-12-21 guard 错误恢复 UI 锁定：写入 attempt 存储、读回或结算出现 guard error 时禁用当前写回按钮，直到生成新计划并重查持久化状态；磁盘中的 pending/unknown 仍由 guard 判定，不会因清除内存错误标记解锁。writeback-guard/design-apply/isolated-copy 44/44，面板宿主门禁 1/1、语法检查通过。v0.1.50 固定 SDK 1.6.31 双构建可复现，48 成员、274,445 bytes、SHA-256 0985e0f2cd5d999b912b48894b4e87ff970f0476de5bff62d73aa51cadda0dd1，候选校验通过；真实插件 Storage 行为仍未验证。

2026-12-21 写回防重放容量与模式门禁：per-Board journal 保留成功计划摘要直到 256 attempt 上限；达到上限时拒绝后续写入，不通过删除成功 attempt 重放旧计划。面板依据当前 EDA 模式禁用在线/半离线副本导入和写回，原生写入口每次 assertTarget 都复查 Pro 离线模式，若授权后模式变化则中止当前 attempt 并保留 unknown。新增容量、在线拒绝、授权中途模式漂移回归，guard/design-apply/isolated-copy 44/44、面板 EDA 在线模式门禁 1/1、语法检查通过。v0.1.49 固定 SDK 1.6.31 双构建可复现，48 成员、274,415 bytes、SHA-256 72721ed410b6e8aeb723979471db810d2302adca08104e6825b6d829f049b079，候选成员校验通过。真实 EDA 模式、Storage 持久性及写入仍未在宿主验证。

2026-12-21 持久化写回 attempt 防重放：授权对话框确认后、任何 native write command group 前，先把 per-Board identity hash、plan/target 摘要、pending attempt 写入 EDA extension user storage 并读回确认。成功、rollback 或 unknown 均写终态；pending/unknown 在 panel reload 后仍锁定同 Board，成功同一 plan 拒绝重复，确认回滚后可新 attempt。Storage 缺失/读写失败/记录结构错误 fail-closed；不存工程路径或图形对象内容。新增 guard journal 定向回归，writeback-guard/design-apply/isolated-copy 40/40、panel host gate 1/1、语法检查通过。v0.1.48 固定 SDK 1.6.31 双构建可复现，48 成员、274,129 bytes，SHA-256 cc4f7dc779b9f11e9d2f40e4d217c39f9740fa3be6960e4f2141352ee901e181，候选成员校验通过；尚未在真实宿主测试。

2026-12-21 离线导入不确定恢复：importProjectByProjectFile 已分派但结果未知时仍不允许自动重试，并在面板仅提示生成目录名（不输出用户选择的完整磁盘路径），方便用户在刚选的父目录内手动核对。isolated-copy/design-apply 回归 31/31，面板宿主门禁 1/1；v0.1.47 固定 SDK 1.6.31 双构建可复现，47 成员、271,451 bytes，SHA-256 6b6955a3121fc78af97e823e33dee7dcca2d28c8df00254a72761e9521521e5a，候选成员校验通过。真实 EDA 导入、绑定和写回仍未验证。

2026-12-21 原生写回 Board 身份门禁：写入前、每个原生操作前后、提交与保存/读回时均从固定官方 getCurrentBoardInfo 读取当前 Board，重新核对复合 parentProjectUuid/SCH UUID/PCB UUID 与计划身份及当前焦点 PCB；API 缺失、抛错或 Board 漂移均 fail-closed，且不回滚到已漂移的别的 Board。新增 Board reader 抛错零写入及写中 Board 漂移时不 commit、不 rollback 回归，定向 design-apply/isolated-copy 32/32，面板宿主门禁 1/1，语法检查通过。v0.1.46 固定 SDK 1.6.31 双构建可复现，47 成员、271,380 bytes、SHA-256 3ad50e8434c1ccc8cf96d6245516814816c9f44951ded3befe5530d4a011e6d0，候选成员校验通过；仍未在真实宿主验证。

2026-12-21 Board 树导入约束收紧：最初放宽“每块 Board 必须带 SCH”后复查发现，本插件捕获绑定仍要求目标 Board 同时拥有已观测 SCH/PCB；现要求导入工程所有 Board 同项目且至少一块双文档关联，允许其他 Board 是 SCH-only 或 PCB-only。对应定向用例覆盖可捕获多板和无任何双文档关联两种情况，最新 isolated-copy/design-apply 29/29 通过。v0.1.45 固定 SDK 1.6.31 双构建可复现，47 成员、271,139 bytes，SHA-256 7832bb316d2866a98d408484e2e8a21d8beb4a69aee295d5fd6230ca7764ce05，候选成员校验通过；仍未证明真实 Pro 导入、绑定或写入。

2026-12-20 隔离导入工程树兼容性：按本地锁定 SDK Board 示例确认 schematic/pcb 均可选；导入门禁现在要求所有 Board 属于导入项目且至少一个 Board 有 PCB，不再要求每块板都有原理图。新增多板含 SCH-only Board 用例，isolated-copy/design-apply 定向回归 28/28。此为 API 合同软件验证，真实导入与 Board 树回读仍未验证。v0.1.44 固定 SDK 1.6.31 官方构建器双构建可复现，47 成员、271,112 bytes、SHA-256 ea58c2d5cef60e7ed02bd09018886724c908ab1279ff63488bd09c7a877773fe，候选成员校验通过。

2026-12-20 隔离副本写回软件路径：面板新增用户确认的离线本地归档导入，不覆盖已有目录、不上传或改写源归档；只接受 Pro 桌面离线模式和本地驱动器路径，导入结果歧义时锁定重试。返回的项目身份与当前捕获 PCB 用进程内对象绑定；仅对新生成、计划摘要有效且仍在同一项目/文档的操作开放官方 Track/Via/器件 API，写前逐项重新断言目标，写后保存并读取实际几何。用户可逐次拒绝；提交后状态未知时 fail-closed。计划摘要绑定同时涵盖 incremental ratline metadata；写后允许捕获 digest 因原生对象变化而变化，但要求稳定项目、Board、PCB 文档身份。定向 design-apply 与 isolated-copy 测试 23/23、面板无宿主绑定回归 1/1、panel.js 语法和 git diff --check 通过；v0.1.36 官方 SDK 1.6.31 本地双构建及 47 成员包校验通过。**尚未真实调用 EDA 本地导入或写回，未证明目标身份绑定可在宿主使用，未保存重开、未运行 DRC/CAM/DFM；此为软件功能证据，不是生产验收。**

2026-12-20 宿主确认门禁修正：导入和写回不再依赖浏览器 confirm，而改用锁定 SDK 类型定义的 sys_Dialog.showConfirmationMessage 回调，取消/缺 API 均 fail-closed；离线导入按钮也要求原生确认能力。isolated-copy 与 design-apply 定向回归 27/27、面板无可信绑定回归 1/1、panel.js 语法检查通过。Context7 查询服务因月配额耗尽不可用；此处 API 签名依据仓库安装锁定的 Pro API Types 0.4.29 声明和其内置示例，不是当前宿主运行时证据。修正后包版本升至 v0.1.37，真实 Pro 对话框、导入、写入、重开和 DRC 均仍未验证。

2026-12-20 隔离写回并发门禁与包更新：启动任何 PCB 刷新时立刻撤销旧内存绑定，刷新期间及 EDA 原生确认 API 缺失时禁用写回；执行回调再检查刷新状态。定向 design-apply/isolated-copy 27/27、面板宿主门禁 1/1、语法检查通过。固定 SDK 1.6.31 官方构建器双构建可复现，v0.1.39 eext 47 成员、270,084 bytes、SHA-256 071f13358e3230e0b3e45d27af5d0ba2618cec4c55911e329862c25a2a7e18f4，离线候选成员校验通过。真实宿主确认/导入/写入/重开/DRC 与制造仍未验证。

2026-12-20 写后 DRC 闭环接线：受控写入、保存和同会话逐项读回成功后，面板刷新当前 PCB 并自动调用既有原生 DRC 捕获流程，分别显示 passed、failed、incomplete 或 unknown；DRC 违规不会被隐藏或把候选称为生产通过。面板宿主门禁定向回归 1/1 和 panel.js 语法检查通过；这是代码路径接线，尚无真实写回后 DRC 运行证据。固定 SDK 1.6.31 官方构建器双构建可复现，v0.1.40 eext 47 成员、270,297 bytes、SHA-256 a6f619c3203addc3fdcde0cc094e96cebdb27171c8a67b53b9ebf56d0ce0a15f，候选成员校验通过。

2026-12-20 条件式原生写回报告：设计报告仅在写回 receipt 的 task ID 与当前候选任务、candidate ID 与当前选择同时匹配时附带脱敏事务摘要；包括 attempt/plan 摘要、操作数、原生读回、save/reopen 状态和 DRC 汇总，不导出具体原生对象 ID。目标变更或文件导入结果不会错误继承旧回执。定向 design-apply/isolated-copy 27/27、面板宿主门禁 1/1、panel.js 语法通过。v0.1.41 固定 SDK 1.6.31 官方构建器双构建可复现，47 成员、270,804 bytes，SHA-256 9fa32964274a00c7eb8e673c89722628b54c84cc7989a72bc6705bd13ab40b57，候选成员校验通过。全部为软件/离线包证据，真实写回回执仍未产生。

2026-12-20 写回报告未知状态语义与包更新：报告将 outcome_unknown 写入数置为 null，并单独给出尝试操作数/事务状态；rolled_back 记为零当前写入，避免把失败或回滚冒充完成。面板宿主门禁回归 1/1 与语法检查通过。v0.1.42 固定 SDK 1.6.31 双构建可复现，官方 eext 47 成员、270,849 bytes、SHA-256 4cbf261c1c96c1f61dcde676678fb77708ff75bc70294cdef6e043a81520e770，包成员校验通过。仍未在真实 Pro 中运行写入或 DRC。

2026-12-20 写后完整飞线读取接线：授权写入、保存与同会话读回后，自动调用既有有界原生 ratline 捕获，再调用原生 DRC；只有 ratline API 明确完整才汇报 total，超限/未知不报零。候选设计报告追加精简 ratline 完整性/数量和 DRC 状态，但电气连通仍标为 not_performed，避免将零飞线等同电气/制造通过。面板宿主门禁 1/1、语法检查通过。v0.1.43 固定 SDK 1.6.31 双构建可复现，47 成员、271,081 bytes，SHA-256 1f92fc12a31b8e6c8aa3cab50b87ffb6e11b6c9436c2fc153639569244a0c901，候选成员校验通过；未真实运行。

2026-12-18 软件路由增量：PCB-IR 现将具有同板来源、ROUND 原生孔事实与 typed 孔径一致、零孔偏移、可用铜层信息且网络事实明确为 NetReference(net_id=None) 的 NPTH Pad 转为全活动铜层障碍；几何坐标经所属 Footprint frame 变换，障碍按外包 AABB 进入布线与独立网格验证，不加入网络终端列表。Plated THT 仍要求已观测零偏移与既有环形 Pad 条件。8 个不同定向测试通过，覆盖路由绕障、无网/已连接区分、偏移证据字段绑定与既有 Pad 来源校验；这仅是软件证据，不证明真实 EDA 捕获、原生 DRC、工程写入或保存重开，强制验收状态不变。

后续增量：拥有归属未知但来源/几何完整的 Pad 若网络显式为空，作为静态物理 keepout 进入自动设计；网络 unknown 或实际绑定网络则 fail-closed，避免丢失终端或铜约束。该门槛保持用户电气和机械边界，不推测未分配 Pad 的器件/网络关系。tests.test_autodesign_from_ir 18/18 通过，覆盖三种 Pad-kind 推导、NPTH 随组件位姿移动、未分配 Pad keepout 绕行、未知/有网拒绝及 THT/切除区既有边界；另 iframe/panel.test.js 对应失败诊断回归 1/1、iframe/contract.test.js 空网络事实合同 1/1 通过。均为离线软件/合成 PCB-IR 证据，不是真实 PCB 捕获或宿主验收。

同日 CI 修复：公开 Windows/Ubuntu job 均失败在 Run unit tests，失败项为多端树选择和 synthetic PCB-IR 离线重开。前者的内部路由 fixture 有意不含 Pad-kind，独立终端接触子校验现只在显式 physical kind 存在时运行（生产输入仍由 _prepare 强制完整 Pad-kind）；后者补齐 synthetic SMD 的无孔 raw payload，并重算 PCB-IR canonical payload digest。相关 PCB-IR 自动设计模块与两条原失败回归共 21/21 通过。本修复后的 Actions 尚待远端运行；旧失败 run 不计为通过。

同日候选预览增量：插件离线 SVG 预览现在分别显示单层 SMD、带孔径/铜层列表的 THT Pad 与带全层机械禁布标记的 NPTH 孔，不再静默漏掉需要多层表达的 Pad。预览回归 4/4 通过；它仍是所选候选的毫米示意，不表示 EDA 原生几何、DRC 或制造验证。

同日几何预览补充：只在最终选中候选附加精确板框范围和至多 1,024 个经网格解析的静态障碍 AABB，避免重复候选导致结果膨胀；列表达上限时明确标记截断。坐标以有界精度十进制 mm 输出，供 SVG 和使用者读取。预览将 cutout/hole/keepout、未分配 Pad 障碍与板界绘成分层示意，不把动态组件孔错误固定在源坐标。跨 PCB-IR 路由与预览 Python 回归 4/4、SVG 回归 5/5、面板接线 1/1 通过；后续回归确认预览不重复执行 THT 接点选择。障碍外框为保守 AABB；示意不等同原生几何、连通、DRC 或制造验证。

CI 回归闭环：修复多端树软件回归与 synthetic PCB-IR 无孔事实后，提交 61d4ab4 对应 GitHub Actions run [50379960628](https://github.com/hajimi1214/PCB-Agent/actions/runs/50379960628) 的 Windows、Ubuntu、Official SDK install package 三项 job 全部通过。该运行证明该提交的软件/打包门槛通过，不代表真实 EDA 宿主、工程写回、原生 DRC 或保存重开验收通过。

交付 artifact：提交 d9d1ef2 的 Actions run [50385696207](https://github.com/hajimi1214/PCB-Agent/actions/runs/50385696207) 已提供 pcb-agent-official-eext-d9d1ef2590d62dd6ce250c8eec9b93e96329e313，235 KB，公开 Checks 页摘要 SHA-256 fb3126a6fc19db1c07b7c51036a34523881b57f27dc3f177f9973795484fd18f。这是包含选中候选 THT/NPTH、板框及保守静态障碍预览代码的 SDK 官方包 artifact；真实客户端安装与运行仍未验证。

同日核心回归：提交 3b6bc85（候选障碍十进制 mm 表示）的 GitHub Actions run [50393052799](https://github.com/hajimi1214/PCB-Agent/actions/runs/50393052799) 的 Windows、Ubuntu、Official SDK install package 三项 job 均成功；该提交覆盖静态预览范围的核心与 SVG 定向测试也通过。此为源码/CI/包构建证据，不是 Pro 宿主安装或真实设计验证。

随后提交 44c17da 的 GitHub Actions run [50388463268](https://github.com/hajimi1214/PCB-Agent/actions/runs/50388463268) 也已在公开 Checks 页确认 Windows、Ubuntu 与 Official SDK install package 三项 job 全部成功；本地复用定向 THT/预览回归通过。真实 EDA 宿主和工程写入边界不因 CI 通过而改变。

2026-12-18 自动设计接线增量：组件拥有且具有完整同板 ROUND/typed 孔径、零偏移、未镀层及 NetReference(net_id=None) 事实的 NPTH Pad 在 design.autoplan 中以机械圆孔障碍参与候选路由，障碍按候选器件位姿重新换算；缺少 Pad-kind 标签时仅凭完整 NPTH 物理障碍或经过路由桥验证的镀通孔事实确定性推导 npth/tht，显式矛盾标签拒绝。仅移除相同 Pad ID 的静态源坐标障碍，原生 HOLE 与未分配机械 Pad 仍作静态 keepout。含 NPTH 绕障候选、既有 THT/SMD 与切除区路径的 7 项定向回归通过，候选独立网格验证通过且无 EDA 写入。此为软件/合成 PCB-IR 证据，真实嘉立创工程输入、宿主、原生 DRC、写回与保存重开仍未验证。

同日后续：Pad-kind 缺失或 unknown 可在路由桥已严格生成对应 NPTH 物理孔障碍时归类为 npth，由 observed plated+drill Facts 推导为 tht，或由单层、无孔、未镀且已分配 Net 的完整事实推导为 surface/smd；显式矛盾标签拒绝。覆盖三类自动归类、THT 保持及不确定孔事实拒绝的 4 项窄回归通过；不改变原生验收门槛。

同日插件 PCB-IR 接线：仅当原生 Pad 网络 getter 返回已观测空字符串时，捕获适配器记录 NetReference(net_id=None) 并保留字段证据；getter 缺失、undefined 或未解析网络仍为 unknown，不推断为空网。参考当前 Pro API 类型包的 getter 签名和“空字符串表示无网”的创建示例；这是 adapter/合同软件证据，非真实宿主运行验证。2 项定向 Node 合同回归通过。

2026-12-09 新增 PCB 物理叠层只读捕获：面板尝试调用 Pro 4.1.126 Beta `pcb_Layer.getStackup()`，展示 API 原始层序、材料、厚度和介电字段；缺字段/异常保持 unknown。现已将捕获值映射到独立的 PCB-IR V1 `physical_stackup` 字段，保留总厚度、原始单位/厚度表示、层 kind、保持孤岛字段、API 数组行序及逐字段证据，并记录独立 coverage。Python PCB-IR 定向测试 47/47、扩展合同测试 17/17 通过；当前项目 `.eext` 构建包含 15 项资源。该功能仍没有真实宿主 API 调用，因此不能视为当前工程实测；物理叠层字段的 software coverage 不会被解读为工程读取完整。原生层 ID 不映射到普通板层，因为 ID 命名空间尚未通过真实 API 实测确认。提交 `c28aa4ca0bf4d48542cda79bfd29933c07fb9f88` 的扩展源已由官方 EasyEDA SDK 1.6.31（固定提交 `53b8e442452a064418e84ed0abf91f789e3160e2`）重建为 15 文件成员 `.eext`，67,981 字节，SHA-256 `ac19deff2e32ee25050d014d99061f31635c62782dc558c1f7bd994a72d13c19`；已打包资源与构建输入哈希一致，编译入口与 SDK 输出一致。构建产物保留在本地忽略目录；它证明的是 SDK 构建与包成员完整性，不是 Pro 导入、插件启动或真实 API 调用。此前提交 `585bd559ba184221ee688283edbffb865a8d0e18` 的同版本 SDK 包为 66,858 字节，SHA-256 `af233f5cff8324a27922e980b55022f41a2ecfc2e3b1b81c146bdeab33bbdedb`。安装/菜单/真实读取仍未验证。

近期新增面板 Origin 展示切片已通过 `panel.test.js` 定向测试 12/12，并确认新 `.eext` 包含 `iframe/index.html` 和 Origin 读取逻辑；包 SHA-256 为 `55cf695fc362b06b5a6ae72da838a62c89c604a53583fd75a989897cf2788fb7`。该值来自本次软件构建，不表示真实 Pro IFrame Origin 或宿主 IPC 已验证。两个许可明确的 EAGLE 开发样本也已在被 Git 忽略的 `local/g1-samples/` 固定提交并完成 XML 静态解析；样本细节只在本机清单，待进入隔离 Pro 工程后再做真实捕获。门槛 10 仍未完成。

截至 2026-12-09，近期软件切片已提交至 G1 分支：`845fd5a` 增加按需运行的原生 PCB DRC 及面板明细（DRC runner/panel 定向测试 16/16，通过构建并确认 `.eext` 含 DRC 模块）；`008e76d` 增加分页读取和展示 PCB ratline（reader/panel 定向测试 16/16）。随后发现 `008e76d` 的包未包含 `ratlines.js`，提交 `36c1b6b` 修复扩展包和 CI 的文件清单；修复后 `.eext` 构建为 12 项并确认同时包含 DRC 与 ratline 模块，面板定向测试 11/11 通过。`ed78ec4` 更新 README，说明这些只读工具的用法和限制。提交 `dbdcb91` 增加用户手动导出本地 PCB-IR V1 JSON，`panel.test.js` 定向测试 11/11 通过；提交 `83370d7` 增加线段胶囊体与多边形区域（含洞区）的确定性关系计算，`test_geometry.py` 定向测试 27 项通过。提交 `2fc323b` 将 `geometry.evaluate` 接入认证 IPC 与面板 JSON 试算；Python `protocol` 定向测试 11 项、`service` 定向测试 21 项及面板/契约 Node 定向测试 27 项通过，`.eext` 构建含 12 项成员。图形输入由用户提供，并非当前工程捕获图元。该提交的 Actions run [48238593536](https://github.com/hajimi1214/PCB-Agent/actions/runs/48238593536) 查询时 Ubuntu 成功、Windows 仍在运行。提交 `927b073` 补充重连后恢复几何任务的定向断言，并使台账与远端 `codex/g1-native-plugin` 当前提交一致；其 Node 定向测试随后为 27/27。最新本地 `.eext` 构建为 12 项、SHA-256 `28e9dcbaed39153d5d7157a761eececd4b17c25a13f84b205648949e93cf63b3`。这些仍是软件 IPC/面板测试与打包验证，尚未在嘉立创 EDA 真实宿主中验证；几何关系计算不等同于 DRC 或铜几何连通。因缺少可信 IFrame 会话/工程绑定，原生写入仍保持 fail-closed；G1 验收门槛状态不变，整体仍 **IN PROGRESS**。

2026-12-10 新增三个已推送的面板排错入口：`90f2224` 从唯一 Net 行按精确名称筛选捕获铜图元；`3ee4b33` 从 Net 行重新读取当前 PCB 飞线并筛选该 Net；`e404eda` 在 DRC 对象 ID 唯一匹配已捕获铜图元时提供直接筛选。对应 `panel.test.js` 定向测试 13/13 通过，`.eext` 软件构建包含 17 项资源（80,032 bytes，SHA-256 `45933ae5aa15640289d9fa4afa0df83c38cec23d8b1d6d4328099a2c8534f5d0`）。这些是自动化面板/API fixture 与软件打包证据，尚未在嘉立创 EDA Pro 宿主安装或运行；没有证明真实工程读取、DRC 定位或铜几何连通，G1 状态仍为 **IN PROGRESS**。

随后三个 G1 面板功能切片已推送至 `codex/g1-native-plugin`：`c856a84` 增加原理图 Pin—PCB Pad 未确认候选对照，并将 Board、coverage、重复候选、Net/NC 冲突及 unknown 分开显示；候选引擎定向测试 5/5、面板测试 16/16，`.eext` 构建包含 20 项资源。`90ac462` 增加候选报告 CSV，全量导出 coverage、unknown、理由与冲突并防护公式文本；CSV 和面板定向测试 19/19，`.eext` 为 22 项资源。`1b5eb41` 增加候选搜索及状态筛选；搜索先作用于完整报告再限制可见 300 行，冲突筛选只列明已观测冲突且导出不受筛选影响；面板测试 16/16、扩展构建成功，`.eext` 为 22 项资源。以上均为自动化软件与打包验证；未在真实 EDA 宿主验证，候选不是 Pin—Pad binding，G1 强制门槛状态没有变化。

`102290d` 扩展 PCB-IR V1 的 `BoardPrimitive`，新增可选的 `native_geometry_json` 原始 API 载荷，逐字段保留走线、圆弧、过孔、板框和覆铜源值及 evidence refs；字段/载荷超过边界或不可安全序列化时明确为 unknown。载荷声明单位与坐标框架未知，原 `geometry` 仍为 unknown，不因此推断几何、连通或 DRC。旧 PCB-IR V1 记录仍可解码。验证为 PCB-IR 定向测试 48/48、扩展合同测试 18/18 及 `.eext` 构建成功（22 项，99,774 bytes，SHA-256 `057e8559b6ce802f99a9beebfc786f889ea37a3ad4c728b45095900461502045`）；构建包中确认包含最新转换器。以上只证明软件合同、模型校验与打包，不代表真实 EDA 工程读取或宿主运行；G1 门槛状态不变。

`6a928c6` 在同一 PCB-IR V1 数据底座为 `PhysicalPad` 新增可选 `native_pose_json`，保留已捕获的原始 X/Y/旋转值、逐字段 observed/unknown 状态及 evidence refs。载荷将坐标单位、坐标框架、旋转约定均标为 unknown；可计算的 `local_position`、`local_angle_degrees` 和 `mirrored_x` 仍保持 unknown，不据此生成器件/Pad 变换。旧 V1 记录仍可解码，缺失 evidence 的事实会被校验器拒绝。PCB-IR 定向测试 49/49、扩展合同测试 18/18，`.eext` 构建含 22 项资源（SHA-256 `cfd2ca2b3de3750305225a487deb9f87d11e468ff8e5c1caf2720a3f52ef692d`）且已确认包含最新转换器。以上是软件/schema/打包验证；真实 EDA 捕获、坐标语义和宿主运行仍未验证，G1 门槛状态不变。

提交 `8b347b1` 的 GitHub Actions run [48441197286](https://github.com/hajimi1214/PCB-Agent/actions/runs/48441197286) 在 Windows 与 Ubuntu 的包成员校验，以及官方 SDK 包构建步骤失败；前序 Python、Schema、TypeScript 和扩展构建步骤成功。窄排查确认两个构建清单均漏列已存在的 Pin—Pad 候选 JS 资源。修正后，项目扩展构建产物与打包脚本清单逐项一致（22 项）；固定 SDK `53b8e442452a064418e84ed0abf91f789e3160e2` 的官方打包流程也实际成功，产生可复现的 22 项 `.eext`（100,127 bytes，SHA-256 `8f433ac38775678037af87d58d3f3b5fd4f2c684321dc4656979a27b1bb83ef9`）。后续 Actions run [48443990678](https://github.com/hajimi1214/PCB-Agent/actions/runs/48443990678) 与 [48449753395](https://github.com/hajimi1214/PCB-Agent/actions/runs/48449753395) 未再显示 Windows/Ubuntu 包成员校验失败注释，但官方 SDK job 仍于第 6 步失败，具体根因尚未验证；G1 门槛状态不变。

2026-12-10 在 `Component` 增加可选 `native_pose_json`，保留捕获到的 X/Y/rotation/mirror 原值及逐字段 evidence；单位、坐标框架、旋转与镜像约定保持 unknown，现有可计算 `pose` 不变。元件锁定值仅在原始字段为 Boolean 时映射，其他类型仍为 unknown。字段由现有 PCB-IR V1 Schema 生成器产出，并保持旧记录可解码。定向检查：新增 Python IR 用例 1/1、扩展合同捕获用例 1/1（包含 Python PCB-IR 校验），`git diff --check` 通过；未运行全量测试或扩展构建。此为软件模型与 fixture 验证，不代表真实 EDA 捕获或宿主运行，G1 状态仍为 **IN PROGRESS**。

随后已推送四项 G1 用户功能切片：`dcc1dc2` 为 Pin—Pad 候选报告标明原理图与 PCB 各自的文档 UUID、捕获摘要和时间，并在原理图重读时作废旧暂存（候选、CSV、面板定向测试 25 项通过）；`86c48e2` 在 DRC 对象 ID 唯一匹配捕获元件时提供器件中心示意定位（面板定向测试 16 项通过）；`515b2f7` 将飞线坐标和长度明确标成 API 原始值、单位未验证（定向测试 1 项通过）；`0c35b34` 在来源唯一时将文档类型、文档 ID 和捕获 SHA-256 前缀加入 PCB-IR 下载文件名及状态提示（面板定向测试 2 项通过）。以上均为软件面板/CSV 行为，不代表真实 EDA 宿主运行或会话身份认证，G1 门槛未变。

包清单修正提交 `3509b64` 的 GitHub Actions run [48443990678](https://github.com/hajimi1214/PCB-Agent/actions/runs/48443990678) 整体失败；随后提交 `0c35b34` 的 run [48449753395](https://github.com/hajimi1214/PCB-Agent/actions/runs/48449753395) 也有相同结果。公开注释中两次都只显示 `Official SDK install package` 第 6 步失败；Windows/Ubuntu job 只有 action 运行时弃用警告，未见包内容校验失败注释，因此两平台包成员检查看起来已通过，但不能据此把整条 CI 判为通过。官方 SDK 打包在 CI 固定 Node 20.17.0 环境仍失败；固定 SDK 在本机 Windows 已成功打包，但公开日志页要求登录、日志 API 受限，故 CI 根因仍未验证，不作推测。G1 继续 **IN PROGRESS**，强制验收门槛不变。

2026-12-16 的确定性设计切片提交 `bc341c5` 将完整证据的 PCB-IR Polygon cutout 接入布局与路由：先按 frame graph 变换到 Board frame，再用外环 AABB 保守阻挡器件和所有可用铜层；洞区不重建，未知洞/几何、越界和不支持的 track/via/copper/keepout 图元继续拒绝。合成验证还覆盖 PCB-IR JSON 解码及 `design.autoplan` IPC 返回独立网格通过候选，`design_writes=0`。相关定向测试 35 项通过，Windows/Ubuntu/Official SDK 三项 CI 作业在 run [49776412459](https://github.com/hajimi1214/PCB-Agent/actions/runs/49776412459) 全部成功；本地完整 Python 回归为 566 项通过、1 项准确 skip。以上均为软件候选与 fail-closed 范围证据，不是实时 EDA 捕获、原生 DRC、铜连通、制造或写入证据，G1 门槛和 **IN PROGRESS** 状态不变。

2026-12-17 继续扩展该离线物理区域切片：圆形 `HOLE`/`CUTOUT` 的圆心、半径经局部 frame 仿射变换和单位换算后用外接方框保守阻挡；精确有理数网格边界和 `bounds_mm` min/max 贯穿布局、路由以避免默认 Decimal 加法收缩极窄区域。重复 primitive ID 明确拒绝。几何切片前序完整 Python 套件为 571 项通过、1 项准确 skip；后续修复旧格式障碍宽高加法精度、`bounds_mm` 到非毫米 placement 单位转换（mm/mil/inch/um 均有精确断言），毫米网格路由入口拒绝非毫米 Board frame，并限制转精确有理数前的 Decimal 复杂度；近整数板宽/离网 Pad 不再因 Decimal 舍入误判，当前 4 个相关模块定向回归 56/56。此兼容性增补尚未由新的全量 Python 套件或 GitHub Actions 验证；上述软件合成回归仍不代表真实 EDA 工程导入/写入、DRC、电气连通或制造验收。

G0 工程声明比较、旧 Device getter 失败、owner 与通用 Pin→Pad unknown、`.elibu` opaque、Source/disk 不等价、DRC/铜连通/制造/功能未知等历史限制继续保留，见[G0 报告](g0-acceptance-report.md)和[G0 能力矩阵](api-capability-matrix.md)。项目许可证尚未选择；选项见[许可证方案比较](license-options.md)。

## 赛事补充对齐（不改变以上 12 项门槛）

2026-12-19 自动修复接线增补：PCB-IR 输入的 `placement.nets` 初始为空，故先前的目标 Net 权重建议会回退全局权重，自动设计准备阶段也会重建网络列表。当前修复器从已捕获 `Pad.net_id` 与 Net `pad_ids` 派生 placement-net 成员，只提升受影响 Net 的软权重；重跑只接受名称与完整成员清单匹配的权重映射，电气连接仍由原始 Pads/Nets 硬事实生成。成员冲突 fail-closed；权重达到 64 上限时不降权，回退全局权重策略。自动设计/修复相关窄回归 39 项全部通过，不代表真实工程问题定位、原生 DRC、电气连通或制造验收。

2026-12-19 自动修复增量：提交 `68a5c89` 将路由失败反馈针对性映射到 placement-net 的软 HPWL 权重；只提升被诊断为受影响的 Net，保留其他 Net 权重、Pad/Net 成员、路由规则和全部硬约束。只有 placement-net 映射缺失时才回退既有全局网络权重调整。定向修复测试 4/4、PCB-IR 布局拓扑/障碍用例 2/2 通过；没有运行宽测试。该结果是确定性软件候选修复，不等同真实工程问题定位、原生 DRC、电气连通或制造验证。

2026-12-08 官方补充资料与提交要求已纳入[赛事补充研究](research/competition-update-2026-12-08.md)及[路线图](roadmap.md)：工具生态赛道需在无模型时仍可用；官方提交要求包括公开 GitHub、中文 README、目标验收表、连续开发记录、至少 3 个可运行案例、演示视频及正式话题 `#嘉立创EDA AI生态热身赛`。README 现有三个可运行比较案例属于软件/合成测试，不能替代上述真实 EDA 门槛。

四层教程关联仓库固定提交 `84560a02a06ae3804fc7fb548f816f890463e947` 的 tree 未发现 LICENSE。共享代理后续误用带 `-l` 的部分克隆查询，可能使若干 Git blob 在本地对象库按需缓存；没有打开、解码、交给 EDA、使用或提交 CAD，且无法证明这些对象在该查询前是否已存在。该对象库按可能含未授权 CAD 的隔离证据处理，当前不再读取、导入、复用或分发。六层 pix-esp32-p4 页面显示 MIT 并同时展示平台非商业研究声明；尚未获取 CAD，未验证叠层/BOM/器件/网络/制造数据。两者只登记为**待授权/待实测的已知候选基线**，不计门槛 10，也不进入盲测。

额外未决的赛事事项：项目从 PCB 迁移而来，官方“赛事期间新立项”条款对迁移后形成的新插件产品是否适用仍需赛事方确认；项目自己的开源许可证仍需负责人选择，赛事要求公开源码但代理不代替权利人选许可。这些事项没有改变 G1 核心门槛状态或 G0 判定。

2026-12-12 交付增量：在 `c241014` 之前的 `454d3cc`、`ae3559a`、`28783ea`、`885543f`、`1558319`、`a3a6c80`、`8254a74` 切片基础上，已生成 Windows 便携预览包 `local/releases/pcb-agent-portable-0.1.0-windows.zip`（14,246,354 bytes，SHA-256 `d6a25b6261fdd973a1bc4d32c8d5f99f1178eb017cd74f8f97f8507b3a0c76f3`）。包内含自带 Python/Tk 运行时、`PCB-Agent.exe`、`Start-PCB-Agent.cmd`、当前 `.eext`、公开合成样例和第三方许可证；便携 EXE 的打包自检返回 `status=ok`、`geometry_relation=touching`、`eda_access=false`、`design_writes=0`。本版“离线工程分析”页增加“运行几何示例”和“运行 PCB-IR 示例”按钮，自动载入随包样例并复用确定性校验、诊断显示和新文件导出流程；相关定向测试 1/1 通过。它也可读取用户选择的 PCB-IR/几何 JSON，不访问 EDA，也不修改输入。启动器提供嘉立创 EDA CLI 只读诊断，可显示本机 `4.1.126.e878aa07` 的连接、版本匹配、ONLINE 模式与六项固定文档能力，并可导出脱敏摘要；`pcb-agent capabilities` 只读查询安装端六项固定 API 文档能力；`pcb-agent observe` 调用固定只读观察动作。便携启动器的“只读读取唯一活动工程”会在唯一用户 CLI 会话时调用固定 `inspect_project` 并只显示器件树摘要数量；本机唯一用户窗口当前无选中工程，真实调用如实返回 `unavailable`，未切换或修改工程。CLI 检查在后台运行，保持界面响应。上述均为可运行软件交付和本机客户端/CLI证据，不能替代门槛 2–5、7–8、10–12 的真实 Pro 安装、插件宿主通信、隔离工程写入和独立读回验收；G1 仍为 **IN PROGRESS**。
同日补充：使用当前用户会话实际执行固定 `inspect_environment`，返回 Pro `4.1.126`、在线模式、客户端环境和 98 个方法存在性记录；`inspect_project` 返回真实 `status=unavailable`（当前会话未选择工程）。新增 `pcb-agent observe` 只输出脱敏摘要并写入 ignored 回执，两个动作均为只读、`design_writes=0`；方法存在性和无工程状态不等同于插件安装或真实工程读取验收。

最终 G1 报告须把每项证据绑定到版本、来源、目标工程身份、输入哈希、真实动作、业务返回、文件变化与独立读回，并标记 PASS、CONDITIONAL PASS 或 FAIL。若 1–8、10–12 任一强制门槛缺失，整体不能判 G1 PASS；G1 与 G2 可并行研发，但必须分别记录证据，不得以算法进度替代原生宿主验收。

2026-12-19 插件交付包推进至 `0.1.12`，避免覆盖/混淆已有 `0.1.11` 包。固定官方 SDK 重复构建可复现（46 成员，250,882 bytes，SHA-256 `82dba30a60e67101458b11aec843d85d05e5dc864d175da31ce8cf54fe8b1570`），离线包结构和摘要校验通过。暂未安装或在嘉立创 EDA Pro 运行；这只是可分发候选包，不是宿主验收。

2026-12-19 软件修复闭环：经代码审查发现，Pad-kind 为 CONFLICT 时被误当成缺失，可能由镀层/孔事实推导成 THT；当前只允许字段缺失或明确 UNKNOWN 且无值时推导，CONFLICT/CANDIDATE/UNSUPPORTED 均拒绝。THT unknown-hole 组合回归新增冲突状态断言并通过；这是 PCB-IR 软件行为证据，不是实时工程捕获或 EDA 验收。

同日多目标指标修正：placement optimizer 现在分开报告加权搜索目标与带单位的无权物理指标，candidate Pareto/展示读取无权 HPWL、无权功能组跨度、器件移动和布局范围；单网修复权重与功能组权重不再伪装成毫米度量。placement/候选定向测试 14/14 通过；结果仍只是软件候选度量，不等同实际走线长度、DRC 或制造验证。

自动修复闭环进一步接入 design.autoplan：基线诊断最多生成两组软目标重试，重新布局、布线并独立复核；只有复核 pass 的可行修复可替代基线，多条通过方案按八个软件指标择优。失败则保留基线；面板摘要标明实际选中修复。修复循环、PCB-IR IPC 和面板定向回归共 4 项通过，实际 EDA 写入为 0；宿主、原生 DRC、工程保存重开与制造仍 **NOT VERIFIED**。
自动纠错将 Pad 接点验证失败进一步映射到具体受影响 Net：现纳入 `pad_contact_verification`，能区分 THT 环形接点错误、钻孔净空和 Pad/route 身份映射；Net 身份未知则 fail-closed 扩大到全部已知网络。7 项修复回归通过，属于软件诊断证据，不代表原生 Pad 导通或 DRC。

2026-12-19 原生飞线对只读路由增量：限定模式将完整物理 Pad inventory 与可精确对账的 per-component Pad 数量作为门槛；使用当前 PCB 捕获中每个端点 Pad 的 observed NetReference 绑定飞线名称，不要求无法由现有 API 完整证明的 whole-net 成员列表。面板在完整原生飞线前后各复读一次，并以两次完整 PCB 内容摘要一致、飞线行一致才提交；IPC/内核校验目标 PCB capture SHA、Net/Board/PCB evidence 来源同一捕获及飞线对集合摘要。保留现有铜障碍，输出始终为 `partial_candidate`，不证明整网完成、既有铜导通、DRC 或制造，也不写 EDA。定向验证为 13 项路由/IPC Python 用例、3 项飞线端点 Node 用例、1 项面板结果合同和扩展 TypeScript `typecheck`；固定官方 SDK 本地构建可复现（46 成员，253,672 bytes，SHA-256 `f0f03a3d4d4593575a0da9e2d723ba3d3a61de63498c0e55220e8c6048a36589`）。提交 `383576c` 的 GitHub Actions run `50517823126` 全部成功并上传 `pcb-agent-official-eext-383576c533f48276b6be0de62c196eeb2ed7272b` artifact；真实 EDA 宿主安装/运行仍未验证。

同日有界路由重试增量：原生飞线限定现在可与 1–3 个网格试验组合；每个 pitch 都重建问题和路由状态，仅当完整捕获的每条指定飞线均 routed、输出端点 provenance 与原请求逐项一致且独立网格检查 pass 时，才按过孔数、估计长度和试验序号择优。中选结果仍为 `partial_candidate`，全板网络数显示未统计；真实宿主和原生 DRC 仍未验证。定向验证包括 7 项重试算法、8 项重试/IPC/launcher Python 合并回归、4 项飞线端点/小数坐标 Node 用例、2 项面板状态合同和扩展 `typecheck`；固定官方 SDK v0.1.14 最终源码包可复现（46 成员，253,958 bytes，SHA-256 `c0bb88c5781514910ff20ef55b52036944fee564c6007b255a238e466ae44f8d`）。

2026-12-19 THT 飞线端点支持：限定飞线路由可使用镀通孔端点，但必须把原生 Pad 类型、同源圆孔 payload、typed 孔径、零偏心及完整活动铜层跨度逐项相符验证；不完整层跨度拒绝整批。新增 1 项正向内核路由/独立网格检查和负向跨度回归通过。当前 13 项限定路由回归、9 项 retry/IPC/launcher Python 回归、4 项飞线 helper、2 项面板状态及扩展 `typecheck` 通过。固定官方 SDK v0.1.15 新包可复现（46 成员，254,009 bytes，SHA-256 `2b8fc1316007c0e473ffa1d4661f3eae54bf95c47a8988d5b954df57898d9c5c`）。以上只证明离线 PCB-IR 软件候选行为，不证明 native ratline 更新或铜导通；真实宿主安装、写回、DRC、保存重开仍 **NOT VERIFIED**。

同日交付闭环：路由候选区新增“导出飞线候选审核报告”，报告保留候选结果、任务摘要、独立网格状态和明确的未完成原生验收边界；不生成写回动作、不执行 EDA。
固定官方 SDK v0.1.15 重建包可复现（46 成员，254,560 bytes，SHA-256 `09aca1a3adf924871f6ad7c4112d0dcbf217c0616f34e2460e35aad28b4c05ad`）；仍待对应 CI artifact 及真实宿主验证。
审核报告来源现绑定结果对应的任务回执，避免活动任务切换后错误标注来源；面板定向报告导出回归和 typecheck 通过。源码包更新为 v0.1.16，固定官方 SDK 重复构建可复现（46 成员，254,563 bytes，SHA-256 `8aa2ff403472d79c87fbb7f81d9ac67ae1a98fb9249064624f661b27e1d1d2dc`）；CI 与真实宿主仍未验证。

2026-12-19 约束范围防降级：Net-专属或其他当前不支持 applicability 的硬约束、以及已知规则类别中的未知参数，现在都会使相关 Board 级路由字段变为 UNKNOWN，而非允许可观测全局值遮蔽未建模的更严格约束；PCB-IR 候选层也有集成回归确认拒绝生成。约束抽取 5 项及 routing_from_ir 定向回归通过；仍未实现按 Net class 分别路由或最小线宽作为独立合法化下界。

2026-12-19 差分对事实边界：PCB-IR 为 Pin 增加向后兼容的可选差分对类 Fact；Python 适配器处理原理图/PCB 声明网表，插件原理图采集路径复用现有 `getNetlistFile` 与 Pin 唯一匹配尝试保留字段，并在 Pin 列表显示非空观测值；缺失保持 UNKNOWN。新增插件捕获/IR 合同 2/2、Python 捕获 1/1、IR 往返 1/1 通过，路由/自动设计拒绝用例沿用此前通过记录未重跑。官方类型和真实宿主均未确认 JSON 字段；当前 PCB `Component.pins` 为空，因此 live PCB 路由尚不保证识别差分对。Board Pin Fact 已知时的软件路由/自动设计会拒绝普通独立候选；耦合布线未实现。`v0.1.17` 本地候选（46 成员、254,715 bytes、SHA-256 `db4cdfa63531cdea06af34a578103704b54dfb4b84c6283abb72b3de928b7b18`）仅是前一片软件包证据；本片 `v0.1.18` 尚待固定 SDK 构建与 CI。真实宿主、工程写回、原生 DRC、保存重开仍 NOT VERIFIED。

2026-12-19 `v0.1.18` 官方 SDK 候选已在忽略目录双次可复现构建并经清单校验：46 成员、254,982 bytes、SHA-256 `f9c256483826a85f12e58419e79128a76b9251ebfdd50bf6ae6cac5c03220759`。本地候选包与软件窄验证不代表 CI artifact 已上传、真实 Pro 安装/面板调用、PCB 差分对识别、工程写回、原生 DRC 或保存重开通过。

2026-12-20 差分对库存门禁：PCB 捕获通过 Beta pcb_Drc.getAllDifferentialPairs 读取并校验清单；只有 observed count 与 retained rows 一致的空清单才为 complete-empty。PCB-IR 新增可选向后兼容 DifferentialPair/Board inventory，按当前唯一 observed Net 名映射正负端并绑定字段证据；旧 IR、UNKNOWN/PARTIAL、计数不一致或重复/未知 Net 均在 route/autodesign 前返回稳定 incomplete 错误，完整非空清单返回 unsupported。定向 Python 158 项、扩展 JS 合同 37 项（含新增 PCB pair mapping）、capture/contract/panel 受影响回归通过；官方包尚待本片重建，真实 Pro、耦合布线、写回、DRC、保存重开仍 NOT VERIFIED。

`v0.1.19` 官方 SDK 1.6.31 候选已双次可复现构建并经成员清单校验：46 成员、256,321 bytes、SHA-256 `a7b3e1c5b7ca76d60ddc75be3475c2337cf5504449923c2d029b42df4c3e09d5`。包校验和离线合同不证明真实 Pro 安装、Beta API 回传或 PCB 工程闭环。

`v0.1.20` 官方 SDK 候选纳入差分对库存统计卡，双次构建可复现并通过成员清单校验：46 成员、256,372 bytes、SHA-256 `d3c0b81ba09947ba1e262671011888de285ba6037b1ef670fa0850066a5906ad`。

2026-12-20 只读宿主观察：固定 `pcb_eda_inspect` 在显式用户 EDA session 返回 Pro `4.1.126.e878aa07`、ONLINE、传输与业务观察成功；`pcb_Drc`、网表、Pad/Track/Via、保存和 DRC 方法均显示存在，但 `current_document=null`，`inspect_project` 明确返回 `No current project is selected in EDA`。这是环境/API 可见性证据，不是插件加载、真实工程读取、写回、保存重开或原生 DRC 通过证据。

2026-12-20 差分对候选与面板绑定增量：在 complete differential-pair inventory、两端 Net 各两个物理 Pad、端点恒定平移且明确输入每对中心距/容差时，PCB-IR 路由器通过一次共用路径搜索生成同层、零过孔的成对候选；独立连续网格验证检查全程中心距，并保守使用两腿较大线宽/净空搜索障碍。面板规则在任意重新捕获后失效，只有用户重新编辑确认后才可提交；提交前再次核对差分对清单摘要，且将清单对账置于 IR 构造前；额外 JSON 字段、UNKNOWN 清单、缺规则和不支持拓扑均 fail-closed。差分阻抗/原生 DRC、真实 Beta API 字段、自动设计集成、多层差分对与偏斜优化未实现或未验证。定向证据：`extension/iframe/panel.test.js` 24/24；三个既有差分路由/间距测试 3/3（复用无需重跑的其他布线套件）。固定 EasyEDA SDK 1.6.31 官方构建器产出 v0.1.21 候选 46 成员、258,918 bytes、SHA-256 `7be358e13f2d5ff9211e823ab0aa2992804de846a7aa5530a98be32f1c183cce`，独立成员清单校验通过；包为忽略目录本地证据，尚未 CI 发布。真实 Pro 安装/面板启动/工程捕获/写回/保存重开/原生 DRC 仍 **NOT VERIFIED**。

2026-12-20 PCB-IR 自动设计差分对接线：`build_autodesign_problem` 将完整 Board Pair inventory 与每对中心距/容差传入候选内核；自动布局后的正负两端 Net 共用平移路径搜索，再与非配对 Net 分流/联合独立网格复核。面板使用同一当前捕获绑定规则框，在自动设计提交前重读差分对行并对摘要；若旧捕获、清单 UNKNOWN、规则字段不精确、Net 映射歧义、非两端拓扑或中心距小于保守线宽/净空下界则不提交/不选中。候选端点失配转成当前布局候选不可行而不终止后续布局枚举；间距诊断按 `pair_id` 归因到正负两条 Net，交给已有布局修复候选回路。`run_autodesign_repair_loop` 正向候选回归确认 Pair 通过时基线可保留且不生成无谓修复。自动设计结果面板单独报告 Pair 网格复核数量/状态。仍限单铜层、零过孔和两端拓扑，不证明偏斜、阻抗、现有铜连接、电气或原生差分 DRC。定向验证：面板 `24/24`；自动设计 Pair 路由/输入/候选失败门禁 `3/3`；PCB-IR→自动设计 Pair 正向、两项 fail-closed 与修复闭环 `5/5`；差分间距反馈定位修复模块 `8/8`；CI 旧合成多端 Board fixture 增加 complete-empty Pair inventory 与重算 payload SHA 后相关回归 `1/1`。EasyEDA SDK 1.6.31 官方 v0.1.22 候选双构建可复现、46 成员、260,128 bytes、SHA-256 `3bfdc395c45331d54b02e971200a1e5c97853a27d64693538499ca3be997cd1a`，候选成员清单校验通过；该候选源码提交 `5695d21` 的 Actions run `50615991597` 总体成功，artifact 详情尚未独立回读。真实 Pro API/安装/工程捕获/写回/保存重开/原生 DRC 仍 **NOT VERIFIED**。
2026-12-20 差分 Pair 订单优化：多 Pair Board 以 stable_pair_id、constraint_first；Pair 数不超过 8 时再尝试 longest_first，去重后每个顺序独立重置 Pair 障碍状态；只从 eligible 且联合独立复核 pass 的结果中按过孔、线长与顺序择优，全失败保留稳定顺序的完整诊断。双 Pair 回归验证第一顺序 Pair 失败时仍继续同次布局的其他 Pair 与普通 Net，并选中随后完整通过的约束优先顺序。该改动仅提高确定性软件候选搜索，不改零过孔、单铜层差分支持范围。
2026-12-20 Pair 顺序 attempt 隔离：每次 stable/constraint/longest 试验独立重置 Pair 障碍；单个 Pair endpoint 或 obstacle-limit 失败记为当前 trial 非 eligible，仍继续同次 trial 的其余 Pair 与普通 Net，随后仍运行其它顺序试验。多 Pair 回归确认首序失败而第二序完整通过时选择第二序，障碍上限回归确认两种顺序都保留各自 Pair failure 元数据而不抛出整个设计任务。当前未超过 3 种固定顺序且 Pair 数 >8 不启用 longest-first；这一切仍是软件候选证据，不等同原生 DRC。
2026-12-20 自动设计面板现用摘要显示 Pair 间距独立网格状态及所选路由顺序/试验数。面板 `24/24` 定向回归通过；v0.1.23 SDK 候选双构建可复现、46 成员、260,280 bytes、SHA-256 `0bdbd3ad5e4484f7e77d9701f3498f55966d696536a43fe580d6c4d210f8d448`，manifest 校验通过；仍待对应 GitHub Actions artifact，且不证明真实 EDA 宿主运行。
2026-12-20 无选中布局摘要补充：当自动设计未选中可行布局但各候选含 Pair 顺序 trial 时，面板仍汇总试验数与联合复核通过数，避免把缺失 selected result 误报为无尝试。`extension/iframe/panel.test.js` 24/24；v0.1.24 官方 SDK 1.6.31 候选双构建可复现、46 成员、260,396 bytes、SHA-256 `3100e335d3f4f900df0bbd4360fa0336c2aa7692c5d63b5eb2f6fee89ac5a9ec`，独立 manifest 校验通过。包仅为 ignored 本地候选；无 CI artifact 或真实宿主安装/运行/工程验收证据。
2026-12-20 Pair 规则来源提示：面板明确中心距/容差须由用户按已确认设计规则显式提供，不从 Pair/Net 名称推导；旧捕获规则与清单仍 fail-closed。`extension/iframe/panel.test.js` 24/24；v0.1.25 SDK 1.6.31 候选双构建可复现、46 成员、260,452 bytes、SHA-256 `136f235d381b3aeaece962b373a28507c18346fc6653d6453a8520f12f8c6723`，manifest 校验通过。包保存在 ignored 本地目录，仍待对应 CI artifact；不证明真实 EDA 或规则来源审查通过。
后续 `0c0125a` 的 Actions run `50633785002` 页面确认 completed successfully，并显示官方 SDK artifact `pcb-agent-official-eext-0c0125ac8c535f413d960b5a77a2f0c7b195d0af`；这是包构建与软件 CI 证据，不是 EDA 宿主/真实工程验收。
Pair 规则来源提示提交 `a318018` 的 Actions run `50639880357` 也已从公开 Actions 页面确认完成成功，并提供官方 SDK artifact `pcb-agent-official-eext-a318018730eb9e777985a4b11022f88f5f8b1c12`。此 CI/artifact 只证明软件检查和打包成功；EDA 安装、真实 Pair API 回传、工程写入/重开与原生 DRC 仍 **NOT VERIFIED**。
本切片定向验证 15 项 Python 回归通过：包含 Pair 顺序/失败隔离/障碍上限、PCB-IR→自动设计与 Pair 修复闭环，以及完整 `tests.test_design_repair` 8 项。工作树/新提交/历史公开审计零命中并按白名单提交；只包含源码、测试与跟踪文档。
后续 Pair 搜索上限回归进一步确认：9 对输入只生成 stable 与 constraint 两种顺序，不启用 longest-first，策略输出保持确定。Pair attempt 的择优键现包含过孔数、估算走线长度、转弯数、协商拥塞代价与 routed-net 覆盖，Pair 层次排序之后仍由布局级 Pareto 策略对候选布局作选择。自动修复对 Pair 间距违规分类为正负 Net 的 net-clearance 问题；Pair 障碍超限分类为该对两网的障碍问题，不扩散到无关 Net。
2026-12-20 布局/布线物理障碍增量：布局从 PCB-IR 使用已观测 Board-frame `HOLE`/`CUTOUT` 和铜层 `TRACK`/`ARC`/`VIA`/`COPPER_REGION`，孔与切除区按外包 AABB，现有直线按含宽度包络、弧按全圆包络、过孔按半径包络、覆铜区按外环 AABB 保守禁布；已观测非铜层可忽略，未知铜层、尺寸、geometry 或 frame 变换 fail-closed。路由候选摘要同步准确说明其保守障碍支持和未知事实边界。定向 `tests.test_placement_from_ir` 9/9、`test_observed_straight_track_is_net_scoped_routing_obstacle` 1/1 通过；placement 保守 AABB 可能多禁区域，未将原生 spacing/DRC、铜连通或制造验证替代，真实宿主/工程输入/写回/保存重开仍 `NOT VERIFIED`。`80efd0a` 的 Actions run `50652594549` 三项 job 成功，官方 SDK `.eext` artifact SHA-256 `b4e6098f95d754d737276f8e9ca7c6962ade67821548b14fa1443ab99831dd9f`；它是软件/包证据，不升级真实 EDA 验收。
2026-12-21 本地宿主连通快照：启动 Pro 4.1.126 后，官方 CLI `doctor` 返回连接成功、Bridge 版本匹配且结果通道就绪；固定 loopback `/health` Bridge 仍不可达，扩展宿主 runtime API 仍未验证。此快照只检查连通性，未选择/读取任何工程、未安装扩展、未执行设计写入或 DRC；不构成宿主或真实工程验收。
2026-12-21 非矩形板框布局合法性增量：PCB-IR 完整 Polygon outer ring 与 complete holes 经严格帧/单位核对后传入确定性布局；精确 Fraction 检查整个器件包络与边距，不只检查角点，并拒绝外环自交、孔环交叠/越界、凹边穿越及孔边接触。矩形板框保留原边距语义。候选 source_evidence 含参与障碍处理的板框/孔洞/HOLE/CUTOUT、铜层与已确认非铜层事实；未知几何或层映射继续 fail-closed。定向 `tests.test_placement` 15/15、`tests.test_placement_from_ir` 12/12 通过。现有自动设计联动 `test_nonrectangular_board_outline_constrains_autodesign_placement_and_routing` 与 `test_board_outline_hole_flows_into_autodesign_and_candidate_preview` 各 1/1 通过，确认软件候选接线仍保守传递非矩形边界与孔环。非矩形板框与障碍算法仅为软件证据，不等于真实工程输入、原生 DRC、制造或宿主写回验收。固定 SDK 1.6.31 官方构建器双构建可复现，v0.1.28 本地 `.eext` 候选 46 成员、260481 bytes、SHA-256 `23b659bc76756fafd8256fe9c1c7de9eb11356b493d62a62dd05fa2ec6af3c45`，独立清单校验通过；提交 `00ae7dd` 对应 Actions run `50658544811` 三项 job 已成功，官方 SDK artifact SHA-256 `13f0d08b781a3be81218b6d268e7686436eceade05137907e06f6e26db69440f`；仅是软件/包证据。
2026-12-21 Pro 扩展管理器现场检查：在开始页且无工程打开时查看“已安装”，列表为空；本地 v0.1.28 导入流程提示需要先登录，未完成安装且未使用凭据。未打开工程、未执行写入；真实插件安装与运行仍 NOT VERIFIED。
2026-12-21 Polygon Keepout 布局增量：`placement_from_ir` 现将具有 complete geometry/holes 事实的 Polygon Keepout 以外包 AABB 纳入器件布局硬禁区；未知 frame、单位或几何继续 fail-closed，候选来源证据保留相关图元事实。`tests.test_placement_from_ir` 13/13 通过。AABB 可能多禁可放置区域，不等同实际 DRC 或制造规则。固定 SDK 1.6.31 官方构建器双构建可复现，v0.1.29 本地 `.eext` 候选 46 成员、260481 bytes、SHA-256 `7f039b3c4111c81f03f926d3817584efa933d6e2e5b77ef88b9fc6b9f41c2a7a`，独立清单校验通过；对应公开 CI artifact 尚待本提交 Actions。
2026-12-21 宿主诊断增量：IFrame 只读联调回执新增官方 `sys_Environment.isOnlineMode/isHalfOfflineMode/isOfflineMode` 判定；仅恰好一个布尔真值时报告 observed，否则显式 unknown。此信息用于识别离线副本 API 前置条件，不提供工程身份认证或授权。在线与半离线定向面板合同回归通过 1/1；v0.1.30 本地官方包 46 成员、260707 bytes、SHA-256 `92ab46c88d007c9aecb18a0ec2704665323adb2bb582a980bee624eb20b14160`，双构建可复现，CI 待推送后确认。
2026-12-21 宿主模式诊断补充：在线/半离线/离线模式在面板状态行可见；在线时同时说明本地离线副本导入路径不可用且不自动切换全局模式，仍保留无工程时先选中工程的下一步提示。在线与半离线的定向面板主合同回归 1/1 通过。v0.1.31 本地官方 `.eext` 46 成员、260903 bytes、SHA-256 `fd63b91970b7ab40e2bee07ba76a89c767be08b6afb77ea5e6b76ba4c096c413`，双构建可复现，CI 待推送后确认。
2026-12-21 PCB-IR 障碍坐标框架与来源链：placement 将观测到的 child-frame `HOLE`/`CUTOUT`/`KEEPOUT` 与铜层障碍保守变换到 Board frame 后取 AABB；候选 `source_evidence` 现在同时保留 Board frame/手性和变换链中每级 child frame、手性及 `to_parent` 的来源引用。定向 `tests.test_placement_from_ir` 14/14 通过；AABB 仍可能保守多禁区域，软件候选不证明真实 EDA 几何、DRC、制造或写回。
2026-12-21 自动设计差分规则解码接线：面板现有的 `rules.differential_pair_rules` 通过 PCB-IR 自动设计请求解析器传入已实现的联合差分路由内核，不再被严格白名单提前拒绝。新增 decode→PCB-IR build→autodesign problem 定向回归 1/1 通过；这验证软件输入接线，不证明真实宿主字段、差分阻抗、原生 DRC 或工程写入。
2026-12-21 已布板增量飞线路由：`design.autoplan` 新增显式 `incremental_locked_route` 分支，复用 PCB-IR 有界网格重试与独立路由 verifier；IPC 只接受精确模式字段，并把 pair capture SHA 与 target 当前 PCB capture SHA 对账。每个器件必须有同源、路径精确指向该组件 `primitiveLock` 的 `locked=true` 事实，否则拒绝；完整原生图元库存中的铜只作为避障，输出为 append-only ratline candidate，不运行布局、不执行 EDA 写入。面板新增“仅补布当前原生飞线（锁定器件）”入口，提交前复用双读飞线/当前捕获核对、读取下方显式路由规则输入，并限制当前差分对清单为空。增量路由核心 5 项定向回归、`extension/iframe/panel.test.js` 25/25 通过；官方项目扩展构建成功。项目构建器生成 `v0.1.32` `.eext`（44 成员、262,015 bytes、SHA-256 `752cda67c69a51bee21ff788d92718e9a5c728e388157e75a19dbd7f4a8fdca6`）。Actions run `50676498858` 已确认 Windows、Ubuntu、官方 SDK 三项 job 全部成功；官方 SDK artifact `pcb-agent-official-eext-481d94dddc99743898bfedef45fa1ad8f8415bfd`，GitHub 页面 SHA-256 `75199a3e9bd60291a3415900422af9a429112d1c79e3ac03a49e0620d87839d0`。这些 CI 与包证据不等同真实 EDA 安装、工程输入/写回、旧铜导通、原生 DRC、保存重开或制造通过，相关仍 **NOT VERIFIED**；没有用合成数据冒充真实 Pro 路由。
2026-12-21 增量路由网格选择：专用按钮复用 1–3 项的现有重试网格输入，内核运行每个网格的新状态路由/独立复核并择优，面板显示试验数与选择结果。`extension/iframe/panel.test.js` 25/25 通过；v0.1.33 项目构建器生成 44 成员、262,185 bytes、SHA-256 `2723ec8364e3c8bded1d5fda59da87d3e72b3db7c4908920a7d4ded864cddb85`；此为本地项目包，官方 SDK 构建与 CI 待推送后核对。真实 EDA、整网连通、DRC 与制造验收边界不变。
2026-12-21 增量飞线审核计划：锁定器件限定路由候选现可进入当前目标绑定的追加式审核计划；计划复核完整原生飞线对集合及其 SHA-256、目标 PCB 捕获摘要、每对端点/网络映射、所有飞线独立网格复核结果和 1–3 网格重试胜选，并仅生成 Track/Via 操作。扩展清单 `0.1.34` 对应 Actions run `50682674357` 的 Windows、Ubuntu 和官方 SDK 包作业全部成功；官方 `.eext` artifact SHA-256 为 `52b52e56b89fe892db6a0e4d516ffcbfed2a5cfd6ae3f3f82073b2aec7e0fbf2`。计划不是整板写回计划；真实执行按钮仍保持禁用，真实写回、保存/重开、原生 DRC、CAM/DFM 和制造仍 **NOT VERIFIED**。
2026-12-21 追加路径一致性门禁：审核计划现逐段核对候选 Track/Via 的网格坐标、层和顺序与已复核原生飞线路径完全对应，拒绝候选操作数组与路径之间的漂移；通过时仍只产出审核计划，不执行 EDA。定向写回计划回归 11/11 通过，含多层 Track/Via 和篡改坐标拒绝。扩展清单版本为 `0.1.35`，新官方包与 CI 待本片推送后核对；真实 EDA 写回、保存重开、原生 DRC、CAM/DFM 和生产验收仍 **NOT VERIFIED**。
2026-12-21 v0.1.58 隔离副本恢复登记：导入成功后仅将项目 UUID、Board 数量、源归档 SHA-256 和时间写入扩展用户存储；面板重载时要求重新核验离线模式、当前项目 UUID 和完整 Board 树，失败继续禁用写回，不保存路径、不自动重试导入。isolated-copy 定向回归 21/21、panel 回归 25/25、`panel.js` 语法和 diff 检查通过。该登记恢复不等于真实宿主 Storage 持久性或独立 EDA 会话重开证据。
2026-12-21 v0.1.58 隔离副本恢复登记：导入成功后仅将项目 UUID、Board 数量、源归档 SHA-256 和时间写入扩展用户存储；面板重载时要求重新核验离线模式、当前项目 UUID 和完整 Board 树，失败继续禁用写回，不保存路径、不自动重试导入。isolated-copy 定向回归 21/21、panel 回归 25/25、`panel.js` 语法和 diff 检查通过。该登记恢复不等于真实宿主 Storage 持久性或独立 EDA 会话重开证据。
官方 SDK 1.6.31 双构建已生成并校验 `local/ci/official-eext-0.1.58/pcb-agent_v0.1.58.eext`：49 个成员、278,334 bytes、SHA-256 `b409c75867c92cf86b5eb23f6572c92d251254950d44e149cdd3cd6c2c1fdd4f`；包结构/重复构建通过，不代表真实 Pro 安装或宿主运行。
官方 SDK 1.6.31 双构建已生成并校验 `local/ci/official-eext-0.1.58/pcb-agent_v0.1.58.eext`：49 个成员、278,334 bytes、SHA-256 `b409c75867c92cf86b5eb23f6572c92d251254950d44e149cdd3cd6c2c1fdd4f`；包结构/重复构建通过，不代表真实 Pro 安装或宿主运行。
2026-12-21 v0.1.59 独立重开契约：原生写回成功后生成 `pcb-agent-independent-reopen/1` 的 pending 回执；只有可信适配器证明写入会话与新会话不同、目标哈希稳定且重开捕获摘要有效时才允许 `pass`。同会话、目标漂移、缺少可信适配器和缺失摘要均保持 `not_verified`/`unknown`。窄验证 29/29（含面板 25/25）、`panel.js` 语法和 diff 检查通过；回执生成异常不会改变已完成原生事务的防重放结算。官方 SDK 1.6.31 双构建包为 50 个成员、279,667 bytes，SHA-256 `a8a93ff1012c5ea258d1346aedb410e730b58742dbb733395812b105db78dd72`；真实独立新会话尚未执行。
2026-12-23 v0.1.89 捕获预检复用：PCB 预检把单次器件清单结果直接传入后续捕获，避免同次操作重复读取该 API；空清单、错误或无效返回会停止后续 PCB 对象读取。node --check 对 capture.js、panel.js 通过，git diff --check 通过；官方扩展构建为 51 个成员、546,897 bytes，SHA-256 729dab70a027d3ee3f851ec3332beb3c3b556faffceee21b6d02c6576211aa8f。未重复运行功能测试。实际 Pro 4.1.126 的 v0.1.88 隔离空白工程读取曾导致宿主无响应且没有读回；关闭该隔离宿主后 CLI 为 disconnected、无会话。内核端口监听不代表认证 IPC 成功。v0.1.89 尚未在宿主安装验证；真实工程读取、写回、保存重开、DRC、CAM/DFM 和生产仍 **NOT VERIFIED**。
2026-12-23 v0.1.90 只读捕获进度：预检和 PCB 捕获通过可选回调显示文档/工程身份、Board 关联、差分规则、器件/Pad、Net 与层叠进度；回调异常不会中止捕获。`node --check` 对 `capture.js`、`panel.js` 通过，官方扩展构建为 51 个成员、547,961 bytes，SHA-256 `fc3cf4bb22ffcd27eea25f71b35df899053a1bd5e6e6e334464e75ad048178bd`。未重复运行功能测试。阶段状态属于软件 UI 行为，真实 EDA 中点击读取仍未验证；CLI 当前 disconnected、无活动会话，内核监听端口不代表认证 IPC 成功。真实工程读取、写回、保存重开、DRC、CAM/DFM 和生产仍 **NOT VERIFIED**。
2026-12-23 v0.1.91 读取超时单飞保护：每个 IFrame 同时仅保留一个未完成的预检/捕获 Promise。5 秒预检或 15 秒捕获超时后，按钮维持 busy/disabled，后续读取请求被忽略；原 API 请求未取消，迟到结果不渲染，Promise 结束后才解锁并提示重读。`node --check` 对 `panel.js` 通过，官方扩展构建为 51 个成员、548,684 bytes，SHA-256 `054d390d2a7a0dcd09234086b63ad057f81c062f1a4a1d0a75e32c7582d49069`。未运行功能测试。真实 EDA 宿主读取/超时表现未验证；原生工程读写、保存重开、DRC、CAM/DFM 和生产仍 **NOT VERIFIED**。
2026-12-24 v0.1.93 无密钥内核探测：IFrame 通过官方 WebSocket API 发送 `session.hello`，验证协议 challenge 后立即关闭连接；不访问配对口令输入、不发送 `session.prove` 或健康/任务请求，UI 状态维持未认证。认证状态已存在时探测拒绝复用旧的本地布尔状态，不声称刚完成可达检查。`live-ipc.test.js` 新增窄集成用例 1/1 通过，断言只发 hello、不传口令、连接不置为 authenticated。`node --check` 对 `ipc.js`、`panel.js` 通过；本地官方扩展包 51 个成员、549,382 bytes，SHA-256 `d90df42f40dde882fb039f1e6b771a1674e6af9627089d78005bdd631536b743`。测试使用本机 Python 服务与 Origin 改写代理，不代表嘉立创 EDA Origin/权限/宿主验收。v0.1.93 尚未安装至 EDA；真实工程读取、正式认证配对、写回/保存重开、DRC、CAM/DFM 与生产仍 **NOT VERIFIED**。
2026-12-26 路由重试与任务回执收敛：重试仅在顶层/选中试验的网格、索引、fresh problem/router、完整性及独立验证回执一致时显示选中结果；有界重试质量摘要仅在选中回执、网格验证和相同范围铜接触复核均通过后展示。自动设计/PCB-IR 错误恢复映射覆盖当前后端 201 个静态路由错误码，并提供动态图元与错误族提示。重试择优在过孔数、精确 Decimal 长度之后加入转弯数，最后以原试验序号确定性打破平局；缺失转弯计数不晋升候选。路由重试 3 个定向 Python 用例、4 个面板回执/写回门槛用例、Node 语法及 diff 检查通过；公开内容/历史审计 312 文件、零命中。只读 EDA CLI 探测为 unavailable 且 sessions 为空；没有连接/打开工程或执行写入。真实安装、工程读写、保存重开、原生 DRC、制造与生产仍 **NOT VERIFIED**。
2026-12-26 自动设计差分对质量估算：将已布通正负腿的网格估算长度偏斜、每腿过孔数与转弯数写入自动设计回执，并在面板显示可用/未知/未布通计数；任何缺失、非法或两腿计数不一致都保留为 unknown，候选失败保留 not_routed。两个 Python 定向用例、一个面板定向用例、Node 语法和 diff 检查通过。该估算不是阻抗分析或原生差分 DRC；没有 EDA 访问或设计写入。源码分支改动尚未进入 `v0.1.96` 本机候选包；真实宿主、保存重开、原生 DRC、制造和生产仍 **NOT VERIFIED**。
2026-12-26 自动设计审核包差分摘要：脱敏审核摘要按序号呈现差分对网格复核状态与软件估算状态/数值，不导出 Pair/Net 名称、工程身份或几何；非法估算回执降为 unknown。`autodesign-review.test.js` 2/2 通过，未运行其他测试或构建。审核包仍明确 native DRC、制造、写回、保存/重开未执行。
2026-12-29 原生异步布线接线：固定 SDK 1.6.31 / JLCEDA Pro 4.1.126 `PCB_Document.startAutoRouting` 作业模型接入面板。操作只使用完整当前飞线中去重的显式网络和所有已观测启用 SIGNAL/PLANE 铜层，保留已有走线、请求布通优先策略，提供状态轮询/取消；仅在可信本地隔离副本、离线模式、SCH↔PCB 门禁通过、目标不漂移及 EDA 原生确认下启动。作业完成且目标仍一致后调用 `pcb_Document.save()`，再重新读取文档、全量飞线与原生 DRC；不导出制造文件、不自动重试不确定结果。封装定向合同 9/9、面板无隔离绑定时保持禁用 1/1 通过。FreeRouting v2.6.0 的 DSN/SES 适配尚未实施，且 GPL-3.0 版本不打包进扩展。真实宿主写入、保存/独立重开和 DRC 结果仍 **NOT VERIFIED**。
2026-12-29 `v0.1.98` 固定 SDK 候选：官方 SDK 1.6.31 / `53b8e442452a064418e84ed0abf91f789e3160e2` 构建复现；56 个成员、630,312 bytes、SHA-256 `ae8cc755c2d195694b1657fa0e59e739b2fece036b41cdd360433a7370918b1e`。包留在 Git 忽略目录 `local/continuation/official-eext-v0.1.98-final2/`，未安装到 EDA，非公开 artifact。
2026-12-29 原生布线热重载恢复：复用原生写回 attempt journal 保存带前缀的 SDK jobId；只按稳定 project/Board/PCB identity 查找，只有唯一 pending 路由任务可以恢复，其他未决写入、unknown、重复或非法 job ID 一律 fail-closed。面板恢复后只提供继续轮询/取消，不会再次启动路由；如果持久标记写失败则要求保持原面板打开。`native-writeback-guard.test.js` 20/20、`native-routing.test.js` 9/9、无隔离绑定面板门禁 1/1 通过。真实 EDA Storage 跨面板重载及原生作业恢复仍未实测。
2026-12-29 `v0.1.99` 固定 SDK 候选：官方 SDK 1.6.31 / `53b8e442452a064418e84ed0abf91f789e3160e2` 构建复现；56 个成员、633,230 bytes、SHA-256 `9e7c5abe0aa563ff430d282151de3d81b860db0b748e3f2b975d1a3611649539`。包留在 Git 忽略目录 `local/continuation/official-eext-v0.1.99/`，未安装到 EDA，非公开 artifact。
2026-12-30 FreeRouting v2.6.0 适配为可选本地 SES 候选后端：官方 JLC SDK 0.4.29 类型声明 `getDsnFile` 和 SES import；本轮只接 DSN 导出 + 本机 CLI + SES 下载，不导入 EDA、不替代 PCB-Agent 路由/独立复核，不捆绑 GPL-3.0 引擎。官方 Windows CLI release checksum 匹配；公开 DSN fixture（62,940 bytes）在20 pass下生成 34,670-byte SES，适配 smoke 返回 candidate_ready。新增适配器/IPC registry 与 protocol Python 定向 17 项、JS 文件摘要/适配器 4 项及 loopback IPC 2 项通过。FreeRouting CLI v2.6.0 会后台访问 GitHub 检查版本；没有向路由服务上传设计。真实 Pro 导出/IPC 到该任务/真实工程、SES 导入、独立 PCB-Agent 复核、原生 DRC、保存重开与生产仍 **NOT VERIFIED**。
2026-12-30 `v0.1.100` 官方 SDK 1.6.31 `.eext` 候选：56 个成员、638,442 bytes、SHA-256 `5f13063f790678faa4b57ae423bb758261b915e0cc032c1bf5d442b25cfe5ab8`。离线包清单确认包含 FreeRouting adapter、内联面板脚本和扩展入口；未安装到真实 EDA，非公开 Actions artifact。
