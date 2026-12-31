# G2 真实 PCB 自主设计进度

2026-12-31：修复多目标路由 `shorter_planar_path` profile 只降低拥塞权重、未真正提高平面长度权重的问题。A* 现在以正整数 `planar_cost` 缩放平面步进与启发式代价；面板可选平衡/短路径优先，按同一 PCB 捕获、网格、规则和增量输入比较估算长度/过孔与网格复核，计划只绑定最新运行结果。合成墙障场景中短路径策略为 10 mm/2 vias，平衡为 16.485 mm/0 vias，二者均通过独立网格复核；不代表原生 DRC、真实 EDA 或制造通过。
2026-12-31：补齐 per-net clearance unknown → PCB-IR partial constraint coverage → route candidate rejection 的窄集成证据。投影保留每网已知与 unknown 状态，缺任一网间距不会补成默认值；Python 路由预检拒绝 partial constraints，不能进入可选候选。PCB-IR 投影与路由资格各 1/1 定向回归通过。此为离线候选门禁证据，真实 EDA 规则优先级、DRC、写回及保存重开仍 NOT VERIFIED。

2026-12-31：缺失/未知板边安全间距现在在 PCB-IR 保留为 board 级 unknown mechanical constraint，约束表覆盖计数同步包含该行；路由内核遇到它会拒绝候选，而不会把 unknown 当作无板边要求。PCB-IR/ Python 后端定向边界各 1/1 通过。仅为离线 fail-closed 接线，真实 EDA规则读取、原生 DRC、写回、保存重开和制造仍 NOT VERIFIED。

2026-12-31：PCB-IR 路由候选新增 via_geometry 回执；当路线需要过孔而任何候选缺少同板捕获的钻孔直径时，路由总状态降为 partial_candidate，列出未知钻孔计数，面板也明确显示缺项，不再因中心线复核通过而冒充完整候选。缺钻孔 Python 边界回归和面板回执各 1/1 通过。仅为离线候选完整性保护；真实 EDA DRC、写回、保存重开及制造仍 NOT VERIFIED。

2026-12-30：固定源格式拒绝现在映射为脱敏面板恢复状态 `pcb-agent/isolated-copy/recovery/1`，只包含来源类别、固定原因、未读取/未上传/未修改标志和转换下一步；不把本地源路径或文件名写入状态。无效拒绝回执保持 unknown，不给出“安全拒绝”结论。输入/隔离导入回归 28/28，面板初始化+恢复摘要 2/2。

2026-12-30：新增本地输入格式分类器。隔离导入在读取文件前只接受 `.epro2`；`.eprj2/.eprj3`、Eagle `.brd/.sch/.eagle.zip`、KiCad 文件和未知扩展返回可区分的转换/不支持原因，不读取、不上传、不改写源文件。源格式拒绝回执使用冻结 `pcb-agent/isolated-copy/error/1` schema，携带 `source_format`、固定 `source_reason` 与只读/未上传/未修改标志；面板只有验证回执结构后才给出转换步骤。分类、隔离导入及篡改回执负例窄回归 28/28。真实 EDA 导入、保存重开、DRC 和制造仍 NOT VERIFIED。

2026-12-30：FreeRouting SES 导入的保存前读回现在要求完整组件、物理 Pad、Net、层、板框/覆铜/区域和图元目录；仅允许活动铜层 Line/Arc 与 Via 图元变化，非路由对象漂移、目录缺失或序列化异常均锁定 attempt、防止重试。读回校验纯回归 8/8；尚未在真实宿主派发 SES，不能视为原生写回、保存重开、DRC 或制造通过。

2026-12-30 宿主只读复核：Pro 4.1.126 CLI `doctor` 为 connected/versionMatch=true，mode 为 ONLINE；脱敏 session 摘要只有一个 alive 用户 GUI 会话。开发热推端口 59394 仅 LISTEN、无 ESTABLISHED 客户端；CLI extension-function 索引为空，但它不证明 IFrame 菜单插件未安装。未查看工程路径/标题、未操作工程、未写入；真实插件面板与工程读取仍 NOT VERIFIED。

2026-12-30 补充：Track 规则捕获允许不同铜层配置不同默认线宽，按规则数据首层默认值构造当前统一线宽输入；默认值不同的层必须提供完整 minValue/maxValue 证明该输入有效，否则标记 unknown；缺层数据、无效数值/单位与不兼容范围返回不同内部原因，面板对层范围问题显示具体中文恢复提示。捕获回归 35/35，面板初始化与新增提示窄用例 2/2。完整 `panel.test.js` 另有一条原生网表状态文案断言不匹配，与本片改动路径无关，未扩大范围修复。此为离线 API 数据适配，不证明真实宿主规则读取、路由写回或 DRC 已通过。
2026-12-31：Safe Spacing 捕获拒绝重复/未知类别，要求 12 类导体关系完整，并将分层表与本次活动铜层 ID 对账；缺层表时保留 unknown。Board Outline 单独产出 edge_clearance_mm，不会把板边要求误用为全板全局间距。多个网络使用不同间距规则时，边缘净距按所有已捕获网络取最大值；任一网络规则未知则保留 unknown。规则捕获定向回归 1/1 通过；仅为离线 API 适配证据，真实 EDA 规则读取、DRC、保存重开与制造仍 NOT VERIFIED。
2026-12-31：PCB-IR 规则捕获补齐 Safe Spacing 的全类别覆盖，包括 Board Outline、Slot Region、Hole 等；Track/Via 余隙按全部规则类别取保守最大值，类别表不完整或出现未知类别时保留 unknown，不再低估板边/孔等净距。规则捕获定向回归 1/1 通过，语法与 diff 检查通过。该变化仅证明软件适配合同；没有真实 EDA 读取或工程写入，宿主规则解读、DRC、保存重开和制造仍 NOT VERIFIED。

2026-12-30 补充：覆盖证明现在还绑定生成它的当前 PCB 捕获 SHA-256；fresh DRC 前重捕获的完整目标摘要必须与网表比较内的 PCB 捕获摘要一致，否则即使同 Board UUID 也关闭写回。SCH 侧仍保留单页捕获限制，无法观察到的外部 SCH 修改不被软件证据代替；真实宿主变化监听和生产验收仍 NOT VERIFIED。

2026-12-30 补充：授权后的 fresh DRC 独占共享 DRC 锁，先重捕获目标再执行；设计候选在原生命令组之前复核网表比较、DRC 结果对象/序号、隔离绑定与离线模式，原生布线及 SES 在实际派发前复核同一证据，避免普通 DRC 并发让旧 PASS 继续生效。授权期间 Pad/Net 快照漂移、最终证据失效和并发运行均 fail-before-write；受影响的网表/门禁 12 项与写回控制器 6 项定向回归通过，真实宿主仍未验证。

