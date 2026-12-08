# G0 迁移验收报告

验收基线日期：2026-12-08。目标为 Pro 4.1.126 上的新仓库隔离工程。私有工程原始标识、完整网表和逐对象回执只存 ignored `local/`。

## 判定

**PASS — Pro 4.1.126 的工程 G0 核心验收通过。** 新 `/2` 真实采集的完整比较为 PASS，联合验收独立复核来源链、14/84/96/19/8、实例身份、原始保存、旧任务会话关闭、新独立会话打开/readiness，以及19个原生文件的清单、大小与SHA一致性。此前 getter 和完整比较失败作为历史证据保留。

本判定限于本目标的声明一致、实例身份、保存、独立重开与磁盘完整性，不包含铜几何连通、fresh DRC、制造、硬件功能或赛事资格。G0 已正式关闭并冻结，G1 已在独立分支 `codex/g1-native-plugin` 开始；G1 的未完成门槛见[G1 验收台账](g1-acceptance-report.md)。

## 核心门槛

| 验收项 | 要求 | 历史旧仓库 Pro 4.1.100 | 新仓库 Pro 4.1.126 |
|---|---|---|---|
| 真实器件 | 14 个，工程对象身份可追溯 | 历史 G0 报告中通过 | **PASS**：新 `/2` 捕获和联合重算均为14，实例身份通过，无缺失/额外器件 |
| 逻辑 Pin | 84 个，逐器件/Pin/Net 比较 | 历史 G0 报告中通过 | **PASS**：目标14器件对应84逻辑Pin，逐项声明比较通过；页面其他Pin不计入目标板 |
| 物理 Pad | 96 个，每个物理实例单独计数并验证 | 历史 G0 报告中通过，重复 Pin 编号保留 | **PASS**：96个物理Pad逐实例核验，原生网表与实时Pad声明一致 |
| 网络 | 19 个声明网络，保持 SCH/PCB 一致 | 历史 G0 报告中通过 | **PASS**：19个网络，逐Pin/Pad声明比较通过 |
| 显式 NC | 8 个，须为原生明确事实 | 历史 G0 报告中通过 | **PASS**：8个原生显式NC，完整比较无未解释NC |
| 完整一致性 | SCH/PCB native、实时组件/Pad/Pin/NC、实例身份比较无差异 | 历史同次 capture 比较通过 | **PASS**：新 `/2` 完整比较通过；Device文件索引路线独立验证8精确组合，3默认/5显式覆盖，原getter失败保留 |
| 原生保存 | 当前副本 save 有确认、落盘可读 | 历史 G0 报告中通过 | **PASS**：联合核验原始save业务返回及保存前后19文件清单/大小/SHA一致 |
| 独立会话重开 | 新 session 从原生路径重新打开并再次读取/比较 | 历史 G0 报告中通过 | **PASS**：联合核验旧会话关闭、新旧会话不同、精确原生路径、ready与重开后完整 `/2` 比较 |
| 完整性和恢复 | 保存前后文件与数据一致；未知结果不得重放 | 历史报告保留其适用范围 | **PASS**：联合重算声明与来源链，当前全部19文件不变；采集和联合核验没有新增设计写入。过期旧会话恢复拒绝及历史失败保留 |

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

### 已确认保存与保存后的独立打开：原始证据和早期失败

ignored `local/g0-runtime/native-save-reopen-20261207/native-save-confirmed.json` 保存了固定保存动作的 `ok=true`、`status=pcb_save_returned_true` 以及 `native_save_returned=true`。回执 SHA-256 为 `ea9b349d46c72ef0d84b830a2c8463cd3ce87576006b808cf8586501db8aa6a6`。画布源仅允许的 DOCHEAD 标量值发生变化，其他源字节比较通过；运行层另行确认保存前后 19 个磁盘文件的清单、大小与 SHA-256 完全一致。`save()` 返回值和磁盘核验是两条分别记录的证据。

