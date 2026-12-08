# 官方 EasyEDA CLI Skill 核查

核查批次：2026-12-07；分项证据更新：2026-12-08。适用目标：嘉立创 EDA 专业版 **4.1.126**、CLI **4.1.126.e878aa07**。原核查只读取官方仓库和当时已有本机回执，没有执行下载仓库中的脚本、EDA 命令或工程写入；此次更新同样只核对既有回执，后续真实业务结果归属于主执行链。

## 结论

这份官方 Skill 适合作为 CLI 工作流指南，不能替代安装版本的 `--help`、`doc` 与真实业务回执。主执行链后续已完成精确目标的工程导出、分块传输、本地原生导入，并取得原生保存和独立重开分项证据；早期文件读取及整档脚本失败仍保留。第二里程碑随后完成Device文件`/2`新比较，并联合保存、独立重开和19文件完整性获得G0工程PASS；原getter失败保留。这些后续结果不是本核查批次重新执行所得。

- 官方仓库：[easyeda/easyeda-cli-skill](https://github.com/easyeda/easyeda-cli-skill)。本次固定提交 [`becfd43ab17d6456d0d42347324ac88e72c54651`](https://github.com/easyeda/easyeda-cli-skill/tree/becfd43ab17d6456d0d42347324ac88e72c54651)，提交时间 `2026-12-07T09:32:29+08:00`。
- 仓库声明并提供 [Apache-2.0 许可证](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/LICENSE)。该许可证仅说明这份 Skill 的许可，不改变 PCB 迁移来源和新项目的许可状态。
- 宿主现有 `easyeda-cli/SKILL.md` 与这个提交的 Git Blob 文本一致。本次没有重复安装或修改宿主 Skill。
- Git Blob 的 `SKILL.md` SHA-256 为 `c42f6dfa9c7786d5f7bcd47e68a05681a3cd427e77cefd208ff3fce71df843e0`。Windows checkout 使用 CRLF，文件字节 SHA-256 为 `f5e7cab139750f3188e6142e97eef9d55761c46b03360ad2dc28d3d58989c118`；两者仅换行不同。

## 依据

### 官方指南与当前版本证据的关系

| 问题 | 官方 Skill 的具体声明 | 本机 4.1.126 证据及可执行结论 |
| --- | --- | --- |
| 文档优先级 | [SKILL.md:29](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L29)：Skill 可能落后，安装版本 `--help` / `doc api` / `doc format` 优先 | 保留现有逐级查询、版本绑定和业务结果检查；不能因新增 Skill 就把未知能力改为通过。 |
| 会话与模式 | [SKILL.md:145](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L145) 要求 `doctor`、`mode query` 与 `session list`；支持桌面 ONLINE/HALF_OFFLINE/OFFLINE；没有承诺 `open --headless` 一定进入哪种模式 | 已有固定动作回执分别观察到可见用户窗口 `online=true`、CLI headless 窗口 `half_offline=true`。Skill 没有说明这两者为何同时存在。继续逐会话记录运行环境；不能把一次 `mode query` 推广为所有窗口的状态，也不能为了导入擅改全局模式。 |
| 文件读取 `undefined` | Skill 的 [文件系统段落](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L216) 将访问范围概括为项目根目录 | 安装版 `SYS_FileSystem.readFileFromFileSystem` 要求绝对完整文件名，失败返回 `undefined`；无外部交互权限时抛异常。已有探测中 Windows 路径和正斜杠路径均 `exists=true`、读取 `undefined`，`file:///` 为不存在。由此只能确认读取失败，不能断定文件缺失、路径必须使用 URI，或确切的拒绝原因。 |
| 文件写入白名单 | [SKILL.md:224](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L224) 和执行规则要求只写 `getProjectsPaths()` 范围 | 安装版 `saveFileToFileSystem` 的 remarks 更具体：CLI `open` 创建的窗口可凭会话跳过路径白名单。用户窗口不自动获得这个例外。此处 Skill 的概括不足，按安装版本文档和项目授权选择路径，仍需检查返回布尔和落地字节。 |
| 扩展身份 | [SKILL.md:667](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L667) 说明默认 `eda` 身份，不需扩展参数 | 安装版 read/save 方法明确写明：headless 内置 `eda` 扩展需显式 `--ext-uuid eda` 才能通过外部交互权限校验。保留现有显式参数。默认身份不等于该具体权限路径已经通过。 |
| 大脚本限制 | [SKILL.md:660](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L660) 讨论 Windows 约 32 KB 命令行限制，建议 `--code-file`；未记载 1 MiB 源码上限 | 本机已有失败回执为 `CODE_TOO_LARGE`、`code exceeds 1048576 bytes`。`--code-file` 解决命令行长度，不解决该 CLI 源码上限。6,394,554 字节归档的整包 Base64 内联方案未进入编辑器执行，不能算导入失败或工程丢失。 |
| 超时与未知结果 | [SKILL.md:664](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L664) 与安装版 `invoke --help` 一致：超时只停止等待，代码继续运行、迟到结果丢弃 | 持久化 attempt、写入围栏、未知结果不重放应继续保留。扩大 `--timeout` 本身不是恢复未知写入结果的方法。 |
| 导出工程 | 仓库没有 `getProjectFile` 的具体指南 | 本机 `SYS_FileManager.getProjectFile` 返回 `File | undefined`，要求“工程管理 > 下载工程”权限。主执行链已从在线 GUI 的精确目标导出 6,482,920 字节真实归档，并绑定目标身份、大小和摘要。原始较早归档与这份包含历史 G0 Board 的导出不是同一输入，不能互换。 |
| 本地导入 | 仓库没有 `importProjectByProjectFile` 的调用合同 | 本机方法支持 `saveTo` 的离线客户端本地路径形态；返回的本地项目 UUID 是工程文件绝对路径的 SHA-256。后续有界分块路线对该目标返回 `local_project_imported`、`local_only=true`、`cloud_upload=false`，登记原生副本含 19 文件；不推广为任意归档兼容，也不改写早期未派发失败。 |
| 独立会话重开 | [SKILL.md:632](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L632) 与安装版 `open --help` 都列 `.eprj/.eprj2/.eprj3/.elib`，`.eprj3` 双向同步 | `open --path` 是新会话重开的正式入口；`.epro2` 不能改名冒充原生索引。目标保存返回 true，19 文件清单、大小和 SHA 不变；新独立会话已确认精确原生路径、清单、ready 与旧任务会话关闭。早期getter路线完整库比较FAIL保留；后续新`/2`路线完整比较及联合保存重开/完整性已PASS。 |

这些对比同时使用官方指南与已保存的安装版帮助/方法文档；真实行为只归因于主执行链已有回执，不声称本研究代理重跑了 EDA。

### Source API 和同步屏障

[官方 Skill 的同步段落](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L420) 与本机已保存的 `SCH_SourcePrimitiveComponent`、`SCH_SourcePrimitiveWire` 和 `SCH_SourcePin` 类说明一致：Source 写入成功表示进入队列，磁盘持久化和画布读模型更新是两个独立步骤。

| 后续工作 | 应等待的能力 | Skill 声明的最低版本 |
| --- | --- | --- |
| 磁盘读回、关闭、换会话、交付 `.eprj3` | `SCH_SourceDocument.waitForPersistReady`，核对返回业务 `ok` | 4.1.106 |
| 网表、DRC、区域、飞线等读模型 | `SCH_Document.waitForAllDocsConsistent`，且原理图编辑器需激活 | 4.1.118 |
| 项目树读取、项目切换 | `DMT_Project.waitForReady`，显式指定目标项目 | 4.1.79 |
| 打开的画布文档操作 | `DMT_EditorControl.waitForDocumentReady`，使用目标文档或标签 ID | 4.1.79 |

版本号达到门槛仍需先发现方法并核对签名。当前 G0 固定动作主要使用画布读取路径，本研究没有新增 Source 写入。Skill 将 PCB/DMT Source 标为 alpha；当前已安装帮助未公开这些类的可用方法，因此保留画布 API 和 unknown 状态是合理的。

### 对当前实现的建议

1. 保留当前精确身份、固定动作 SHA、双层 `ok` 检查和未知写入拦截，不因 Skill 示例省略这些验收条件。
2. 继续使用已核验的精确云目标导出及其摘要链；原始两 Board 归档不能代替包含历史 G0 目标的工程，不能只按计数选择替代输入。
3. 不把 `readFileFromFileSystem` 的 `undefined` 解释成工程丢失。要定位路径/权限原因，另做单变量只读探测；不能只从 Skill 的根目录概括推断本机行为。
4. 不继续提交超过 1 MiB 的内联归档脚本。当前已实现带块/全档摘要、偏移核对、操作围栏和未知结果不重放的固定分块路线，并在本目标导入成功；Skill 本身没有提供这种协议，成功范围仍按该回执限定。
5. 已确认的保存与独立重开分项保留各自回执；后续`pcb-agent-g0-capture/2`真实完整比较与联合证据已满足G0核心门槛。文件路线继续保留原getter失败、重算原动作与归档；独立索引诊断本身不足以获得G0 PASS。

本仓库的公共 `pcb-agent` CLI 提供诊断、文档查询和离线比较；内部 `FixedRuntime` 已实现固定观察、受限导入、保存及独立重开等入口，具备目标、任务会话、副本登记和操作围栏门槛。不能以公共 CLI 的只读入口推断执行层不存在，也不能将内部能力扩展为任意 JS 或任意路径写入授权。

G0 当前核心验收限于真实目标 14 器件、84 逻辑 Pin、96 物理 Pad、19 网络、8 显式 NC、身份与 SCH/PCB 声明一致、原生保存、独立重开及完整性复比。fresh DRC、ratline、铜几何连通、制造输出、CAM/DFM 与功能测试分别保持未验证状态，它们不是本阶段 G0 声明迁移的退出门槛；G0 也不因此取得整板制造或功能结论。

## 置信度

- **高**：固定仓库提交、Apache-2.0、宿主 Skill 文本一致；安装版帮助/方法签名；1 MiB CLI 拒绝与既有文件读取结果；Source 双屏障合同；后续目标导出、分块导入、保存和独立重开分项的已保存业务回执。
- **中**：Skill 给出的功能引入版本，只核对当前 4.1.126 能力文档，未逐个历史版本实测；可见在线窗口与 headless 半离线窗口的同时存在属于当前会话观察，未确定全局 `mode query` 与各会话标志的内部关系。
- **低/待验证**：文件读取返回 `undefined` 的确切原因、任意其他归档兼容性；库 owner 和通用 Pin→Pad 映射仍为 unknown。新`/2`完整比较与保存重开完整性已在后续批次实测通过，见末节；不能推广至任意目标。

本地固定来源目录：`local/research/easyeda-cli-skill/becfd43ab17d6456d0d42347324ac88e72c54651/`。其中 `review-receipt.json` 记录 7 份来源文件的 Git Blob/checkout 双哈希及 10 份既有本机证据，SHA-256 为 `97e2a556b0bb69dc6581da101d176403437ceacf919a432e24885cefe0ed222a`。私有会话、工程身份和完整设计数据未写入本报告。

后续业务证据分别见 ignored `local/g0-runtime/chunk-archive-download-20261207/`、`chunk-native-import-20261207/` 和 `native-save-reopen-20261207/`；保存确认 SHA-256 为 `ea9b349d46c72ef0d84b830a2c8463cd3ce87576006b808cf8586501db8aa6a6`，独立重开确认 SHA-256 为 `3c52a7bc4021ac22d7837aab2df0e9de11615443169a63826319c92d6d9c931f`。这些后续证据未补写进原核查回执；详细适用范围和失败结果见 [G0 验收报告](../g0-acceptance-report.md)。

## 第二里程碑后续实测更新

主执行链完成了新的`pcb-agent-g0-capture/2`真实采集，14器件/84逻辑Pin/96物理Pad/19网络/8显式NC全部重算符合；8组精确Device文件索引通过，3默认/5显式覆盖分别保留。完整比较结果SHA-256 `cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d`。联合保存/独立重开/19文件完整性回执SHA-256 `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`；全部55项引用的大小与SHA经独立审查。原件在ignored `local/g0-runtime/device-file-final-6462b4bb2ee1458eb5c7f4500a71aa02/`，研究子任务未重跑这些业务操作。

G0工程验收PASS的范围是当前精确目标的声明、实例和保存重开完整性。原Device getter的8组失败/24条Error不变，owner与通用Pin→Pad映射unknown，`.elibu`opaque；Source/磁盘完整记录流不作等价结论。DRC、铜几何、制造、功能和赛事资格仍单列未验证。原“本阶段不进入G1”属于G0历史阶段限制；当前用户已授权进入G1，进度见[G1验收台账](../g1-acceptance-report.md)。G0完整依据见[G0验收报告](../g0-acceptance-report.md)。