2026-12-30：原生 SCH↔PCB 比较现在可在软件门禁中消费：只有面板内私有 WeakMap 签发的覆盖证明能通过，证明按 side、project 和网表内容绑定，并要求导出件与当前捕获的组件/Pin 或组件/Pad 数量、身份和编号精确一致；暂只接受单页原理图完整覆盖。比较回执绑定当前 project/PCB/SCH，刷新/重新采集会撤销旧证明；只有在比较完成之后启动并完成的完整且通过的原生 DRC 才能将 `canWrite` 置真，顺序由面板事件序列确认。写入仍受隔离副本绑定、离线模式和原生确认保护。比较 mismatch 关闭候选和写回，unknown、DRC 不通过、旧 DRC 或顺序证据缺失均 fail-closed。原生网表 API 和 SES 导入仍属 Beta；本地 12 项定向合同通过、语法与差异检查通过；未在真实 EDA 运行该新门禁，未写入工程，写回/保存重开/制造仍 NOT VERIFIED.

2026-12-28：面板增加手动、只读采集当前 PCB/关联 SCH 原生网表并做声明差异比较；两侧必须落在相同 project/Board，且比较时当前焦点必须仍为已采集的 SCH 页或 PCB。网表仅留在当前 IFrame 内存，不落盘/不走内核/不切换焦点。因安装 API 未证明单位与整页/整板覆盖，比较器把整体状态保守置为 `unknown`，只显示脱敏差异计数，不声称一致或解锁写回；超时可重试，迟到响应按 generation 丢弃，刷新目标或当前侧捕获会失效旧快照。官方包白名单/CI 成员合同已纳入模块；普通源码候选 `v0.1.97` 本机构建 54 成员、613,148 bytes、SHA-256 `93d69afa8bac17f23186c3a25da9f09c80d84c9d42e47132a862e3e6c35476a6`，结构验证通过；因本机没有 pinned SDK checkout，这不是固定 SDK 双构建结果或 Actions artifact，尚未安装到 EDA。面板与比较器相关窄回归 33/33 通过。此前 Pro 上隔离评估工程 SCH↔PCB/Pad 只读比较为 `FAIL`（器件/网络声明差异，Pin→Pad mapping unknown）；本轮没有布局、布线、写入、保存/重开、native DRC 或制造导出。

2026-12-27：新增哈希固定的只读 CLI `inspect_board_inputs`，只输出 Board/SCH 关联、板框/层叠/规则可见性与缓存 DRC 覆盖摘要，并对读取前后目标身份复核；不切换焦点、不写入、不重跑 DRC。嘉立创 EDA Pro 4.1.126 上对一个本地隔离评估项目完成原生 SCH↔PCB/物理 Pad 只读对账，结果 `FAIL`：存在器件与网络声明差异，PCB 原生网表与 live Pad 对账一致，但 Device Pin→Footprint Pad 映射仍 `unknown`；没有布局、写回或制造导出，目标身份和原始比较明细仅保存在忽略的 `local/`。面板 DRC 网表扫描现在先检查所有 API 返回行再截断显示；截断/不完整结果不会解锁审核计划，显式 mismatch 也由直接任务 handler 拒绝。独立声明网表证明尚未接入 IFrame，真实写回仍关闭。受影响 DRC、面板和输入摘要窄套件 46/46 通过；真实工程仍 `NOT READY`。

2026-12-23（当前源码）：manifest 升至 `v0.1.81`。铜接触分析只接受显式 `native_kind=Poured` 的完整填充铜区，拒绝 `Pour` 边界；每个外环/孔环点须属于声明的 geometry frame。LCEDA 适配器已将 Pour/Poured 类型分别保存在 `native_kind`，但 Poured `pathSource` 的坐标单位、frame、曲线/多个 fill 合并语义和 Net 绑定仍 unknown，故当前真实捕获不会声称铜填充已连通。受影响铜连通模块 12/12、两个 PCB-IR adapter 合同回归 2/2 通过。v0.1.81 固定 SDK 包 53 成员、542,505 bytes、SHA-256 `13b9f555696c1bb36a1d5b83b7d82840115e99451de6bde263ab0d70fee8e562`，双构建可复现且候选验证通过；非公开 Actions artifact，未安装到 EDA。真实 EDA 写入/DRC/保存重开/生产仍未验证。

2026-12-23（上一候选）：源码/固定 SDK 候选 `v0.1.78`，53 成员、537,844 bytes、SHA-256 `c2ec2071dc8e51574004c6b0dafcac1c4748e1d6a9de23309edd6053cb33d966`；双构建可复现且候选校验通过，尚未发布为 Actions artifact 或安装到 Pro。完整多网 candidate retry 加全板接触门禁；工作区相关 Python 回归 94/94 通过。它仅是 PCB-IR 软件验证，不能替代 Pro native DRC、铜平面连通、工程保存重开、CAM/DFM 和制造验收。

2026-12-23：源码 manifest 升至 `v0.1.78`，在全板多网 PCB-IR 路由结果增加 exact same-net copper contact verifier；complete retry 选择只有所有捕获 Net 与所有物理 Pad 经当前 candidate route 完整连通、且不含 unknown 时才可通过。缺失封装几何、异网/断层、via drill 不明、Arc/Copper region unsupported 和预算超限均保留 fail/unknown。为正向合成 fixture 加入明确零圆角几何 facts；不降低产品门禁。全板和 selected-ratline 两种工作流的窄 Python suites 93/93 通过：core 11、routing-from-IR 66、retry 16。真实 EDA/native DRC/整网铜平面/写回保存重开/制造仍未验证；新官方包待构建。

2026-12-22：源码/固定官方 SDK 1.6.31 本机候选为 manifest `v0.1.77`（53 成员、537,841 bytes、SHA-256 `41293cdff1f8e4f7f8ff9eb003f89a91f64b6d2036968920dda3ec660e786e86`；固定 SDK 提交 `53b8e442452a064418e84ed0abf91f789e3160e2`，双构建可复现、验证通过；尚未 EDA 安装/公开 artifact）。`v0.1.77` 在 `v0.1.76` 同板完整 DRC 差分基础上，为增量布线加上 PCB-IR 离线铜接触复核。图以实际 Pad 几何、同网/同铜层 Track/Via 和 bounded broad/narrow phase 判断；只验证指定 ratline 的两个 Pad 是否连接，且必须有本 ratline scoped 的 candidate route 节点参与，既有铜单独连通不能代替本次候选。unknown/incomplete/超限不通过择优门槛。相关定向 Python 用例 15/15（核心 11、路由/择优 4）通过，Node DRC/面板 34/34 通过；没有运行完整回归。没有真实 EDA、native DRC、整网连通、写回、保存重开或制造验收证据。

2026-12-22：源码版本 `v0.1.76` 的面板现在可比较同一项目/PCB目标的相邻完整原生 DRC 结果，并展示新增、持续、消除计数。比较限定为当前面板内存，不保存私有违规明细；目标漂移、截断/不完整输入返回 unknown。局部 DRC 模块 9/9、面板合同 25/25 通过；没有声称自动修复、完整电气连通或制造通过。新 SDK 包尚未构建，真实宿主流程仍 NOT VERIFIED。