保存后的新独立 CLI 会话已打开精确原生路径。最新确认回执 `local/g0-runtime/native-save-reopen-20261207/independent-reopen-confirmed.json` 的 SHA-256 为 `3c52a7bc4021ac22d7837aab2df0e9de11615443169a63826319c92d6d9c931f`，记录 `independent_reopen_confirmed`：精确路径、原生 manifest、19 个文件、project ready、旧会话已关闭、project tree 观察和 pending-open 恢复均通过。更早的 `reopened-owned-session.json` 是过程回执，当前独立重开结论以这份确认回执为准。确认重开证明文件和会话链路成立，不能代替重开后的完整 SCH/PCB/库绑定比较。

随后在这个保存后独立打开的会话中，以修复重复 Pad ID 矛盾观测问题后的动作执行了新的只读捕获。所有读取动作成功返回，但 runner 在 `g0_exact_library_item_not_resolved` 停止。诊断比较直接使用真实失败的库解析结果，没有把 Device 结果改为成功，结果为 `fail`、`identity_verified=true`、14/84/96/19/8。缺失/额外器件、缺失/额外 Pad、网络差异、原生网表与物理 Pad 网络差异、无法解释的 NC 均为零；`footprint_binding_anomalies=14`，8 组 Device 成功数为零，查询错误共 24 次。这里的 FAIL 指完整比较，不能用其余分项通过掩盖。

本批汇总位于 ignored `local/g0-runtime/saved-reopened-g0-capture-20261207/diagnostic-summary.json`，SHA-256 为 `0dcb063bf41ea422458b7ef1ddcb903fb3006b875ed4f6497bbee44d93f686c3`；runner 失败回执 SHA-256 为 `7f95870f7e5e939869f9641df8174f1a6fbd0626bf4acacd4ec858661d97bcee`。只读捕获没有设计写入，证据支持保存后的独立会话重新读到了上述声明和实物 Pad 计数，不支持 G0 完整通过。

### 官方 Device 文件读取：从8/8文件到早期独立诊断

固定只读动作 `inspect_device_file` 经官方 `SYS_FileManager.getDeviceFileByDeviceUuid` 已对目标8组精确 Device 全部取得文件。第一轮因焦点不符在 `focus_before` 拒绝，文件 API 没有分派；随后通过固定 `open_project_pcb` 聚焦精确 PCB，再进行只读文件调用成功。这不是对未知设计写入的重放。

首份回执在 ignored `local/g0-runtime/device-file-probe-20261207-r2/probe-summary.json`，SHA-256 为 `3419652ab865969f033e73dfabf247493c8c3beb7bba7529a819d4c306b73c5d`。返回6,359字节 ZIP；传输回执明确 `device_identity_parsed=false`、`lib_device_get_succeeded=false`。随后独立静态检查其唯一 JSON：`devices` 只有一项，键和条目的 `uuid` 均等于请求 Device，Symbol 属性精确对应；同档 `.elibu` 没有 `DEVICE` 段，不能把该文件当作一个裸 Device 源段解析。

其余7份文件调用成功回执在 ignored `local/g0-runtime/remaining-device-files-20261207/read-summary.json`，SHA-256 为 `f5556c973ae0f36b8d3b8880cb4c9f36284e0f5f5e6619d801d8513072b38b0b`。该读取批次只取得文件；其后另有全8份独立诊断，当时版本化验证器尚未集成。该批8/8文件返回本身不证明 `LIB_Device.get` 恢复、owner 已认证、通用 Pin→Pad 映射已知或 G0 PASS；后续新 `/2` 路线的独立完整验收见下一节，原 getter 与旧完整比较失败不改写。

