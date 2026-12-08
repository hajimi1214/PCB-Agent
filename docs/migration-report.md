# 迁移报告

报告更新日期：2026-12-08。本文记录 G0 的来源、迁移和真实工程验收；G0 已冻结并关闭。它区分源项目历史、已迁移软件、真实 EDA 观察和仍为 unknown 的非 G0 能力。源码行号与模块分类来自固定的旧项目审查基线。当前 G1 的目标与状态见[G1计划](g1-plan.md)和[G1验收台账](g1-acceptance-report.md)。

## 来源与历史

- 来源仓库：[hajimi1214/PCB](https://github.com/hajimi1214/PCB)，本机原路径 `D:\Github项目\PCB`。
- 迁移审查提交：`3f7712a78d2478a82b8379d508c33fb77213727b`，来源分支 `codex/g1-pad-frame-hardening`。
- 首次迁移清单记录时间：`2026-12-07T07:15:20.783688+00:00`。继续审查和实现按实际日期记录；不重写旧提交作者或时间。
- 迁移方式：原仓库保持只读；从固定提交按文件筛选，不复制完整旧 Git 对象图。原 Git 历史和本地工程继续留在旧仓库。本仓库初始迁移清单见 [migration-manifest.json](migration-manifest.json)，完整模块 disposition 见[旧项目代码审查](legacy-code-audit.md)。
- 源仓库 dirty 工作区不属于固定提交，未拿来构造源版本或伪造开发历史。源端 Git 历史完整保留。被忽略的源 bundle 仅作为本机审计材料，不随新仓库分发。

## 远端隐私与公开内容

新仓库 `hajimi1214/PCB-Agent` 现按用户于 2026-12-07 提供的替换指令保持公开。可见性时间线完整保留：远端最初为 public，2026-12-07 曾按当时“初始私有”的目标改为 private 并回读确认，旧审计记录位于 `local/runtime/remote-visibility-20261207.json`；该旧回执未记录精确变更时刻。随后在最新指令授权下，先重新扫描当前 72 个可发布文件、36 个可达历史 blob 及 290 个本地 G0 标识候选，均无扫描命中，再于北京时间 2026-12-07 20:29 通过 GitHub API 将 private 改为 public，并于 20:29:12 回读确认 `private=false`、`visibility=public`。本次脱敏回执与扫描记录位于 `local/devops-preflight/public-transition-e75ca140573b494284a0ab20dd9a9197/`。此次可见性更新未删除或重写 Git 历史；私有 CAD、网表、会话和本地证据继续由忽略规则排除。

源仓库历史包含不适合公开迁移的本地工程、截图、运行材料、邮箱元数据及凭据样式文本。因此新仓库只保留经过文件和历史扫描的代码/文档；不会迁入原始 CAD、会话、账号凭据、完整网表、坐标、原始网络清单或未经许可的第三方工程。`local/`、工程样本和原始网页快照在 `.gitignore` 中排除。每次里程碑提交仍须检查工作树与 Git 历史。

## 许可证与来源

旧项目没有 `LICENSE`；其 `THIRD_PARTY.md` 记录自有代码未选择开源许可证。此次迁移获得项目负责人的迁移授权，保留来源、哈希和未选许可证状态；授权本身不是一般性的代码再分发授权。本仓库不自行添加许可证，也不将第三方 CAD、SDK、网页正文或研究数据与自有代码视为同一许可。

迁移清单给每项原始文件保留源仓库、固定提交、源/目标 SHA-256、字节数、转换说明和许可状态。最初清单内三项是 `tools/pcb_ir.py`、`tools/schematic_pcb_compare.py` 中的比较函数、以及对应的合成测试。后续添加的固定动作与回归文件应在提交前同步核对清单与最新文件 SHA；清单是来源追踪记录，不意味着未列入的功能不存在或已经验收。

## 模块取舍

以下分类与旧代码审查报告一致；它描述 G0 迁移策略，不代表所有行都已迁入。

| 旧项目资产 | 分类 | 当前处理 |
|---|---|---|
| `pcb_ir.py` 的单位、身份、Pin/Pad 分离和证据状态模型 | 可以直接迁移 | 已按源字节迁至 `src/pcb_agent/core/model.py`；证据类型不会自动生成真实观测值 |
| `schematic_pcb_compare.py` 的九个比较函数 | 需要重构后迁移 | 已抽取到 LCEDA adapter；增加项目身份、Unique ID、重复位号、Pad 父项和输入结构检查；比较器 PASS 仍仅限声明/捕获字段 |
| `pcb_rules.py`、`epro2.py`、`pcb_ir_adapters.py`、`pcb_ir_cli.py` | 需要重构后迁移 | 已研究其三态规则、安全归档/原生日志解析、native oracle、内容寻址；没有将原实现整体复制为新核心 |
| `eda_client.py`、`drawing.py`、`pcb_mcp.py` | 需要重构后迁移 | 固定动作、身份校验、隔离副本、未知结果恢复和证据写入合同可复用；拆开职责并逐动作哈希固定，不开放任意脚本 |
| `manufacturing.py`、DRC/ratline/capture 与 save/reopen 动作 | 需要重构后迁移 | 保留独立证据链与本地结构检查；当前目标save/reopen已联合确认，DRC/ratline/制造业务仍待本版实测 |
| `eprj3_schematic_bindings.py`、库 owner/crosswalk 探针 | 需要进一步研究 | 优先确认官方 Source/API 和安装版本 owner 语义；格式重写或只按名称匹配不能作为通用认证 |
| `create_*`、`import_*`、官方自动路由/自动布局执行 | 应由官方能力替代 | 新 adapter 调用官方固定业务动作，并保留前后身份、输入、终态和恢复验证；不重写 EDA 底层算法 |
| 旧 G1 placement/annealing、全局候选、经验晋升/学习 | 本 G0 迁移不使用 | 这些旧生产路径没有迁入。当前新阶段 G1 的范围是原生扩展和工程数据底座，不把旧布局/学习系统包装为新阶段已实现能力 |
| KiCad/EAGLE/其他格式输入、PCBWorld 等外部研究 | 需要进一步研究 | 作为未来适配/评测来源；未把其安装或兼容性声称为当前能力 |

**明确不迁移**：原始 `.epro2` / `.eprj*` CAD、第三方参考板、私人回执/网表、个人路径和 token、旧知识库原文全集、参考布局坐标以及旧 G1 生产执行路径。

## 已建新项目资产

- 厂商无关核心数据类型与带哈希的离线比较器；离线输入有大小、JSON 深度、重复键和身份完整性限制。
- 只读 Pro CLI 包装器，用于 `doctor`、会话列表和单项 API/format 文档查询；未向用户开放任意 `invoke`。
- 哈希固定的文件动作、回执保存、分块导入、登记副本、原生保存/独立打开和只读 Source/Device 文件捕获均已有实现。最终本机Python172项（171通过、1项因账户无法创建符号链接跳过）、六份Node合同235/235通过；26固定动作、25运行层action、19项迁移记录和wheel独立安装哈希核验通过。Windows8.3短路径回归3/3真实通过；首提交CI失败保留，第二里程碑已提交推送并由独立workflow_dispatch全SUCCESS，所有软件合同与真实EDA验收分开。
- `local/` 下记录旧 G0 捕获回放、当前 Pro 4.1.126 的 CLI/GUI 观察、失败尝试和工具验证。公有文档只写必要计数、版本、哈希与证据类别。

## 旧项目审查测试结果

审查固定提交下的核心工具与历史报告，并在 PCB-Agent 忽略目录中的隔离源码快照运行定向旧测试：

| 范围 | 结果 |
|---|---|
| 269 个 Python 定向用例 | 263 通过、6 个报错。报错由未随 Git 提交的本地参考 ZIP/SCH 缺失导致；未改成 skip |
| 三份旧固定 JavaScript 动作测试 | 184 项通过 |
| 完整旧 G1 测试套件 | 未运行，不声称全项目通过 |
| 旧源工程真实 EDA 操作 | 本次审查未执行 |

旧项目审查回执和逐文件快照在 ignored `local/legacy-audit/`；公开审查报告不包含原始私有 CAD 或完整网络清单。

## G0 历史证据与当前 Pro 4.1.126

旧项目 `docs/g0-report.md` 记录 Pro **4.1.100** 上的窄范围真实 G0：14 个真实器件、84 个逻辑 Pin、96 个物理 Pad、19 个网络和 8 个显式 NC；原生保存后由独立 GUI 会话重开并通过同范围比较。该历史结果没有声称铜连通、DRC、制造或功能测试全部通过，通用库 Pin/Pad crosswalk 也仍有未知项。它是旧版已完成工作的证据，不继承为当前迁移验收。

在 Pro **4.1.126 / CLI `4.1.126.e878aa07`** 上已完成只读官方文档查询、会话/环境诊断以及真实 GUI 观察。现有在线 GUI 会话可以打开旧 G0 云工程，工程树含三个 Board，且只读身份核对唯一匹配到目标板；没有修改板几何、保存或上传。新建 CLI headless 会话则处于半离线模式，不能打开同一云工程。

早期隔离 headless 尝试中，归档存在检查成功但 `readFileFromFileSystem` 返回 `undefined`；把整个归档作为脚本字节传递，在代码分派前因客户端 `--code-file` 1 MiB 上限返回 `CODE_TOO_LARGE`，该次导入动作没有运行。这些失败回执保留，不能据此概括所有后续导入路径。

后续通过在线 GUI 原生导出精确云目标，取得 6,482,920 字节归档；分块传输核对每块和完整归档哈希，再导入登记的隔离本地原生副本。导入业务返回 `local_project_imported`、`local_only=true`、`cloud_upload=false`，副本清单共 19 个文件。原始源工程没有改几何，私有归档、工程标识和回执仅在 ignored `local/g0-runtime/` 与 `local/g0/`。

两批较早的导入后/独立重开捕获均取得目标板 14/84/96/19/8，但在 `g0_exact_library_item_not_resolved` 停止：8 组 Device getter 合计 24 次抛出 `Error`，未取得条目，而 Symbol 和所选 Footprint 分别 8/8 精确命中。静态原生源中存在这些 Device 文档，不等于 getter 成功，也不能自动补出库 Pin→Pad 认证。通用 Pin→Pad crosswalk 仍为 unknown，不能按同号或器件名自行推断。初次来源库 owner 与查询入口混用、导入后 getter 本身抛错是两个不同问题，见[库身份兼容核查](research/library-identity-compatibility.md)。

原生保存固定动作已有成功业务回执，且运行层独立确认保存前后 19 个磁盘文件清单、大小及 SHA-256 完全相同。保存确认回执 SHA-256 为 `ea9b349d46c72ef0d84b830a2c8463cd3ce87576006b808cf8586501db8aa6a6`。当前保存后独立重开以确认回执 `local/g0-runtime/native-save-reopen-20261207/independent-reopen-confirmed.json` 为准：精确路径、manifest、project ready、旧会话关闭、pending-open 恢复及19个文件均已核验；SHA-256 为 `3c52a7bc4021ac22d7837aab2df0e9de11615443169a63826319c92d6d9c931f`。较早的 `reopened-owned-session.json` 是阶段性回执，不能替代本次确认；独立重开通过不等于完整比较通过。

只读 Source 捕获已接入并对实时焦点 PCB/page 作字节捕获。与本地原生磁盘 section 的对照回执 `local/g0-runtime/native-save-reopen-20261207/source-disk-difference.json` SHA-256 为 `471a0c7983a078c8a50b9314d430ba2e84a70199d156d457c64d4894647131b4`，报告 Source 与磁盘记录段不等价：PCB 磁盘侧有 1 个 `META`、60 个 `LAYER`，live 侧有 89 个 `LAYER`、20 个 `RULE_SELECTOR`；page 磁盘侧有 1 个 `META`、121 个 `ELE_PLACEHOLDER`。PCB 行数 live/disk 为365/320，page 为568/690。此差异是只读投影观察，不证明一侧损坏或允许忽略记录冒充等价。

较早一次保存后独立重开捕获使用修复后的 Pad 读取动作，所有读取动作成功返回，runner 仍在精确 Device 门槛失败。保留真实失败库结果的诊断比较为 `fail`，身份门槛通过，计数为 14 个器件、84 个逻辑 Pin、96 个物理 Pad、19 个网络、8 个显式 NC；所列缺失/额外器件、缺失/额外 Pad、网络差异、原生网表与物理 Pad 网络差异、无法解释的 NC 均为零，但库绑定异常为 14 条。汇总在 ignored `local/g0-runtime/saved-reopened-g0-capture-20261207/diagnostic-summary.json`，SHA-256 为 `0dcb063bf41ea422458b7ef1ddcb903fb3006b875ed4f6497bbee44d93f686c3`。它证明重新采集和声明分项计数，不能把完整比较 FAIL 改写为 G0 PASS。

随后经固定只读动作调用官方 `getDeviceFileByDeviceUuid`，8组精确 Device 文件读取全部成功。首份6,359字节 ZIP 的唯一 JSON 经独立静态核对，`devices` 仅一项且键/条目UUID等于请求，Symbol属性精确匹配；同档 `.elibu` 没有 `DEVICE` 段。首份传输汇总 SHA-256 为 `3419652ab865969f033e73dfabf247493c8c3beb7bba7529a819d4c306b73c5d`；其余7份只读返回汇总 SHA-256 为 `f5556c973ae0f36b8d3b8880cb4c9f36284e0f5f5e6619d801d8513072b38b0b`。原件分别在 ignored `local/g0-runtime/device-file-probe-20261207-r2/` 与 `remaining-device-files-20261207/`。在该读取批次，归档解析和新比较尚未实现；文件返回不代表 getter 恢复，也不覆盖该次既有 FAIL。后续新路线验收见本报告末节。

本批将8/8官方返回 `.elibz2` 汇入统一 inventory，文件大小6,287–10,670字节，前后19个原生文件manifest不变。inventory位于 ignored `local/g0-runtime/device-file-eight-0db8394c9a2a493fbe738a98e9a2a5da/inventory.json`，SHA-256 `4e97fd14f55c5ae812e002b98f66098e9f8010e09e688d56780db36e95e65daa`。首份ZIP两entry，Device元数据在 `device2.json.devices`，`.elibu` 包含Symbol/Footprint而没有DEVICE DOCHEAD。inventory生成时身份验证为pending；其后独立诊断已检查全部8份的精确UUID、路径和Symbol引用匹配，Symbol/Footprint均为single精确默认引用，docType2/4路径与当前工程匹配，保留3组默认/5组显式覆盖。在inventory诊断阶段，版本化验证器与新证据路线仍待完成；第二里程碑随后完成集成及真实回归。owner/generic Pin→Pad unknown和原getter失败不变。

新版比较器从旧本地 G0 捕获逐字节链回放，重新计算为 14/84/96/19/8，身份门槛通过，结果摘要 SHA-256 为 `e3c6228601df2eb775df00144d2bb0d6804eaa40440a5d40e4fca79b93112e69`。回放 `new_eda_execution=false`：它验证旧捕获与新算法可复算，不验证新版 EDA、保存或重开。

## 当前判定与联合证据

**G0工程迁移验收 PASS。** 新封套`pcb-agent-g0-capture/2`已在保存后独立重开的真实会话重新执行，独立验证器重读原始getter、文件动作和归档，得到14个器件、84个逻辑Pin、96个物理Pad、19个网络、8个显式NC；精确目标、逐实例身份、每个实际物理Pad及声明网络比较通过。8组Device索引通过，3组默认封装、5组原理图显式覆盖分别保留。没有修改原理图、网络、焊盘或设计规则。

- 新采集回执：ignored `local/g0-runtime/device-file-final-6462b4bb2ee1458eb5c7f4500a71aa02/liveg0-receipt.json`，SHA-256 `702c2c6913a161d7e694053ca4df76c0ee27daeaa91e443d9481e8dc5d4119ac`。
- 完整比较结果SHA-256：`cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d`。
- 联合回执：同目录`joint-verification/g0-final-acceptance.json`，18,075字节，SHA-256 `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`。

联合核查从原始CLI返回核对保存、关闭旧任务会话、创建不同的新会话、精确native路径与readiness；从六项原始输入重新计算所有验收计数。保存前后、旧新registration、采集前后及当前磁盘的全部19文件清单、大小和SHA一致。独立审查复核最终55项引用的大小和哈希，并离线重算完整比较；没有用报告里的自报成功替代原件。

采集runner自身仍报告`native_save_verified=false`、`independent_reopen_verified=false`；这两个分项由联合证据分别确认。原Device getter的8组失败、24条Error以及旧完整比较FAIL原件保留；文件路线成功不说明getter内部故障已修复。owner和通用Pin→Pad映射为unknown，`.elibu`保持opaque。

实时Source与磁盘记录投影不等价这一观察保留；本次没有删除记录或宣称完整序列化等价。G0完整性依据精确声明比较和同一保存状态的全部磁盘字节核验。铜几何连通、DRC、制造、功能、赛事资格均没有获得PASS，也不从G0声明迁移通过推导这些结论。

最终本机软件检查通过，第一里程碑`046f6fa`已推送；其Ubuntu CI通过、Windows CI因测试夹具8.3路径未规范化而失败，旧失败保留。夹具已修正，生产路径边界不变。G0 最终冻结提交 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06` 通过 push run [47910697464](https://github.com/hajimi1214/PCB-Agent/actions/runs/47910697464)：Windows Python 172/172；Ubuntu Python 169 项通过、3 项 Windows 专属 skip；两平台 Node 各 235/235。两平台其他 workflow steps 全成功，精确原始日志与摘要见[G0验收报告](g0-acceptance-report.md)。此前 run `47900777368` 的 `startup_failure/jobs=[]`、HTTP403 rerun 禁止及官方 Actions 事故均保留历史，不归因于测试失败。任务自有 headless 清理只关闭1个任务会话、0个用户会话，19文件manifest不变，清理回执 SHA `5cefe29b90f443ceda6df54334afa11c033e95759cf46c83fc120077de83699e`。

G0 工程和迁移交付已在基线 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06` 关闭；标签 `g0-frozen-2026-12-08` 与新分支 `codex/g1-native-plugin` 建立为后续历史边界。当前已由负责人明确授权进入 G1。G1 的 12 项产品/工程门槛逐项状态见[G1 验收台账](g1-acceptance-report.md)，本报告中的 G0 PASS 不构成任何 G1 门槛通过。