2026-12-22：v0.1.74 已在 Pro 4.1.126 实际安装启用；面板内联脚本样式正常运行，空焦点捕获显示 capture_unavailable 并建议打开工程文档，EDA 未再无响应。脱敏 CLI 联调确认扩展识别和 Dashboard 回调注册、零工程写入；当前 project observation ambiguous、无焦点文档。ONLINE 模式，kernel 未认证。v0.1.75 修复 IPC hello client_version 绑定 manifest，定向握手/面板联调用例通过 1/1，夹具补齐有效 PCB/两铜层事实而未放宽生产门禁。官方 SDK 1.6.31 固定提交本机候选 53 成员、SHA-256 `5297a28e1588fee2a966bcdebaeffe2893a680c523253ef5ccf54beeca4a3d8e`；真实配对、工程读写/保存重开、DRC、CAM/DFM 和生产仍 NOT VERIFIED。

2026-12-22：v0.1.73 已在 Pro 4.1.126 扩展管理器实际显示为已安装、启用、允许外部交互；诊断确认扩展已识别且 Dashboard 回调已注册，面板可见。实际面板未加载样式并保持初始状态；触发“读取当前文档”后 EDA 显示未响应，后续 CLI 探测超时。没有工程写入。v0.1.74 将面板 CSS/JS 自包含内联并按内容哈希设置 CSP；无焦点文档时短路，且在启动捕获前建立异步超时。定向空焦点回归 1/1、本机 .eext 构建 51 成员通过。真实读取、内核连接、工程设计、保存重开、DRC、CAM/DFM 和生产仍 NOT VERIFIED；新版本还未装入宿主。

2026-12-22：run 642 中 Windows/Ubuntu 单测步骤均通过；失败点为项目 .eext 成员校验。根因为 design-input-preflight.js 未同步到官方包/CI 合同，CI 合同还漏列三个现有门禁模块；本提交同步修复清单，仍待新 CI 实际确认。

2026-12-22：当前 Pro `4.1.126` 在线会话已重新连接到只读 CLI；宿主无当前工程，扩展管理器已安装列表为空，未导入/写入任何工程。`design-input-preflight` 新增捕获统计兼容，支持实际 `{count, scope}` 形状；缺项和 unknown 仍阻断，避免空白工程产生候选。修复为 `v0.1.72`、提交 `a2cfd70`；结构化 count smoke 与 `.eext` 构建通过（51 成员，SHA-256 `e95462f5c5dff1538ca67ebedf729dd965078651ceb1a8f18fe5cff632250e34`）。真实插件安装/面板、工程输入、布局布线写入、独立重开、原生 DRC 与制造验收仍 NOT VERIFIED。

2026-12-22：公开 Actions run 641 的 SDK 包 job 成功并产出 artifact，Windows/Ubuntu Python unit-test step 均失败；匿名页面未公开失败用例正文，根因未定。artifact 可供安装候选使用，但不视为全 CI 通过。

2026-12-22：本机运行与 run 641 同一工作树的 Python 单测步骤，结果 730 passed / 1 skipped，未复现 CI failure；失败根因仍未知，未重跑 Node 扩展套件。

2026-12-22：设计输入预检收紧铜层未知门禁：unknown 不再放行，明确少于两层也阻断。`v0.1.73` 构建包 51 成员，SHA-256 `e91e451b4b8734a9e77037e238a926e66818aacb38a776a60a28ce41477e1621`；窄 smoke 三状态通过。此版本仍未在 Pro 中安装，目标工程与真实设计验收未完成。

2026-12-22：Actions run 642 产出 `v0.1.73` 官方 SDK artifact（SHA-256 `cc3ab0c45893f3d8c1788f72cda628f5956f5d1d9313237cfdcb1c2baf6681b0`）；SDK job 成功、Windows/Ubuntu Python job 失败，日志细节匿名不可见。包可下载但不能称全 CI 通过；Pro 安装和实际工程仍未验证。

2026-12-21：面板新增隔离导入前置检查：只读确认 Pro 桌面版、离线模式、空白工程和必要宿主 API，按稳定错误码给出可执行解锁步骤；检查不会弹文件框、读取归档、切换模式或写回。导入动作在检查不通过时提前停止，避免用户在 ONLINE/已有工程中误操作。版本 v0.1.65；真实 EDA 导入、写回、保存重开、原生 DRC 和生产验证仍 NOT VERIFIED。

2026-12-21：写回事务摘要现在通过官方扩展 Storage 以脱敏白名单持久化，并在面板重载时恢复；只恢复 attempt/计划与目标摘要、读回/飞线/DRC 门槛状态，不保存候选 ID、任务 ID 或原生对象 ID。Storage 写入或读回失败只记录诊断，不改变已完成事务，也不触发重放。v0.1.64 官方 eext 50 成员、281,424 bytes、SHA-256 4f8fca5991c036a096e702e656535cb2a397e836a51dd142b597df3a4f9de575，固定 SDK 1.6.31 双构建可复现。真实 Pro Storage、工程写回、独立会话重开、原生 DRC、电气/制造验收仍 NOT VERIFIED。

2026-12-21：受限差分对路径现支持同步成对过孔：正负 Net 共享同一层序列和每个换层位置，按两腿较小 via budget 搜索，独立 verifier 同时校验 via 数量、层方向、端点平移和全程中心距。仍要求两端恒定平移、共同可用层和显式中心距/容差，不代表阻抗或原生差分 DRC。新增路由/verifier 窄回归 4 项通过；版本 v0.1.63，官方 `.eext` 50 成员、280,669 bytes，SHA-256 `1caeab236226c8172499ef8145dfa8050d2e7a9860d58e534f4de40424e5d556`。真实 Pro 字段、写回、保存重开和生产验证仍 NOT VERIFIED。

2026-12-21：面板重载恢复 pending 独立重开回执后，生产门槛现在将其明确显示为 not_verified（等待不同 EDA 会话和可信适配器），而不是误显示为从未尝试；报告路径也复用该状态。新增生产门槛定向回归 4 项，面板回归 25 项通过；版本 v0.1.62。此改动不增加真实 EDA 重开或生产验证证据。

2026-12-21：routing.ir.retry 现可携带当前捕获绑定的 differential_pair_rules，对受限差分对候选逐个网格重新建立 PCB-IR 问题和路由状态，并只选择差分对联合独立复核通过的候选；面板提交前后均对账差分对库存摘要，差分对模式仍不与原生飞线限定模式混用。该能力保持同层、零过孔、两端恒定平移和显式中心距/容差的范围，不扩张为多层、阻抗或原生差分 DRC。窄 Python 回归 9 项、语法和差异检查通过；版本 v0.1.61。真实 Pro 差分字段、原生 DRC、写回、保存重开和生产验证仍 NOT VERIFIED。

2026-12-21：面板新增 `pcb-agent-production-gate/1` 生产门槛清单，并随候选设计报告导出。它强制分开软件独立复核、隔离目标绑定、原生写回、原生 DRC、电气连通、制造/CAM/DFM、持久化保存和独立会话重开；任一项缺少明确 `pass`，报告 `ready_for_production=false`。v0.1.57 官方包白名单已纳入 `iframe/production-gate.js`。该功能改善用户闭环和误报防护，不增加真实 EDA、写回、保存重开、DRC 或制造证据；当前 Pro ONLINE 状态保持 NOT VERIFIED。