八份文件登记到统一 inventory：ignored `local/g0-runtime/device-file-eight-0db8394c9a2a493fbe738a98e9a2a5da/inventory.json`，SHA-256 `4e97fd14f55c5ae812e002b98f66098e9f8010e09e688d56780db36e95e65daa`。8/8均为本目标官方文件 API 返回的 `.elibz2`，大小范围6,287–10,670字节，读取前后19个原生文件 manifest 不变。首份 ZIP 有两个 entry：`device2.json` 的 `devices` 容纳 Device 元数据，`.elibu` 含 Symbol/Footprint 而没有 `DEVICE` DOCHEAD。inventory 在生成时明确 `file_identity_validation=pending`、owner 和 generic Pin→Pad map 为 unknown，并保留原 getter 失败。随后全8份独立诊断检查精确UUID、路径、Symbol引用匹配，symbols/footprints各single精确默认引用，docType2/4路径与当前工程相等，3默认/5显式override保持原样。诊断回执SHA-256 `64d209615c34181b51020be79b1a1d793da3d326317783681ac9f3d5d488eb50`（同目录 `index-diagnostic.json`）；它属于当时的独立诊断，不因后续验收通过而改写为生产验证器回执。

另一次接续使用了已经关闭的旧会话，身份检查以 `native_reopen_session_path_not_confirmed` 拒绝；停止阶段是 `finish_recorded_open`，没有调用保存动作。失败记录保留在 ignored `local/g0-runtime/native-save-continuation-20261207/`，不把该失败当成未知保存，也不重复已确认的保存调用。

### 最终 `/2` 真实采集与联合验收：PASS

最终固定动作在保存后独立重开的目标会话执行新的只读捕获，生成 `pcb-agent-g0-capture/2`。文件路线显式采用 `device-file-index/1`：验证器重新读取原始库观察、每份文件动作和归档，校验目标与工程选择器、原始Base64/字节/SHA、唯一 `device2.json` 的精确身份和关联，并产生绑定全部六类输入摘要的类型化证明。完整比较与联合重算均得到14器件、84逻辑Pin、96物理Pad、19网络、8显式NC，实例身份及声明一致性通过。

8个精确Device/选定Footprint组合核验通过，其中3个使用默认Footprint、5个有原理图实例显式覆盖。默认与所选封装分别保留；`.elibu` 只保留字节/摘要并视为opaque，不重放库日志。原getter的8组失败、24次Error没有改为成功；库owner和通用Pin→Pad映射仍为unknown。本次按真实目标逐个物理Pad和原理图声明核验，不声称通用库映射能力已完成。

最终采集回执位于 ignored `local/g0-runtime/device-file-final-6462b4bb2ee1458eb5c7f4500a71aa02/liveg0-receipt.json`，`status=pass`、`comparison_status=pass`、`identity_verified=true`、`source_chain_verified=true`，无几何修改或设计写入。它明确 `native_save_verified=false`、`independent_reopen_verified=false`，因为采集runner本身没有执行保存或重开；这些标志保持原样，不用单一比较结果替代持久化验收。

同目录 `joint-verification/g0-final-acceptance.json`（18,075字节，schema `pcb-agent-g0-joint-acceptance/1`）报告 `status=PASS`。该联合核验重新读取并验证原始save、旧会话close、新会话open、readiness和当前19文件manifest，确认新旧会话不同、精确原生路径匹配、全部文件清单/大小/SHA不变，且重新计算最终payload的数量、实例身份和来源链。联合回执中的save/reopen均为true；采集及核验期间新增设计写入为0。真实执行由主执行链现场观察与原始回执支撑；哈希链不宣称密码学执行认证。

联合审查对55项引用逐一核对文件大小与SHA，正式确认PASS且没有阻断项。核验脚本SHA-256为 `cadc257379844e633d24dd3388d551523e3180e77ecc0f1efd33e8d56c73f9fa`；脚本执行与回执核对是可追溯验收证据，不将本机哈希包装为远程或密码学执行证明。

| 最终证据 | SHA-256 |
|---|---|
| 真实采集回执 `liveg0-receipt.json` | `702c2c6913a161d7e694053ca4df76c0ee27daeaa91e443d9481e8dc5d4119ac` |
| 最终规范化输入 | `b2535754056f74ca76cd00a1f41772454a68f95ef0e0b8d0250facaa299c3bd9` |
| 完整比较结果 | `cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d` |
| 联合验收 `g0-final-acceptance.json` | `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e` |

