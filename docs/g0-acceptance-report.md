# G0 迁移验收报告

验收基线日期：2026-12-08。目标为 Pro 4.1.126 上的新仓库隔离工程。私有工程原始标识、完整网表和逐对象回执只存 ignored `local/`。

## 判定

**CONDITIONAL PASS — 迁移、离线重放、研究、有限软件合同和真实保存/独立打开的分项观察有实际证据；G0 真实工程核心验收尚未通过。** 完整比较仍因精确 Device 库解析失败而阻断。这不是 G0 完成，也不授权进入 G1。

## 核心门槛

| 验收项 | 要求 | 历史旧仓库 Pro 4.1.100 | 新仓库 Pro 4.1.126 |
|---|---|---|---|
| 真实器件 | 14 个，工程对象身份可追溯 | 历史 G0 报告中通过 | 最新保存后独立重开捕获为 14 个，身份门槛通过，缺失/额外器件为零；完整库绑定门槛失败 |
| 逻辑 Pin | 84 个，逐器件/Pin/Net 比较 | 历史 G0 报告中通过 | 最新目标板为 84 个；较早两批同样按目标板筛选为 84，整页 122 个 Pin 不冒充目标板计数 |
| 物理 Pad | 96 个，每个物理实例单独计数并验证 | 历史 G0 报告中通过，重复 Pin 编号保留 | 最新修后 Pad 动作真实读取 96 个；缺失/额外 Pad、原生网表与物理 Pad 网络差异均为零 |
| 网络 | 19 个声明网络，保持 SCH/PCB 一致 | 历史 G0 报告中通过 | 最新捕获为 19 个，所列逐 Pin/Pad 网络差异为零；完整比较尚未 PASS |
| 显式 NC | 8 个，须为原生明确事实 | 历史 G0 报告中通过 | 最新目标板为 8 个显式 NC，无法解释的 NC 为零 |
| 完整一致性 | SCH/PCB native、实时组件/Pad/Pin/NC、实例身份比较无差异 | 历史同次 capture 比较通过 | **FAIL**：最新完整诊断比较保留 14 条库绑定异常；精确 Device 解析失败，不能只凭计数升格 |
| 原生保存 | 当前副本 save 有确认、落盘可读 | 历史 G0 报告中通过 | 已有固定动作返回 true；保存前后 19 个落盘文件清单、大小、SHA-256 完全一致 |
| 独立会话重开 | 新 session 从原生路径重新打开并再次读取/比较 | 历史 G0 报告中通过 | 已有保存后新独立会话确认：精确路径、manifest、project ready、旧会话关闭、pending-open 恢复和19个文件均已核验；重开后的完整比较仍被 Device 库解析阻断 |
| 完整性和恢复 | 保存前后文件与数据一致；未知结果不得重放 | 历史报告保留其适用范围 | 保存和独立打开链的分项证据已有；完整数据及库绑定比较仍缺通过结果。过期旧会话恢复被拒绝，未分派重复保存 |