2026-12-19：现有原理图网表捕获路径可将匹配 Pin 的 `pinDifferentialPairClass` 条件式保留到 PCB-IR 并显示于 Pin 清单；缺失、空白或非字符串保持 UNKNOWN。字段契约及 Pro 宿主回传未验证；PCB 快照仍无逻辑 Pin/Pad crosswalk，live PCB 路由尚不保证差分对识别。独立算法在 Board Pin Fact 明确观测到差分对时 fail closed；成对耦合路由未实现。

2026-12-20：PCB 只读捕获新增 Beta 差分对库存：有效空数组保留 complete 0/0，异常/无效/缺字段/重复 Net 保留 unknown；PCB-IR 按当前唯一 Net 名生成 DifferentialPair 与字段级证据，无法完整对账时为 partial。route/autodesign 对旧或不完整库存 fail closed，对完整非空库存明确报告耦合差分布线尚未实现。该切片是离线软件/合同证据，真实 EDA API 返回、耦合布线、原生 DRC、写回和保存重开仍 NOT VERIFIED。

`v0.1.19` 忽略目录候选包已生成并校验（46 成员，256,321 bytes，SHA-256 `a7b3e1c5b7ca76d60ddc75be3475c2337cf5504449923c2d029b42df4c3e09d5`）；候选包可交付下载但尚未在真实 Pro 中安装/启动。

`v0.1.20` 面板候选包已生成并校验（46 成员，256,372 bytes，SHA-256 `d3c0b81ba09947ba1e262671011888de285ba6037b1ef670fa0850066a5906ad`）；库存统计卡只显示本次捕获事实，不替代真实宿主工程读取。

2026-12-20：显式只读宿主检查确认 Pro 4.1.126 ONLINE、官方固定 API 方法可见；当前用户 session 没有选中工程，故本次没有读取工程、执行写入、保存、重开或 DRC。该结果缩小了后续集成诊断范围，但不改变真实 EDA 验收为 NOT VERIFIED。

2026-12-19：面板新增 routing.ir.retry 有界离线路由重试入口，用户显式提供最多 3 个网格间距；内核逐 trial 重建 PCB-IR 路由问题和路由器状态，保留完整 trial metadata，只选择独立网格复核通过的完整 candidate。结果仍为 candidate-only，不执行 EDA 写入、原生 DRC 或保存重开；公开 IPC schema、任务白名单与官方包构建合同已同步。

2026-12-19：原生扩展入口对 `openDashboard` 注册增加有界启动重试（每个激活生命周期最多 4 次：立即尝试及 250/500/1000 ms 重试）；计时器运行期间及注册成功后重复 activate 不重复注册，四次耗尽后仅在 deactivate/reactivate 才重置。TypeScript 检查、扩展构建和受控 mock 时序验证通过。此为软件级启动恢复能力，真实 Pro 注册、菜单显示、IFrame 运行与内核通信仍 NOT VERIFIED。

2026-12-19：routing.ir.retry 写回计划的哈希验证端现把 trial provenance 纳入同一摘要；合法候选可进入受控写回事务门禁，若重试摘要被改动则在宿主操作前拒绝。10 项定向写回控制器回归及扩展构建通过；宿主绑定仍缺失，测试夹具不是 EDA 写入证据。

2026-12-19：重试计划额外核对选中 trial 原始结果与顶层 Board 网格、路线和操作数组一致，并保留 attempt ID 与每次独立重建标记；串包、错索引、空/不完整 trial 或不匹配操作会在写入映射前 fail closed。对应为候选→计划的软件边界加固，未执行 EDA 写入。

2026-12-19：PCB-IR 重试候选进入写回计划时，计划现在保留并纳入哈希的择优摘要（候选网格、每个 trial 的完成/资格/独立复核状态、选中 trial）；索引、网格或 trial 状态不一致会在 Net/层映射前拒绝。面板状态同步显示选中的重试网格。该计划仍只是受控写回前的审查材料，可信隔离目标、用户授权、原生执行、保存重开和 DRC 继续 NOT VERIFIED。

2026-12-19：基于当前源代码重新生成官方 SDK 1.6.31 候选包 `local/ci/official-eext/pcb-agent_v0.1.11.eext`，46 个 ZIP 成员、247,258 bytes，SHA-256 `35c4826a4c9fee3e91bc87182d02103550d897d0fa90b379cc902ce58d04de7c`；候选成员合同通过并包含更新后的 `iframe/panel.js` 与 `iframe/design-apply.js`。该 artifact 仍未在真实嘉立创 EDA 中安装或运行。

2026-12-19：有界重试也可通过 CLI 和便携 GUI 的离线分析页提交 PCB-IR 请求；GUI 运行同一确定性核心、重开回执并显示 trial/择优网格，所有路径均明确 eda_access=false/design_writes=0。未增加真实 EDA 验收证据。

2026-12-19：面板新增只读 routing.ir.plan 入口，要求用户提供与当前 PCB 捕获同源的四项路由规则 Fact，不猜默认线宽/间距；候选回执附带 Board-frame 原点、网格变换和数据型 Track/Via 操作。通过独立网格复核的路由候选可进入现有 Net/层交叉映射写回计划生成器，但可信隔离工程绑定、用户授权、原生执行、保存、重开和 DRC 仍未验证，执行按钮保持关闭。

最新状态（2026-12-19）：PCB-IR standalone 路由和 design.autoplan 都可消费已验证的多边形 board outline/cutout/keepout 栅格掩码；Board-frame mm 圆孔、过孔按圆—方格相交，直线 track 按宽度胶囊相交生成障碍，已知 Polygon Copper region 使用含洞 supercover，未知洞保持保守外环 AABB。其他变换圆孔、Track 与 Arc 仍为保守 AABB。原理图布局和 PCB-IR `design.autoplan` 均从已观察网络派生确定性拓扑聚类，仅作为弱放置偏好，不推断器件功能。板框预览绘制真实多边形。完整 design.autoplan 对已有铜仍拒绝，真实 EDA 工程/DRC/写回未验证。

2026-12-19：原理图布局与多候选布局入口现在以确定性贪心模块度从已观测网络生成拓扑簇，并作为低权重软放置目标；未知/冲突网络不进入聚类，规模超限时跳过该软目标，不影响硬约束。簇只表示连通社群，不能解释为已识别的电路功能块。窄集成回归验证两个稠密子图与未知桥接网保持分簇；无电气、EDA 或制造验收。

2026-12-19：相同聚类器现接入 PCB-IR `design.autoplan`：只从完整、经既有 Pad/Net 身份和成员覆盖校验的网络成员投影到器件引用，并作为低权重软目标；自动设计候选比较显示组跨度与不推断语义的说明。13 项 Python 定向回归及 7 项预览 UI 用例通过。候选仍不证明铜连通、原生 DRC、真实宿主或工程写回。