### Source 与磁盘文档段比较

已接入固定动作 `capture_document_source_bytes`，对目标焦点 PCB 与原理图页执行只读 Source 捕获，再与登记原生项目中对应文档段作字节/记录比较。差异摘要在 ignored `local/g0-runtime/native-save-reopen-20261207/source-disk-difference.json`，SHA-256 为 `471a0c7983a078c8a50b9314d430ba2e84a70199d156d457c64d4894647131b4`。该比较明确报告 live Source 与 native disk document section 不等价：PCB 磁盘侧有 `META` 与 60 条 `LAYER` 记录，live 侧有 89 条 `LAYER` 和 20 条 `RULE_SELECTOR`；原理图页磁盘侧有 `META` 与 121 条 `ELE_PLACEHOLDER`，live 侧没有这些记录。文档段行数分别为 PCB 320/365、page 690/568（磁盘/live）。

这说明 Source API 的实时对象视图和本地 V3 原生记录流不能直接当作同一序列化结果；差异本身没有证明某一侧损坏，也不能通过忽略记录或调整计数来消除。比较器使用各自有定义的观察面；要声称完整文件/文档等价，仍需解释类型、数量和字段投影差异。联合验收明确 `source_disk_full_serialization_equivalent=false`；工程G0核验范围是声明一致和全部19个磁盘文件完整性，没有把实时Source与磁盘原生日志等价新增为门槛，也没有宣称它已经成立。该已知差异继续保留。

### 软件合同测试

- 最终本地软件预检运行Python172项，171通过、1项当前环境限制skip；六份Node合同235/235通过，三个README案例退出码为0/1/1，wheel隔离安装后的26个固定动作与25个运行层action哈希核验通过。预检回执位于 ignored `local/devops-preflight/milestone2-20261207T184357Z-4fd844dd6e/preflight-summary.json`，SHA-256 `ed6f464e1778cf7e9f0be29a84471a3e3f3dc491862e263afb887faa71c7096d`；EDA调用为0，不替代上述真实工程回执。
- 严格比较输入与身份门槛的 Python 定向检查：41 项运行，40 通过、1 项因当前 Windows symlink 权限限制 skip；真实 EDA 调用数为0。
- 较早运行层 Python 定向合同78/78通过，回执 SHA-256 `9c5e1966b0df0f444780265c22afffb5e8b5771f09ba3f887f99703e2aa2ba4f`。范围包括 Source/Device 文件动作参数、输入大小/SHA、恢复与未知结果围栏；没有 EDA 调用。
- 较早六份 Node 合同235/235通过，回执 SHA-256 `81c9585601ce68224b8b3fc25f4fd0f0c04b6b6d63636bc5b46ec7c4b2c34971`，包含 Device 文件、Source 捕获、固定动作、归档传输、保存和 ready 合同。CI 已纳入这六份测试；通过只代表合成 API 合同。
- 更早的全量 Python 批次运行134项，133通过、1项skip；原批次结果保留，不与最终172项或定向批次相加。
- 打包/迁移检查已覆盖26个固定动作、25个运行层 action和19项迁移记录，wheel 在独立环境安装后的动作哈希核验通过。其结果不证明 EDA 业务或归档语义解析通过。
- 旧项目隔离审查：269 个 Python 定向用例为263通过、6个缺失 ignored 输入报错；旧固定动作 JS 184 项通过。此项是审查证据，不是新仓库整套 CI 或 EDA 验收。
- 较早四份 JavaScript 合同测试的163项通过结果保存在工具执行历史；原始 stdout/stderr 与执行时输入哈希链没有保留。后补审查汇总为 ignored `local/g0-actions-review/ee0620c743ae4c8d92085d63f79aa97e/review-summary.json`，SHA-256 为 `17a996cc4384458a1075a6584512ba538e546962bf23843841113ad50ce06038`；它明确不是原始测试日志，也没有为制作汇总而重跑。当前文件静态读回不能冒充当次执行时的文件绑定。

