# 嘉立创 EDA Pro CLI、MCP 与工程格式研究

研究批次：2026-12-07；本机嘉立创 EDA Pro **4.1.126** / CLI **4.1.126.e878aa07**。主要依据为[官方 AI CLI 指南](https://prodocs.lceda.cn/docs/cli-for-ai.md)、[可访问的国际版同源指南](https://prodocs.easyeda.com/docs/cli-for-ai.md)、[人类 CLI 指南](https://prodocs.easyeda.com/en/api/guide/cli.html)和本机 `--help`/`doc api`/`doc format`。原始正文和响应只存 ignored `local/research/`，可公开的来源元数据在 [source-index.json](source-index.json)。

## 结论

CLI 是客户端自带的 EDA 会话入口，适合 G0 迁移回归；浏览器编辑器没有同一套 session/bridge。当前已确认只读文档通道和接口签名，但这不等于真实迁移工程已经保存、重开或通过 DRC。CLI 顶层 `ok`、API 业务返回、异步终态、磁盘文件和独立会话读回需要分别验证。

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

## MCP与备用Gateway

安装端 `--mcp --help` 说明 stdio 与 stateless HTTP；HTTP 默认绑定127.0.0.1、端口3030，可配置token/CORS。MCP只定义工具调用协议，不赋予PCB模型语义校验；本项目不把连通服务器作为工程通过。没有启动官方MCP server或改变全局配置。

官方 [Run API Gateway](https://github.com/easyeda/eext-run-api-gateway) 是浏览器/旧版的备用；旧快照版本1.0.9、Apache-2.0、engines.eda `~3.2.0`，借助HTTP/WS Bridge发现49620–49629端口。该manifest不证明兼容所有4.1.126 API。官方 [easyeda-api-skill](https://github.com/easyeda/easyeda-api-skill) 的源码/指南可供研究，但本批LICENSE路径404且未确认统一授权，未复制其实现进执行包。

## G0最小真实回归流程

1. doctor和精确版本、会话身份、隔离副本完整manifest；不关闭已有用户窗口。
2. 打开精确Board关联的SCH与PCB，等待对应tree/tab/canvas barrier；捕获原生网表、全物理Pad、显式NC和库/实例身份。
3. 独立比较14器件、84逻辑Pin、96物理Pad、19Net、8NC，并保留同号Pad的全部物理实例。
4. 原生save返回确认；核验磁盘与数据完整性，不重放未知save/import。
5. 独立新会话从精确原生路径/工程身份重新打开，重复完整比较；把新session与保存前session区分。
6. 单独记录DRC、ratline、导出、制造和功能范围；未测试项保持unknown，不能拿文档或旧4.1.100结果替代。

## 置信度

对本机帮助、类/方法查询和官方CLI执行语义：**高**；对未执行的真实设计行为：**低**。对国内外指南一致性：**中**，中文站本批TLS失败，国际同源文档可达且内容更近期，可能与国内客户端能力存在差异，安装端结果优先。