2026-12-19：插件 IPC 与 CLI/脱敏启动器现保留稳定 `autodesign_*` / `autodesign_ir_*` 诊断码；面板对 `autodesign_empty_copper_required` 说明当前已有铜不支持完整增量设计、没有生成候选，并提示独立路由候选的证据边界。服务端失败码及面板提示窄用例通过；没有执行真实 EDA 写入。

2026-12-19：PCB-IR routing/autodesign 现能将混合 Net member 中的逻辑 Pin，仅经 Board 同源、完整且同网的 `PinPadBinding` 展开到明确物理 Pad；binding 覆盖缺失、NC/Net 冲突、Pad 归属错误或跨捕获证据仍 fail closed。两项集成用例通过。这只验证 IR 内部绑定链，不是独立原理图/PCB 网表比对，也不证明铜几何连通。

2026-12-19：standalone PCB-IR 路由现对具有完整 `Copper region` 内洞事实的多边形铜区应用变换感知 supercover，内洞继续作为可走区域；holes unknown 时仍以外环 AABB 保守阻挡。该优化仅细化已存在铜的障碍边界，不证明同网铺铜连通，也不启用完整 autodesign 的增量重布。

2026-12-19：Board outline 的完整、校验通过且与 Board 同源的 hole rings 现按内孔缺板区域叠加到路由与布局掩码；插件预览通过 SVG even-odd fill 显示板框内部孔。holes unknown、跨捕获、不闭合/自交或超复杂输入继续 fail closed。没有原生 DRC、板级制造或宿主写回证据。

2026-12-18：PCB-IR standalone 路由现将已观测多边形 CUTOUT/HOLE/KEEPOUT 转换到 Board frame，并按有理数栅格 supercover 阻挡与外环相交的网格单元；已知内洞保留为可走区域，未知洞事实仍拒绝。圆孔、轨迹、过孔、Arc 与 Copper region 继续采用保守 AABB。该切片改善离线候选通行性，不证明铜连通、DRC、真实宿主或写回。

2026-12-19：PCB-IR standalone 路由与 design.autoplan 现支持经验证的无孔简单非矩形板框：组件放置用保守外侧网格 keepout，布线用同一板框内域栅格障碍；轨迹/过孔边缘净空一并执行，复杂度/障碍数量超限即拒绝。候选预览携带并绘制真实轮廓，不把凹形外接框误画为矩形。仅为离线软件候选与独立网格复核，不是板级 DRC、真实 EDA 导入或制造验收。