首提交 `046f6fa` 的Ubuntu CI通过，Windows unit因8.3路径夹具失败；夹具已修复，旧失败保留。第二里程碑 `f55fa9e25ece734f65928a91df53072936e2814e` 的 workflow_dispatch run `47902305146` attempt 1 两平台 SUCCESS：Windows Python172/172、Node235/235；Ubuntu Python169通过、3项Windows专属8.3测试skip、Node235/235。该 run 的历史回执 SHA-256 为 `73c09c04a4bdbe7abfe366279a3e285f676479b2ad608a3cfd47236e140b0347`。最终冻结提交 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06` 的 push run [47910697464](https://github.com/hajimi1214/PCB-Agent/actions/runs/47910697464) 两平台 SUCCESS，且按原始 CI 日志确认：Windows Python172全部通过、Ubuntu Python169通过并skip3项 Windows 专属测试、两平台 Node 各235项通过；wheel独立安装/动作哈希、3案例、公开内容和历史扫描步骤均成功。原始日志位于 ignored `local/devops-preflight/ci-closing-3bdd1a2-20261207T202349Z/`；终端汇总 SHA-256 `f0a3c19e96061ab560ef4aaf2162630be7333dafbffd920bb47735a9e72290a0`。先前把 Ubuntu skip 数写成0项的摘要有误，以原始日志为准。

同 SHA 旧run `47900777368` 为 GitHub 内部 startup_failure（jobs=[]），不是测试失败；原run rerun HTTP403且不存在attempt 2。GitHub Actions事故 `https://stspg.io/cnznxb68y8n8` 于19:29:21Z创建、19:32:19Z更新为队列/执行延迟调查，历史回执保留。

任务自有 headless 会话清理回执 `local/g0-runtime/g0-task-session-cleanup-28d1d790e8f84d5f8e8160090104964b/cleanup-confirmed.json`（SHA-256 `5cefe29b90f443ceda6df54334afa11c033e95759cf46c83fc120077de83699e`）确认只关闭1个任务会话、0个用户会话，设计几何未改变，19个原生文件manifest不变。

## 已知边界与交付下一步

工程G0核心门槛已由最终真实采集和联合验收满足，历史库绑定FAIL并未删除；新证据通过显式文件索引路线解决本目标的关联核验。最初用户归档与包含历史G0 Board的云目标不是同一输入，真实导出归档、目标和原生副本的哈希链继续保留，不能换回早期归档后只按计数认定为同一工程。

1. 完成最终文档与公开内容扫描，将代码、清单和证据摘要形成精确提交，推送新仓库并回读远端；私有工程、对象身份、会话和完整文件清单不进入tracked内容。
2. 验证新提交Windows/Ubuntu CI，分别记录本地预检、远端CI和真实工程验收，不将任一结果代替另一项。
3. 保持联合验收与最终输入、比较和19文件清单的绑定。后续修改工程或文件后，重新建立适用的保存、重开和完整比较证据；未知写结果不重放。
4. 保留owner/通用Pin→Pad unknown、`.elibu` opaque及Source/disk不等价的适用范围。这些能力没有被本目标的声明比较推广为通用已实现功能。

DRC、ratline、铜几何连通、制造输出、CAM/DFM、功能测试和赛事资格是独立范围，当前保持unknown。它们不是本阶段G0声明迁移的退出门槛；工程G0 PASS不能合并为“整板制造/功能验收通过”或“已具备赛事资格”。

本报告最终工程判定为 **PASS**，范围和已知限制如上。G0 已由冻结提交 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06`、标签 `g0-frozen-2026-12-08` 和最终 push CI run `47910697464` 完成收尾。其后 G1 经用户明确授权，在 `codex/g1-native-plugin` 分支启动；G1 总体验收仍未完成，状态见[G1 台账](g1-acceptance-report.md)。
