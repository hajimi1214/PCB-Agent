# 嘉立创 EDA Pro CLI、MCP 与工程格式研究

研究批次：2026-12-07；分项证据更新：2026-12-08。本机嘉立创 EDA Pro **4.1.126** / CLI **4.1.126.e878aa07**。主要依据为[官方 AI CLI 指南](https://prodocs.lceda.cn/docs/cli-for-ai.md)、[可访问的国际版同源指南](https://prodocs.easyeda.com/docs/cli-for-ai.md)、[人类 CLI 指南](https://prodocs.easyeda.com/en/api/guide/cli.html)和本机 `--help`/`doc api`/`doc format`。原始正文和响应只存 ignored `local/research/`，可公开的来源元数据在 [source-index.json](source-index.json)。

## 结论

CLI 是客户端自带的 EDA 会话入口，适合 G0 迁移回归；浏览器编辑器没有同一套 session/bridge。本研究批次确认了只读文档通道和接口签名；主执行链后续已取得精确目标的 6,482,920 字节工程导出、19 文件本地原生导入、保存及独立重开证据。第二里程碑文件`/2`路线的真实完整比较与联合完整性通过，G0工程PASS，原getter失败保留。CLI顶层`ok`、API业务返回、异步终态、磁盘文件和独立会话读回分别验证；这些证据不包含fresh DRC、铜连通或制造通过结论。

## 本机实际调用范围

|查询批次|实际结果|回执位置（ignored）|
|---|---|---|
|既有 `doctor`、`session list`|connected/versionMatch/resultChannel 均 true；当时会话2个，没有创建/关闭|`local/runtime/`、`local/research/cli-4.1.126/sessions.json`|
|既有类/格式13项、方法19项|32个文档查询 `ok=true`；一项错误大小写另留失败|`local/research/cli-4.1.126/query-manifest.json`、`method-query-manifest.json`|
|本批类查询28项|24项成功、4项 Source/PCB Source 查询失败；不是工程业务调用|`local/research/official-research-20261207/api-4.1.126/class-query-manifest.json`|
|本批精确方法查询16项|16项 `ok=true`；包括 project/tab readiness、叠层、fresh DRC、铺铜、库源码、Source add/no-connect、文件保存|同目录 `method-query-manifest.json`|
|本批FileSystem精确方法查询8项|7项 `ok=true`；1项错误类下的dialog方法查询失败并明确保留|同目录 `filesystem-query-manifest.json`|
|`--help`、`invoke --help`、`format validate --help`、`--mcp --help`|退出码均0，stdout分别3717、1769、1613、536字节，为纯文本|同目录 `help-manifest.json`|

本批没有 invoke、项目导入、设计写入、路由、DRC执行、保存或会话关闭。类/方法查到只表示安装端参考可读；最终 G0 工程证据由独立验收报告记录，不能根据此页补写 PASS。

当前公共 `pcb-agent` CLI 仍提供诊断、文档查询与离线比较；内部 `FixedRuntime` 已有固定设计观察、分块归档传输与导入、受限保存、任务会话管理和登记原生副本独立重开。它们经动作 SHA、参数白名单、精确目标、副本登记和持久化围栏约束，不开放 raw JS/eval。当前实现和后续真实业务回执与上表原研究批次分开，详见 [架构](../architecture.md) 和 [G0 验收报告](../g0-acceptance-report.md)。

## 会话和命令合同

- `lceda-pro` 与 `easyeda-pro` 分别是国内/国际客户端的可执行程序名；不互换账户、数据根或工程身份。客户端 V4.1.60+ 文档声明内置 CLI/MCP，实际以安装端帮助头为准。
- 一个编辑器窗口对应一个 session。`open --path` 支持原生 `.eprj/.eprj2/.eprj3/.elib`；`open --headless true` 建立隐藏渲染窗口；不传 path 打开空编辑器。`.epro2` 是归档，不能改扩展名冒充原生索引。
- 每次设计调用必须绑定精确 session，随后核对 project/Board/SCH/PCB/page 当前身份；只凭列表中的标题不够。`doctor ok=true` 且 connected=false 仍是未连接。
- 当前 `session close` 帮助明确：可以关闭用户打开的窗口，也可能丢未保存内容；项目纪律只允许清理任务自建会话，不能把“CLI 能关闭”解释成授权。
- `mode switch` 是**全局**、立即且持久化的运行模式变更；离线/半离线可切，在线不可切出/切入。所有窗口都会改变，不作为普通迁移自动修复步骤。
- `doc api` 渐进披露 surface/class/method，`doc format` 渐进查询格式；`doc external --session` 用于扩展注入接口。没有 method 签名的 Source 类保持 unknown/alpha。

## 执行、封套与错误

`invoke` 默认扩展命名空间为 `eda`，可用 `--code-file` 传入固定源文件，参数为 JSON object；安装端帮助规定非对象 args 会拒绝。Windows 命令行约32KB限制在 CLI 启动前触发，应避免把长 action 放到 `--code`；`code-file` 更易审查和哈希绑定。本项目不会因为官方具备脚本执行能力而开放 raw JS/eval。

安装端 `invoke --help` 明确 `--timeout` 为1–86400000ms、默认60000；**超时只停止 CLI 等待，编辑器代码仍可能继续执行，晚结果被丢弃**。因此不能把 timeout 当回滚、取消或“没执行”，不能自动重放 import/modify/save。保存 attempt、写前 manifest、固定 action SHA 和目标身份，再只读恢复状态。

当前安装端帮助没有 `--args-file`，不能照设想传大参数文件；`--args`只承诺JSON对象。`--code-file`避免操作系统命令行长度限制，但帮助未声明脚本体无限大，也不保证跨invoke共享globalThis或持久化状态。任何固定分块数据传输都属于需要另行真实测试和有界状态机的适配工作，不能因JavaScript语法可写就视为官方已支持。

主执行链在4.1.126进一步实测：将固定归档转为native File构造脚本，经 `--code-file` 分派前被 `CODE_TOO_LARGE` 拒绝，错误明确脚本上限1048576字节；尚未运行File构造或调用导入。它不同于Windows约32KB命令行上限，改用code-file不能绕过该CLI自身限制。失败回执SHA `4507da5302376cb016e54725c2136fda245f1c22ab1ff049d04b8ee60e8367e5`，原件仅存ignored `local/g0-runtime/native-file-import/`。

后续固定分块路线已经在本目标实测：在线 GUI 导出的 6,482,920 字节归档经块 SHA、偏移及全档 SHA 核对传递，在登记目录返回 `local_project_imported`、`local_only=true`、`cloud_upload=false`，原生清单共 19 文件。该路径有持久化 attempt、围栏和未知结果不自动重放门槛；它没有取消单脚本上限，也不改写前述失败。证据位于 ignored `local/g0-runtime/chunk-archive-download-20261207/` 与 `chunk-native-import-20261207/`，不是本研究批次新增 invoke。

官方通用表称所有命令均 JSON，本机 `--help` 和子命令帮助实际为纯文本；这是正常的帮助输出，不是该客户端不支持 CLI。`OfficialCli.help()` 当前强制 JSON 的包装限制须单独处理。设计动作返回外层 `ok=true` 仅表示代码已运行，`value=false/undefined`、未完成 job 或缺产物都不能通过。`format validate` 还需要检查 `value.ok` 与 summary/problems，不能只检查外层封套。

## 四类 readiness barrier

|屏障|保证的后置条件|不能替代|
|---|---|---|
|`SCH_SourceDocument.waitForPersistReady({projectId,...})`|文件夹工程 Source 数据落盘、pendingDocs空且pendingManifest=false|画布拓扑一致、页签打开|
|`SCH_Document.waitForAllDocsConsistent(...)`|原理图画布/拓扑重建完成|Source磁盘落盘；PCB激活时可能直接返回unavailable|
|`DMT_Project.waitForReady(...)`|工程树加载完成|某个文档就绪或网表一致|
|`DMT_EditorControl.waitForDocumentReady(tabId,...)`|特定标签文档打开完成|保存、DRC、制造或重开验证|

本机精确方法文档已取得，具体参数以各方法 JSON 为准，不能混用网络示例中的对象参数和旧位置参数。Source persistence 在 cloud/non-folder 项目可能返回 notApplicable；这说明该屏障不适用，不等于已验证云端保存或原生磁盘文件。

## 原生自动路由兼容性

旧版本记录和当前国际 AI 指南均提供 job 模型：`startAutoRouting` 立即返回 jobId；轮询 `getAutoJobStatus` 得到 queued/running/completed/canceled/failed、progress/partial/error；`getAutoJobLog` 返回日志/结果。只有真实 completed、非partial、完整飞线分页及随后 fresh DRC/专项规则都核对后，才能描述相应程度的成功。

本批国际 AI 指南新增 `optimization:2`（ULTRA_FAST）示例并明确：该引擎忽略旧的 `RoutingNets/cornerStyle/layers/ignoreNets`，网络范围来自 `engineConfig.classes/skipNets`，无效 layer 字段在 jobId 前报 INVALID_PARAM。旧项目的“显式网络与 SIGNAL 层”合同不能直接套到此引擎；需要选择明确引擎、查询当前 `IPCB_AutoRoutingProps`/engineConfig并重新验证精确路由范围。该指南不是运行证明，G0 回归无需通过改变网络或降低规则去迁就路由器。

## 文件格式与生成路径

官方 V3 是基于日志的键值格式，不能套用标准版 JSON 或V2数组偏移。`.eprj3` 文件夹工程含工程索引、sch/中 `.esch2/.ecfg/.evar`、pcb/中 `.epcb2`、panel/中 `.epan2`；创建工程并不自动创建所有文档。库文档可内嵌 SYMBOL/FOOTPRINT/DEVICE；文件不是“一页一个普通JSON”。

记录用 `outer || payload | LF`，保留 DOCHEAD、type/id/ticket/client、复合ID、内嵌引用和删除记录。最终一致性按ticket与client决定活体记录，不能只取最后一行，也不能把所有历史对象都当活体。`.epro2`归档与 `.eprj3`文件夹是不同结构。

单位按领域区分：SCH API为10mil，PCB API为mil；1mil=0.0254mm。SCH文件角度与API有 `(360-angle)%360` 关系，PCB文件角度同向；各格式字段仍以当前 `doc format` 为准。官网旧格式通用“0.01inch”不能覆盖PCB API的mil合同。board outline要使用对应板框图元/层，不从可见机械层推断制造板框。

当前客户端帮助已有 `format validate --file`，检查完整记录流、结构/JSON、文档头、必填字段、跨原子引用与分组。`--lenient` 会降级缺字段，`--no-schema` 跳过字段检查，两者不能作为降低新生成工程验收标准的捷径。帮助示例存在未列入选项的 `--fail-on-problem`，须按实际执行核对，不能直接复制。

`.eprj3`与客户端双向同步。读盘前等待persist；直写时必须串行化写入所有者，避免编辑器同一文件同时保存造成覆盖；写后读取当前文件哈希、重载、API读回，再独立会话重开。格式验证只检查结构，不证明电气、铜连通或制造。

### 文件访问的实际前置条件

`SYS_FileSystem.getProjectsPaths()`本机文档声明仅半/全离线，须扩展外部交互权限，返回工程根数组；官方CLI指南称它与APP_PROJECT_DIR白名单一致。`readFileFromFileSystem(uri)`要求带完整文件名的绝对路径，失败返回undefined；无必须使用file:///的声明。CLI无头内置eda扩展还须显式 `--ext-uuid eda`。这解决权限检查条件，不能保证白名单以外路径可读。`getEdaPath`只是文档根查询，`getExtensionFile`只是扩展资源文件读取，都不能被解释为动态扩大工程白名单。精确实际路径、失败业务返回和恢复尝试只保存ignored现场。主执行链的固定只读诊断对三种路径形式读文件均返回undefined，其中两种exists=true、一种false，getProjectsPaths返回2个根且getEdaPath成功；这些观察不足以证明undefined的单一根因。该回执SHA `367f557b93b033142976f60fad065acc3e6754520fa8de46b9e4c62e3911c865`，位于ignored `local/g0-runtime/file-reader-diagnostic-r2/file-reader-result.json`。

文件写入按安装端具体方法补充：`saveFileToFileSystem` 的 remarks 明确，只有 CLI `open` 创建且携带会话 id 的 EDA 窗口可凭该身份跳过客户端路径白名单；用户已有窗口不自动获得例外。此例外不证明 `readFileFromFileSystem` 也跳过白名单，更不扩大项目写入授权。该 save 方法同样要求外部交互权限，无头内置 `eda` 须显式 `--ext-uuid eda`；返回 false 可能表示不允许覆盖、路径被拒或目录不存在。必须同时检查业务布尔与实际文件大小、摘要，不能仅看外层 `ok`。安装端方法回执为 ignored `local/g0-runtime/gui-cloud-readonly/SYS_FileSystem-saveFileToFileSystem.json`，SHA-256 `ce1d01a05e795f9023c2e051b9c094a7357ed7a71390074383c8174f18aedcf4`。

## MCP与备用Gateway

安装端 `--mcp --help` 说明 stdio 与 stateless HTTP；HTTP 默认绑定127.0.0.1、端口3030，可配置token/CORS。MCP只定义工具调用协议，不赋予PCB模型语义校验；本项目不把连通服务器作为工程通过。没有启动官方MCP server或改变全局配置。

官方 [Run API Gateway](https://github.com/easyeda/eext-run-api-gateway) 是浏览器/旧版的备用；旧快照版本1.0.9、Apache-2.0、engines.eda `~3.2.0`，借助HTTP/WS Bridge发现49620–49629端口。该manifest不证明兼容所有4.1.126 API。官方 [easyeda-api-skill](https://github.com/easyeda/easyeda-api-skill) 的源码/指南可供研究；原批次该仓库 LICENSE 路径404，统一授权未确认，未复制其实现进执行包。另一仓库 [easyeda-cli-skill](https://github.com/easyeda/easyeda-cli-skill) 已在固定提交 `becfd43ab17d6456d0d42347324ac88e72c54651` 核实 Apache-2.0；两仓库不共用许可证结论，详情见 [CLI Skill 核查](easyeda-cli-skill-review.md)。

## G0最小真实回归流程

1. doctor和精确版本、会话身份、隔离副本完整manifest；不关闭已有用户窗口。
2. 打开精确Board关联的SCH与PCB，等待对应tree/tab/canvas barrier；捕获原生网表、全物理Pad、显式NC和库/实例身份。
3. 独立比较14器件、84逻辑Pin、96物理Pad、19Net、8NC，并保留同号Pad的全部物理实例。
4. 原生save返回确认；核验磁盘与数据完整性，不重放未知save/import。
5. 独立新会话从精确原生路径/工程身份重新打开，重复完整比较；把新session与保存前session区分。
6. 单独记录DRC、ratline、导出、制造和功能范围；未测试项保持unknown，不能拿文档或旧4.1.100结果替代。

本阶段 G0 的核心退出门槛是 14/84/96/19/8、实例身份、SCH/PCB 声明一致、原生保存、独立重开和完整性复比。fresh DRC、ratline、铜几何连通、制造输出、CAM/DFM 与功能测试是独立的后续验收范围，其 unknown 不单独阻断本阶段声明迁移验收，也不允许把 G0 通过描述为整板可制造。第二里程碑的`pcb-agent-g0-capture/2`已完成真实完整比较及保存/重开/完整性联合验收，G0工程为PASS；原getter及早期失败仍保留。

已确认保存回执 SHA-256 为 `ea9b349d46c72ef0d84b830a2c8463cd3ce87576006b808cf8586501db8aa6a6`，独立重开回执 SHA-256 为 `3c52a7bc4021ac22d7837aab2df0e9de11615443169a63826319c92d6d9c931f`；它们分别证明 save 返回与19文件核验、独立会话精确路径/清单/ready/旧会话关闭。重开后的完整比较与实时 Source/磁盘差异仍按 [G0 验收报告](../g0-acceptance-report.md) 单列，不凭保存返回推导全部数据语义等价。

## 置信度

对本机帮助、类/方法查询和官方CLI执行语义：**高**；对后续已有回执的目标导出、导入、保存及独立重开分项：**高，限于该目标与参数**；对后续`/2`完整比较及联合完整性：**高，限于该目标和所述声明范围**；对其他尚未执行的设计写入、路由、DRC与制造行为：**待验证**。对国内外指南一致性：**中**，中文站本批TLS失败，国际同源文档可达且内容更近期，可能与国内客户端能力存在差异，安装端结果优先。上述更新只读既有证据，原研究批次未执行业务调用的事实不变。

## 第二里程碑后续实测更新

主执行链完成了新的`pcb-agent-g0-capture/2`真实采集，14器件/84逻辑Pin/96物理Pad/19网络/8显式NC全部重算符合；8组精确Device文件索引通过，3默认/5显式覆盖分别保留。完整比较结果SHA-256 `cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d`。联合保存/独立重开/19文件完整性回执SHA-256 `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`；全部55项引用的大小与SHA经独立审查。原件在ignored `local/g0-runtime/device-file-final-6462b4bb2ee1458eb5c7f4500a71aa02/`，研究子任务未重跑这些业务操作。

G0工程验收PASS的范围是当前精确目标的声明、实例和保存重开完整性。原Device getter的8组失败/24条Error不变，owner与通用Pin→Pad映射unknown，`.elibu`opaque；Source/磁盘完整记录流不作等价结论。DRC、铜几何、制造、功能和赛事资格仍单列未验证。原“本阶段不进入G1”属于G0历史阶段限制；当前用户已授权进入G1，进度见[G1验收台账](../g1-acceptance-report.md)。G0完整依据见[G0验收报告](../g0-acceptance-report.md)。

## G1 BOM 成本功能能力跟进（2026-12-11）

本机嘉立创 EDA Pro `4.1.126.e878aa07` 的只读 CLI 文档/schema 声明 `LIB_Device.batchSearchDevices(options)` 为 Beta：按关键词批量返回排序后的系统库器件摘要、属性及可用的符号/封装关联；单词 `limit` 范围为 1–10，扩展当前请求前五条。`LIB_Device.getByLcscIds` 可在已知 C 编号时查询器件。`SCH_ManufactureData.getBomFile` 仍为当前原理图页的 Beta 导出接口，不能由单页结果推断多页采购总表。当前版本 API 文档搜索未找到单价、库存或交期 API，因此插件中的成本来源由用户手工提供并记录币种、数量阶梯、来源和更新时间；无价格时保持 unknown。扩展代码已接入候选搜索、候选封装 Pad 定义对照、价格/供货输入、确定性成本方案及 CSV 导出，但这些仅完成软件层实现和相应窄验证，未在真实 EDA 插件宿主运行。本轮只有安装端只读状态、API 文档与类型 schema 查询；未对工程调用器件搜索或 BOM 导出，也未读取/写入工程。