2026-12-19：已将 polygon CUTOUT/HOLE/KEEPOUT 的超覆盖单元栅格接入 design.autoplan 的布局与布线；布局继续用保守栅格区域作硬 keepout，路由不再把凹形多边形退化成整个 AABB。选中候选预览显示同一组栅格边界。定向组件/路由测试 86 项及预览测试 6 项通过。提交 `ede97b3` 的 [Actions run 50418977100](https://github.com/hajimi1214/PCB-Agent/actions/runs/50418977100) 三个 jobs 全成功并产出官方 `.eext` 候选（235 KB，SHA-256 `dfd326bc520c55309749246db60725eeeab822ad3b9ae810fdb5a651cd783a00`）。这些是软件和可下载包证据，不代表真实安装、宿主回调、EDA DRC、制造或写回。

2026-12-19：已观测且与 Board frame 同为 mm 的 HOLE/CUTOUT/KEEPOUT 圆形几何现在按圆盘与网格方格精确相交生成保守 supercover；其他坐标单位/Frame 继续用外接 AABB，完整 design.autoplan 复用该障碍集合。窄路由与候选回归仍只证明软件网格行为，不表示制造净空或原生 DRC 通过。

2026-12-19：同一受限圆盘栅格化也用于 Board-frame mm 既有 Via；层跨度未知时依然覆盖所有活动铜层，网络未知时所有网络均避让。其他 Frame/单位下继续保守 AABB，且此能力只用于 standalone 路由；完整自动设计仍拒绝已有铜。

2026-12-19：Board-frame mm 已观测 Track 现在以线宽胶囊和网格方格的连续相交构造障碍，不再整段宽度 AABB；网格膨胀仍保守执行路由净空，网络所有权未知仍拦所有网络。其他 Frame/单位下保留宽度 AABB。定向验证 92 项 Python、7 项预览 UI 测试均通过；均为软件证据，不认证电气连通或原生 DRC。

2026-12-18：`7eb5cec` 收紧 Pad/组件/坐标框架的来源绑定，拒绝同一捕获中跨 Pad 字段混用；保留逻辑 Board ID 与原生文档 ID 的区别，并让明确 SMD 非镀孔事实不被 THT 孔门禁误伤。官方 SDK 1.6.31 重建候选 `local/` 包为 46 成员、SHA-256 `808f279dce4803828a863c850d5bf6d33825d7217d7f810270fb7afc8ad5d1d7`，审核清单通过；软件与离线包证据不代表真实扩展安装、宿主回调、原生 DRC 或工程写回。

2026-12-18：KiCad 只读输入现在保留 Pad 的明确圆形 `drill` 直径、同 Pad 证据路径和 mm 单位；椭圆/非法/缺失钻孔保持 unknown，不猜测。路由孔事实同时兼容既有 Pro mil 表达和适配器显式 mm 表达；这扩展了可审查输入，不代表嘉立创宿主或制造验收已通过。

2026-12-19：在不打开工程、不切换文档、不写入设计的前提下，Pro 4.1.126 只读环境探测恢复为 available，CLI 版本匹配、在线运行态及固定 API 能力可见；当前工程仍为 none，Loopback Bridge 仍不可达。该证据只证明宿主环境可探测，不证明 PCB-Agent 扩展已安装/面板已显示，也不证明真实工程闭环。

2026-12-19：真实用户 EDA 会话运行后执行脱敏 `panel-check`：CLI/版本匹配为 observed，但 `recognized=false`、`dashboard_callback_registered=false`、`project_read=false`、`design_writes=0`。回执给出当前 `pcb-agent_v0.1.11.eext` 的停用旧版→导入→启用外部交互→重启→复查顺序；未执行 `open-panel`，因为回调尚未注册。

2026-12-18：design.autoplan 核心可处理明确圆形镀通孔（THT/PTH）端点：Pad 类型事实须绑定同一次捕获和同一 PCB 文档，且需镀层、原生 ROUND drill 与 typed 孔径一致、零孔偏移、正面积环形接触点及与完整活动铜层清单完全一致的 Pad 层身份。附着格点不可用时拒绝候选；钻孔 AABB 按全层并含 track clearance 膨胀，禁止穿孔，独立复核重查端点仍位于环形铜上。SMD 既有路径保持兼容；插槽、偏心孔和分辨率不足均 fail closed。面板对未知/冲突事实保持拒绝，不猜叠层。此仅是软件候选能力，不证明原生几何连接或 DRC。

后续捕获转换器已加入 native MULTI Pad 层选择器映射：仅当同次 PCB 捕获的 copper-layer inventory 完整且存在完整 active copper layer list 时，才把它绑定到全部活动铜层并逐项保留证据；不完整或空库存仍 unknown。面板 contract test 覆盖此软件路径，但 Pro 宿主是否实际返回该 selector 和可用层清单仍 NOT VERIFIED，因此真实 THT 捕获验收未通过。

2026-12-18：自动设计候选间的通孔障碍现覆盖整板所有铜层，避免后续不同网络在通孔中间层穿越；独立网格 verifier 同样按全层检查。既有铜板完整自动设计仍因增量连通/拆线重布未建模而拒绝。11 项定向回归及 Python 编译、差异空白检查通过；没有操作真实 EDA。

unsupported primitive 现在以单一 primitive kind 的稳定错误码拒绝，多个未知类别返回聚合错误；不再只给通用“已有铜/Keepout不支持”提示，也不将其静默忽略。

`PCB-IR primitives` coverage 不完整时也返回专用原因：已知类型清单未穷尽与已捕获 inventory/identity 不完整分别报不同 stable code；完整 coverage 门槛不降低。

2026-12-18：固定 SDK 类型包 @jlceda/pro-api-types 0.4.29 声明 beta pcb_Primitive.findPrimitives 分页查询及 16 个 EPCB_PrimitiveType 值。只读采集现逐页保留图元 ID/类型/图层，校验 cursor、总数、重复 ID，并限制 500 页/100,000 图元；PCB-IR 将目录与专用 Line/Arc/Via/Outline/Pour/Poured/Region 及 Component/Pad 身份交叉核对。未建模图元保留为 other 并标注 native type；路由对铜层对象给出类型化 unsupported 错误，只略过已确认非铜层上的图形与走线。API 类型声明和离线软件合同不证明 Pro 宿主实际支持/返回此查询；真实宿主采集仍 **NOT VERIFIED**。目录 API 缺失或身份对账不一致时，路由覆盖保持不完整。

2026-12-18：design.autoplan 现将图元目录 API 不可用、读取/分页错误、身份/数量对账失败、未穷尽类别和具体不支持图元映射为不同稳定错误码；插件任务面板显示中文原因与下一步恢复指引，明确无候选生成，不会跳过硬门槛继续布线。对应 Python/PCB-IR/面板定向回归通过；真实 EDA API 调用仍 **NOT VERIFIED**。

2026-12-18：PCB-IR 路由与自研自动设计适配均将 Board 坐标单位 mm/mil/um/inch 归一化到 mm 网格，再计算边界、障碍、Pad 端点和布局范围；未知/不一致坐标事实仍 fail-closed。mil/um/inch 路由 fixture 及完整 mil-frame 自动设计问题生成通过定向验证；该软件路径没有增加真实宿主或原生 DRC 证据。

2026-12-18：现有 .github/workflows/ci.yml 在代码推送时执行 official-extension-package，使用固定官方 SDK 重建、验证候选清单，并上传单独的 .eext 与含审核清单的候选 artifact（30 天保留）。run 487 的 official SDK job 已成功并上传两个候选；全 CI 最初因 optional native_kind 漏同步 schema 失败。run 488 重生 schema 后改在打包成员合同失败，run 489 确认项目 build 白名单漏打包 iframe/autodesign-review.js；9cbcc11 已将该模块加入 build manifest 且本地 44 成员 ZIP 核验通过，Actions run 490 全部 jobs 通过，官方候选与项目包验证成功。artifact 只作为可下载候选，不等于真实 EDA 安装/宿主验收。

## 当前里程碑：候选闭环与原生写回前置

2026-12-18：自动设计候选评分现将 A* 实际输出的弯折数与协商拥塞惩罚并入布局/布线 Pareto 目标；原值保留在每个候选路由摘要，面板比较及修复重跑选择同步按八目标归一化遗憾评分。它们只是软件搜索代价，不替代真实板级 DRC、电气或制造验证。

2026-12-18：PCB-IR standalone 路由适配将已观测直线 Track（宽度扩张 AABB）、圆形 Via（未知层跨度时全铜层 AABB）、Arc（全圆加线宽 AABB，不推断扫角）、有层声明的 Keepout 与覆铜区外环（AABB，不重建洞区）转为保守障碍。Net 已知时同 Net 候选路径可共享已有铜，异网与 Net unknown 铜阻挡路由；Arc/覆铜区/Keepout 按声明层阻挡。几何/宽度/层事实 unknown 时 fail-closed。独立网格检查不证明候选与旧铜连续导通。完整 `design.autoplan` 对任意已有铜仍 fail-closed，未建模增量铜连通或拆线重布；这些 software obstacles 不等同原生 DRC。

2026-12-18：独立网格验证发现走线/过孔与障碍冲突时，诊断附带对应 `obstacle_id`；自动修复分类继续保留这些障碍身份及受影响 Net，便于后续针对性布局重算。验证器仍只做显式网格模型检查，不等同 EDA DRC/物理铜连通。

2026-12-18：面板新增脱敏候选审核包导出：保留候选计数、八项目标、选中候选、独立复核状态和 native DRC/电气/制造/保存重开/写回未完成门槛，明确不含任务身份、工程身份、网络名或几何；模块已加入官方扩展包白名单。

2026-12-18：按固定官方 SDK 1.6.31（提交 `53b8e442452a064418e84ed0abf91f789e3160e2`）重新生成可交付 `.eext`：`local/continuation/g2-0.1.11-review-eext-20261218/pcb-agent_v0.1.11.eext`，46 个 ZIP 成员（含 `iframe/autodesign-review.js` 与 `dist/`、`iframe/` 目录），235,680 bytes，SHA-256 `50d2eff30f7119389ef37685a28117e60b9460b60e08768b3463729cdb288143`，官方构建器重复归一化构建一致。旧 `0.1.11` 包保留。合成审核包离线重开 smoke 为 `analysis=autodesign_review`、`status=observed`、`report_reopened=true`、`eda_access=false`、`design_writes=0`；不代表真实安装、菜单/回调、宿主通信或工程验收。

CI 官方扩展 job 现额外上传 `pcb-agent-install-candidate-<commit-sha>` artifact，包含可下载 `.eext` 与脱敏 `candidate-manifest.json`；校验工具固定确认 ZIP 目录/成员合同、版本文件名、`dist/index.js` 和审核模块存在，并输出 SHA-256。原有 `pcb-agent-official-eext-<commit-sha>` artifact 保留。

2026-12-18：确定性 `design.autoplan` 仍使用真实 PCB-IR 解码入口和现有布局/布线核心。任务完成后，内核从未布网络、拥塞和独立验证诊断中生成最多两组只修改布局软偏好的修复输入，保留规则、障碍、Pad、Net、层和过孔预算，再重新执行完整布局/布线及验证。插件可比较原方案和重算修复方案，并选择通过独立网格复核的候选。

新增写回计划模块将本次任务目标绑定到当前捕获，拒绝导入文件/旧结果、身份漂移、未验证候选、重复或未知 Net 名、未确认图层映射、锁定/身份不明器件和未知钻孔参数；明确钻孔尺寸的通孔候选可转换为官方 mil 参数，未知尺寸及非通孔类型仍 fail closed。通孔路由和独立复核现在按整板铜层占用，避免只检查路径两端而漏掉中间层冲突。写回控制器在授权、每个异步原生操作、提交、保存和读回边界重核目标；事务串行化，回滚须再次保存并以原语读回确认，否则保留未知结果。官方 Pro 4.1.126 文档及锁定 `@jlceda/pro-api-types@0.4.29` 声明包括 Track/Via 创建、器件修改、命令组和保存 API。面板执行仍关闭：当前没有可信隔离目标绑定，EDA 窗口为空白且未登录。未执行任何 EDA 写操作。
2026-12-18：确认此前安装尝试使用的归一化包删除了官方 SDK 包中的 `dist/`、`iframe/` 两个目录成员；这解释了文件结构与官方 `build/dist` 产物不一致。构建器已修复为保留目录成员，并生成可安装候选 `local/continuation/g2-0.1.11-installable-eext/pcb-agent_v0.1.11.eext`：45 项成员（含两个目录）、232,354 字节，SHA-256 `a03db0243ddf3a1c696c31e6cf054dedf160e69c7bfad2e3e8c4efd19a7e552a`，连续构建可复现。此前安装器尝试的 43 项包不作为宿主证据；新 45 项包仍需在 Pro 中实际显示并启用后，才能验证菜单/面板。
2026-12-18：脱敏 `panel-check` 在 Pro 4.1.126 上观测到 CLI/Bridge 连接和版本匹配，但 `recognized=false`、`dashboard_callback_registered=false`、`project_read=false`、`design_writes=0`；恢复回执现同时给出当前包名、安装/启用/重启动作和固定命令顺序：`panel-check` →（回调为 true 后）`open-panel` → `host-check`。真实扩展安装、菜单注册、面板显示和宿主通信仍 **NOT VERIFIED**。

写回控制器要求登记隔离副本绑定、原工程只读、每次用户授权、可取消单次 attempt、命令组回滚、操作后读回和保存；保存返回值明确标记为“已请求保存”，不冒充磁盘持久化。独立重开及 native DRC 尚未接线到该闭环。

## G2 验收状态
2026-12-19 离线交付包增量：为避免与已有官方 `0.1.11` 候选版本号冲突，扩展 manifest 升至 `0.1.12`。使用固定 EasyEDA SDK `1.6.31` / `53b8e442452a064418e84ed0abf91f789e3160e2` 两次确定性构建官方 `.eext`，产物保存在忽略目录 `local/official-eext-0.1.12-d75e278/pcb-agent_v0.1.12.eext`，46 成员、250,882 bytes、SHA-256 `82dba30a60e67101458b11aec843d85d05e5dc864d175da31ce8cf54fe8b1570`；验证清单通过且含当前面板 PAD/修复诊断与审核模块。该包尚未安装或在真实 EDA 启动；宿主、真实工程捕获/写回、原生 DRC 与保存重开仍 **NOT VERIFIED**。

Windows 启动器回归跟进：公开 Actions run 50496151235 与 50498099525 均报告 test_source_cli_routes_arguments_and_preserves_exit_status 的 goto portable_cli 标签错误。当前单独约束 Start-PCB-Agent.cmd 为 CRLF，并把测试改用 cmd /c call 参数启动，附 CRLF 字节断言；本机 Windows 定向测试通过。修复提交 18cd9ed 对应 run [50500199577](https://github.com/hajimi1214/PCB-Agent/actions/runs/50500199577) 的 Windows、Ubuntu、官方 SDK 三项 job 全部通过，并产出 4 个安装/扩展包 artifact。

| 能力 | 当前状态 | 证据与未完成项 |
|---|---|---|
| 真实工程读取与 PCB-IR | 部分具备 | 插件只读捕获、PCB-IR V1；本地运行器接入当前真实插件宿主未验证。 |
| 自主布局与布线 | 软件候选可运行 | 确定性布局、多层网格布线与独立网格检查；窄输入和合成/捕获模型不构成真实工程设计验收。 |
| 布局/布线反馈纠错 | 软件重算路径已接通 | 诊断反馈区分未布网络、拥塞、障碍间距、网络间距/交叉、过孔/层转换及路径完整性；对受影响器件生成不超过两组软约束重试并重新运行；尚无真实 PCB 上的修复证据。 |
| Pareto 与成本 | 部分具备 | 原方案与修复重跑方案均在八个可用软件目标上构造 Pareto 前沿，并用归一化最小最大遗憾选择平衡方案；BOM/制造成本核心尚未接入该 PCB 候选集，电气/制造/稳定性也未全部具备统一的候选实测值。 |
| 原生器件/Track/Via 写回 | 计划及 API adapter 实现，宿主执行关闭 | 通孔仅在 Net、图层映射、孔径与外径均明确时生成计划；无可信隔离目标绑定；真实调用、撤销/回滚和读回尚未实测。 |
| 保存、重开、DRC | 未完成 | 未验证写后原生保存、独立会话重开、全量读回及 fresh DRC。 |
| 完整真实工程闭环 | 未完成 | 尚无真实 G2 工程端到端证据，不得以 CI 或软件模拟替代。 |
| 插件安装恢复路径 | 脱敏诊断已观测，宿主未验证 | 当前 `panel-check` 结果为 CLI 已连接/版本匹配、扩展未识别、Dashboard 回调未注册、工程未读取、写入 0；产品现给出带当前包名的导入、启用、重启、复查及回调确认步骤。 |

本文件记录实际进度，不降低 G1 十二项门槛，也不将 G2 预研标为通过。

2026-12-19 离线纠错与布局指标增补：Pad-kind 只有缺项或明确 UNKNOWN/无值时才允许从完整 THT/NPTH/SMD 物理事实推导；CONFLICT、CANDIDATE、UNSUPPORTED 不再被吞并为缺失。THT facts 参数化回归涵盖冲突输入并通过。多目标布局将加权优化分数与带 board-unit 的无权指标拆开，Pareto 使用物理指标；Placement/候选定向回归 14/14 通过，THT 冲突回归 1 项通过。这里的 14 项包含 placement-candidate profile 回归；不代表真实 EDA 捕获、DRC、写回或保存重开验证。

同日自动修复闭环：design.autoplan 经同步 orchestration 执行基线、最多两组软布局修复和全量重跑；只有被选修复 eligible 且 independent_verification.status 为 pass 时才晋升，否则保留基线。多条通过的修复按八个既有软件目标做 Pareto/minimax 选择；结果保留基线、每次重跑与来源（获胜重跑晋升到顶层并在 trial 标记），不回传原始修复输入。IPC 返回与面板窄回归合计 4 项通过；这些仍是离线候选证据，未操作 EDA，也不代表原生 DRC、电气/制造验收或保存重开。
同日修复诊断精准化：自动修复现在读取独立验证的 pad_contact_verification；THT 环形 Pad 接点、钻孔净空与端点映射错误分别归入 Pad 接触或障碍间距类别，并保留诊断对应 Net。缺少 Net 身份时仍保守覆盖全部 Net。repair 定向回归 7/7、面板状态回归 1/1 通过；这只证明软件诊断映射，不证明原生焊盘导通或 EDA DRC。

同日审核导出补充：脱敏 auto-design review JSON 新增修复摘要字段，只含来源状态、最多两次尝试/通过计数、白名单问题类别和受影响网络数量，不导出 Net ID、repair ID 或工程目标。Python 离线重开器兼容旧版无摘要回执，并对非法数量/类别 fail-closed。审核摘要 2 项、离线重开 1 项及面板导出 1 项定向验证通过；均为软件报告，不是原生 EDA 验收。

同日 v0.1.12 包更新：纳入脱敏修复摘要后，再以固定官方 SDK 1.6.31 双次构建并由候选验证器校验，46 成员、251,455 bytes、SHA-256 6327daa40ad8c41bebb72aead94521494ebb7eb86dda2db185a6331248d56298；忽略目录候选为 local/official-eext-0.1.12-repair-review/pcb-agent_v0.1.12.eext。包内确认带有最新修复摘要模块；仍未安装/运行于真实 EDA。

提交 c1449fb 的公开 Actions run 50503202065 已在 Windows、Ubuntu、官方 SDK 三个 job 全部通过并上传 4 个安装/扩展包 artifact；该 CI 证明软件合同和候选包构建成功，不代表真实宿主安装、工程写入或原生 DRC。
2026-12-21：隔离副本恢复登记接入面板：导入成功后只在扩展用户存储保存项目 UUID、Board 数量、源归档 SHA-256 和时间；面板重载时重新核验离线模式、当前项目和 Board 树，任何漂移或模式不符均保持写回关闭。该恢复能力不把登记当作目标授权，也不替代独立 EDA 会话重开。v0.1.58 官方 SDK 1.6.31 包已双构建校验，49 个成员、278,334 bytes、SHA-256 `b409c75867c92cf86b5eb23f6572c92d251254950d44e149cdd3cd6c2c1fdd4f`；真实宿主安装仍未验证。
2026-12-21：隔离副本恢复登记接入面板：导入成功后只在扩展用户存储保存项目 UUID、Board 数量、源归档 SHA-256 和时间；面板重载时重新核验离线模式、当前项目和 Board 树，任何漂移或模式不符均保持写回关闭。该恢复能力不把登记当作目标授权，也不替代独立 EDA 会话重开。v0.1.58 官方 SDK 1.6.31 包已双构建校验，49 个成员、278,334 bytes、SHA-256 `b409c75867c92cf86b5eb23f6572c92d251254950d44e149cdd3cd6c2c1fdd4f`；真实宿主安装仍未验证。
2026-12-21：写回报告新增独立重开 pending 回执契约：没有可信新会话适配器时只记录待核验，不把保存或同会话读回当成独立重开；`production-gate` 继续保持生产门槛未通过。v0.1.59 官方包已双构建校验，50 个成员、279,667 bytes、SHA-256 `a8a93ff1012c5ea258d1346aedb410e730b58742dbb733395812b105db78dd72`。真实 EDA 写回、独立重开、原生 DRC 和制造验证仍 NOT VERIFIED。

2026-12-31：隔离导入面板的恢复状态统一为 `checking`、`accepted`、`rejected`、`unverified`；前置检查异常、格式拒绝和无效回执会清除旧结论，未验证事实保持 unknown。官方扩展包清单与 CI 合同同时纳入 `import-source.js` 和 `import-recovery.js`，修复源码可运行但发布包缺依赖的问题。窄软件契约通过；未重新打包、未操作真实 EDA，工程导入/写回/保存重开/DRC/制造仍 NOT VERIFIED。
2026-12-31：面板现在显示独立的隔离导入安全摘要，明确区分“已拒绝”和“未验证”，列出来源类别及读/上传/源修改事实；原因码和来源分类严格白名单，未识别错误、目标名和路径不进入摘要或错误提示。摘要只报告运行时模块已加载，不冒称 CI/真实宿主验收通过。窄面板回归通过；真实工程流程仍 NOT VERIFIED。
2026-12-31：固定诊断回执的拒绝、未验证、未开始及新检查覆盖旧结论均接入面板导出按钮；通过 actual Blob 导出夹具验证固定下载名和 JSON schema，伪造文件名/路径/工程 UUID/哈希及未知字段不会进入回执。面板状态属性与导出状态同源；定向回归通过。该回执仍是软件证据，真实 EDA 操作未验证。
2026-12-31：恢复状态 schema 升至 `pcb-agent/isolated-copy/recovery/3`，安全导出升至 `pcb-agent/isolated-copy/diagnostic-receipt/2`；回执新增最多 8 条的迁移审计记录和固定事件码。`checking→rejected/unverified→checking` 可由导出回执追溯，新检查覆盖当前结论但保留有界脱敏历史。事件码、状态和来源类别均为枚举；未知字段、格式/原因组合不匹配或路径数据不会进入审计记录。定向状态/面板导出回归通过；该软件回执不证明真实 EDA 导入、写回、重开、DRC 或制造通过。
2026-12-31：诊断回执升至 `/3` 并声明兼容策略；`/1`、`/2` 旧回执只生成只读兼容审计视图，不恢复或覆盖当前面板状态。未知迁移码安全降级为 `unverified` 并使用固定错误码，输出不含原始未知字段。兼容审计回归核对旧版输入、当前状态保留和敏感字段剔除；仍是软件证据，不代表真实 EDA 验收。
2026-12-31：旧版拒绝回执对当前 `unverified` 状态的只读审查不会改变面板摘要或下一次导出；未知状态字符串降为固定 `receipt_state_invalid`，不回显源文本。面板导出、最近迁移摘要与兼容视图均保留当前状态一致；定向回归通过，未执行真实工程写回。
2026-12-31：面板下载改为固定 `diagnostic-export/1` envelope，包含当前 `/3` 回执和只读 `/1` 兼容视图；最近迁移摘要与 JSON 导出共用同一状态构造。端到端夹具覆盖旧拒绝回执→当前未验证→新拒绝→再次检查，及未知状态/路径安全降级。此为模拟输入下的软件契约，不导入或恢复工程。
2026-12-31：面板新增本地只读 JSON 导入审计入口（64 KiB 上限，解析后清空选择项）；兼容旧回执和当前 `diagnostic-export/1`，仅呈现白名单状态/迁移，不恢复工程或覆盖面板状态。旧拒绝、当前未验证、新拒绝和重新检查的导出/摘要一致性回归通过；未知事件码安全降级，路径/文件名不显示。
2026-12-31：本地检查器错误回执、兼容审计字段篡改、事件码伪造、声明大小与实际内容不一致及坏 JSON 均有面板回归；所有失败只显示固定脱敏提示，检查前后当前导出状态保持不变，未上传或恢复工程。