源仓库历史记录定位：[docs/g0-report.md](https://github.com/hajimi1214/PCB/blob/3f7712a78d2478a82b8379d508c33fb77213727b/docs/g0-report.md)。这是 Pro 4.1.100 的真实工程证据，不是当前迁移通过证明，也没有覆盖 DRC、铜几何、制造或功能测试。

## 新仓库中已有的证据

### 离线旧 capture 重放

从旧 G0 本地回执建立内容哈希链，重放迁移后的比较器，结果匹配旧比较器所选结果字段。离线计算得到 14 个器件、84 个逻辑 Pin、96 个物理 Pad、19 个声明网络、8 个显式 NC；组件和 Unique ID 身份门槛也通过。新版比较器结果 SHA-256 为 `e3c6228601df2eb775df00144d2bb0d6804eaa40440a5d40e4fca79b93112e69`，核验摘要在 ignored `local/migration-hardening/identity-final-fb97445f8e39431580f59de2edb9e91c/verification.json`。

证据标签是 **legacy capture offline replay**，不是本次 EDA 执行；回执明确 `new_eda_execution=false`。它只说明旧采集文件在严格身份预检后能被迁移比较器复算。

### 当前版本的真实工程分项观察

本机 Pro 4.1.126 / CLI `4.1.126.e878aa07` 的 doctor、API/格式查询和 CLI 帮助有实际回执。在线用户 GUI 会话只读打开旧 G0 云工程，看到3个 Board 并匹配到目标 Board；没有编辑、保存或上传。当前可见私有观察位于 ignored `local/g0-runtime/gui-cloud-readonly/`。

新建 CLI headless 窗口实际处于 HALF_OFFLINE，而在线 GUI 是 online；二者并非同一会话状态。早期 headless 云项目打开返回 false；本地文件诊断中，归档存在检查成功而 `readFileFromFileSystem` 返回 undefined；将整个归档作为固定脚本数据传递则在调用前被 1 MiB `CODE_TOO_LARGE` 上限拒绝。这几次失败没有执行导入函数，原失败回执继续保留。

后续从在线 GUI 的精确目标原生导出 6,482,920 字节归档，经带块哈希和全档哈希的分块传输，在登记目录导入为本地原生副本。导入业务回执为 `local_project_imported`、`local_only=true`、`cloud_upload=false`，副本清单含 19 个文件。证据位于 ignored `local/g0-runtime/chunk-archive-download-20261207/`、`chunk-native-import-20261207/`。此成功路径没有把早期失败改写为成功，也没有降低导入身份检查。

`imported-g0-capture-20261207/` 和 `reopened-g0-capture-20261207/` 的固定动作回执取得目标板 14/84/96/19/8。84 是筛选至目标 14 个 PCB 器件的逻辑 Pin 数；页面还含其他非目标板图元，整页总计 122 个 Pin。两批在库解析阶段均失败：8 组精确 Device 查询合计 24 次抛出 `Error`，没有 Device 条目；Symbol 和所选 Footprint 分别 8/8 精确命中。完整 capture 没有生成 PASS，后续不得把静态文件存在、旧动作结果或名称搜索补成成功。详见[库身份兼容核查](research/library-identity-compatibility.md)。

### 已确认保存与保存后的独立打开

ignored `local/g0-runtime/native-save-reopen-20261207/native-save-confirmed.json` 保存了固定保存动作的 `ok=true`、`status=pcb_save_returned_true` 以及 `native_save_returned=true`。回执 SHA-256 为 `ea9b349d46c72ef0d84b830a2c8463cd3ce87576006b808cf8586501db8aa6a6`。画布源仅允许的 DOCHEAD 标量值发生变化，其他源字节比较通过；运行层另行确认保存前后 19 个磁盘文件的清单、大小与 SHA-256 完全一致。`save()` 返回值和磁盘核验是两条分别记录的证据。

保存后的新独立 CLI 会话已打开精确原生路径。最新确认回执 `local/g0-runtime/native-save-reopen-20261207/independent-reopen-confirmed.json` 的 SHA-256 为 `3c52a7bc4021ac22d7837aab2ad0e9de11615443169a63826319c92d6d9c931f`，记录 `independent_reopen_confirmed`：精确路径、原生 manifest、19 个文件、project ready、旧会话已关闭、project tree 观察和 pending-open 恢复均通过。更早的 `reopened-owned-session.json` 是过程回执，当前独立重开结论以这份确认回执为准。确认重开证明文件和会话链路成立，不能代替重开后的完整 SCH/PCB/库绑定比较。

随后在这个保存后独立打开的会话中，以修复重复 Pad ID 矛盾观测问题后的动作执行了新的只读捕获。所有读取动作成功返回，但 runner 在 `g0_exact_library_item_not_resolved` 停止。诊断比较直接使用真实失败的库解析结果，没有把 Device 结果改为成功，结果为 `fail`、`identity_verified=true`、14/84/96/19/8。缺失/额外器件、缺失/额外 Pad、网络差异、原生网表与物理 Pad 网络差异、无法解释的 NC 均为零；`footprint_binding_anomalies=14`，8 组 Device 成功数为零，查询错误共 24 次。这里的 FAIL 指完整比较，不能用其余分项通过掩盖。

本批汇总位于 ignored `local/g0-runtime/saved-reopened-g0-capture-20261207/diagnostic-summary.json`，SHA-256 为 `0dcb063bf41ea422458b7ef1ddcb903fb3006b875ed4f6497bbee44d93f686c3`；runner 失败回执 SHA-256 为 `7f95870f7e5e939869f9641df8174f1a6fbd0626bf4acacd4ec858661d97bcee`。只读捕获没有设计写入，证据支持保存后的独立会话重新读到了上述声明和实物 Pad 计数，不支持 G0 完整通过。

### 官方 Device 文件读取：8/8 返回，语义门槛未完成

固定只读动作 `inspect_device_file` 经官方 `SYS_FileManager.getDeviceFileByDeviceUuid` 已对目标8组精确 Device 全部取得文件。第一轮因焦点不符在 `focus_before` 拒绝，文件 API 没有分派；随后通过固定 `open_project_pcb` 聚焦精确 PCB，再进行只读文件调用成功。这不是对未知设计写入的重放。

首份回执在 ignored `local/g0-runtime/device-file-probe-20261207-r2/probe-summary.json`，SHA-256 为 `3419652ab865969f033e73dfabf247493c8c3beb7bba7529a819d4c306b73c5d`。返回6,359字节 ZIP；传输回执明确 `device_identity_parsed=false`、`lib_device_get_succeeded=false`。随后独立静态检查其唯一 JSON：`devices` 只有一项，键和条目的 `uuid` 均等于请求 Device，Symbol 属性精确对应；同档 `.elibu` 没有 `DEVICE` 段，不能把该文件当作一个裸 Device 源段解析。

其余7份文件调用成功回执在 ignored `local/g0-runtime/remaining-device-files-20261207/read-summary.json`，SHA-256 为 `f5556c973ae0f36b8d3b8880cb4c9f36284e0f5f5e6619d801d8513072b38b0b`。该读取批次只取得文件；其后另有全8份独立诊断，版本化语义验证器仍未集成。类型化归档解析器与新比较链尚未实现，留给下一里程碑；不能将8/8文件返回改写为 `LIB_Device.get` 恢复、owner 已认证、通用 Pin→Pad 映射已知或 G0 PASS。原 getter 与完整比较的失败回执原样保留。

八份文件现已登记到统一 inventory：ignored `local/g0-runtime/device-file-eight-0db8394c9a2a493fbe738a98e9a2a5da/inventory.json`，SHA-256 `4e97fd14f55c5ae812e002b98f66098e9f8010e09e688d56780db36e95e65daa`。8/8均为本目标官方文件 API 返回的 `.elibz2`，大小范围6,287–10,670字节，读取前后19个原生文件 manifest 不变。首份 ZIP 有两个 entry：`device2.json` 的 `devices` 容纳 Device 元数据，`.elibu` 含 Symbol/Footprint 而没有 `DEVICE` DOCHEAD。inventory 明确 `file_identity_validation=pending`、owner 和 generic Pin→Pad map 为 unknown，并保留原 getter 失败。随后全8份独立诊断已检查精确UUID、路径、Symbol引用匹配，symbols/footprints各single精确默认引用，docType2/4路径与当前工程相等，3默认/5显式override保持原样。诊断回执SHA-256 `64d209615c34181b51020be79b1a1d793da3d326317783681ac9f3d5d488eb50`（同目录 `index-diagnostic.json`）；该检查尚未集成版本化生产验证器或新比较链。

另一次接续使用了已经关闭的旧会话，身份检查以 `native_reopen_session_path_not_confirmed` 拒绝；停止阶段是 `finish_recorded_open`，没有调用保存动作。失败记录保留在 ignored `local/g0-runtime/native-save-continuation-20261207/`，不把该失败当成未知保存，也不重复已确认的保存调用。

### Source 与磁盘文档段比较

已接入固定动作 `capture_document_source_bytes`，对目标焦点 PCB 与原理图页执行只读 Source 捕获，再与登记原生项目中对应文档段作字节/记录比较。差异摘要在 ignored `local/g0-runtime/native-save-reopen-20261207/source-disk-difference.json`，SHA-256 为 `471a0c7983a078c8a50b9314d430ba2e84a70199d156d457c64d4894647131b4`。该比较明确报告 live Source 与 native disk document section 不等价：PCB 磁盘侧有 `META` 与 60 条 `LAYER` 记录，live 侧有 89 条 `LAYER` 和 20 条 `RULE_SELECTOR`；原理图页磁盘侧有 `META` 与 121 条 `ELE_PLACEHOLDER`，live 侧没有这些记录。文档段行数分别为 PCB 320/365、page 690/568（磁盘/live）。

这说明 Source API 的实时对象视图和本地 V3 原生记录流不能直接当作同一序列化结果；差异本身没有证明某一侧损坏，也不能通过忽略记录或调整计数来消除。比较器使用各自有定义的观察面；要声称完整文件/文档等价，仍需解释类型、数量和字段投影差异。此项为只读本地字节比较，不是 G0 完整 PASS。

### 软件合同测试

- 严格比较输入与身份门槛的 Python 定向检查：41 项运行，40 通过、1 项因当前 Windows symlink 权限限制 skip；真实 EDA 调用数为0。
- 最新运行层 Python 定向合同78/78通过，回执 SHA-256 `9c5e1966b0df0f444780265c22afffb5e8b5771f09ba3f887f99703e2aa2ba4f`。范围包括 Source/Device 文件动作参数、输入大小/SHA、恢复与未知结果围栏；没有 EDA 调用。
- 最新六份 Node 合同235/235通过，回执 SHA-256 `81c9585601ce68224b8b3fc25f4fd0f0c04b6b6d63636bc5b46ec7c4b2c34971`，包含 Device 文件、Source 捕获、固定动作、归档传输、保存和 ready 合同。CI 已纳入这六份测试；通过只代表合成 API 合同。
- 更早的全量 Python 批次运行134项，133通过、1项skip；这不是最新78项运行层变更后的全量复测，不将两批数字相加。
- 打包/迁移检查已覆盖26个固定动作、25个运行层 action和19项迁移记录，wheel 在独立环境安装后的动作哈希核验通过。其结果不证明 EDA 业务或归档语义解析通过。
- 旧项目隔离审查：269 个 Python 定向用例为263通过、6个缺失 ignored 输入报错；旧固定动作 JS 184 项通过。此项是审查证据，不是新仓库整套 CI 或 EDA 验收。
- 较早四份 JavaScript 合同测试的163项通过结果保存在工具执行历史；原始 stdout/stderr 与执行时输入哈希链没有保留。后补审查汇总为 ignored `local/g0-actions-review/ee0620c743ae4c8d92085d63f79aa97e/review-summary.json`，SHA-256 为 `17a996cc4384458a1075a6584512ba538e546962bf23843841113ad50ce06038`；它明确不是原始测试日志，也没有为制作汇总而重跑。当前文件静态读回不能冒充当次执行时的文件绑定。

## 判定缺口与下一步

当前已建立精确云目标的登记原生副本，原生保存、独立打开及其后重新采集均有分项证据；既有完整比较明确失败于库绑定。后续官方 Device 文件读取8/8成功，但完整归档语义及新比较尚未实现；实时 Source 与磁盘文档段的类型/数量差异也尚未解释。最初用户归档与包含历史 G0 Board 的云目标不是同一输入，必须继续保留真实导出归档哈希和目标身份链；不能换回早期归档后只按计数认定为同一工程。当前缺口包括完整 Device 归档解析、generic Pin→Pad crosswalk 未知、新比较链以及 Source/disk 文档段差异的解释。

后续必须在该副本及当前 Pro 4.1.126 完成：

1. 下一里程碑实现并验证类型化 Device 归档解析器，核验全部8份文件的元数据身份、属性与关联，并建立新比较链；保留原 getter 失败，generic Pin→Pad crosswalk 继续标为 unknown，除非获得并验证专属数据。
2. 解释 Source/disk 的 PCB 与 page 类型、数量差异，建立明确投影/完整性判断；不假定实时 Source 与原生日志等价。
3. 在已确认独立打开的会话中，使用最终哈希固定动作重采完整 SCH/PCB/native netlist、实例身份、物理 Pad、Pin、Net 和 NC，并令完整库绑定比较通过。
4. 将新比较绑定到已核验保存前后 manifest 与独立重开确认；若后续写入或文件变化，重新建立对应保存/重开证据，不重放未知结果。
5. 保留固定动作参数与哈希、业务返回、错误/终态、输入和结果摘要；未知写结果先恢复验证，不自动重放。

DRC、ratline、铜几何连通、制造输出、CAM/DFM 与功能测试是独立证据。当前没有本次迁移目标的 fresh DRC 或制造输出结论；即使 G0 声明级 save/reopen 门槛通过，也不能将它们合并声称“整板制造/功能验收通过”。

在以上当前版本、真实隔离工程、独立重开和完整比较全部通过之前，本报告保持 **CONDITIONAL PASS**；若候选工程数据、身份或约束不符合要求，则如实记录 **FAIL**。不降低任何原始门槛。
