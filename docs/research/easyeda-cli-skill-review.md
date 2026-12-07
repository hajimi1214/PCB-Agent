# 官方 EasyEDA CLI Skill 核查

核查日期：2026-12-07。适用目标：嘉立创 EDA 专业版 **4.1.126**、CLI **4.1.126.e878aa07**。本次只读取官方仓库和已有本机回执，没有执行下载仓库中的脚本、EDA 命令或工程写入。

## 结论

这份官方 Skill 适合作为 CLI 工作流指南；它没有解决当前 G0 的归档读取、导出和器件库绑定阻塞，也不能替代安装版本的 `--help`、`doc` 与真实业务回执。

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
| 导出工程 | 仓库没有 `getProjectFile` 的具体指南 | 本机 `SYS_FileManager.getProjectFile` 返回 `File | undefined`，要求“工程管理 > 下载工程”权限；`SYS_FileSystem.saveFile` 可触发本地保存。必须检查导出文件存在、大小、SHA-256、完整 Board 清单。调用有返回不能替代文件验证。 |
| 本地导入 | 仓库没有 `importProjectByProjectFile` 的调用合同 | 本机方法支持 `saveTo` 的离线客户端本地路径形态；返回的本地项目 UUID 是工程文件绝对路径的 SHA-256。合同应继续以已采集的导入参数类型文档为准。该方法声明不等于目前本地导入成功。 |
| 独立会话重开 | [SKILL.md:632](https://github.com/easyeda/easyeda-cli-skill/blob/becfd43ab17d6456d0d42347324ac88e72c54651/SKILL.md#L632) 与安装版 `open --help` 都列 `.eprj/.eprj2/.eprj3/.elib`，`.eprj3` 双向同步 | `open --path` 可作为新会话重开的正式入口；`.epro2` 不在 `open --path` 列表，不能改名冒充原生索引。需精确 native index、任务所有会话和重新采集的完整性比较证据。 |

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
2. 工程导出应绑定当前精确云工程，并在磁盘独立核验归档的 SHA、大小及三 Board 清单；原始两 Board 归档不能代替包含历史 G0 目标的工程。
3. 不把 `readFileFromFileSystem` 的 `undefined` 解释成工程丢失。要定位路径/权限原因，另做单变量只读探测；不能只从 Skill 的根目录概括推断本机行为。
4. 不继续提交超过 1 MiB 的内联归档脚本。若需要分块传输，应先明确状态、完整 SHA、分块偏移和中止语义并独立审查；Skill 本身没有提供这种协议。
5. 真正接受保存/重开必须由任务拥有的新 EDA 会话重新采集并比较；`open` 成功、文件存在、旧回执或合成测试均不足以单独通过。

## 置信度

- **高**：固定仓库提交、Apache-2.0、宿主 Skill 文本一致；安装版帮助/方法签名；1 MiB CLI 拒绝与既有文件读取结果；Source 双屏障合同。
- **中**：Skill 给出的功能引入版本，只核对当前 4.1.126 能力文档，未逐个历史版本实测；可见在线窗口与 headless 半离线窗口的同时存在属于当前会话观察，未确定全局 `mode query` 与各会话标志的内部关系。
- **低/待验证**：文件读取返回 `undefined` 的确切原因、完整导出/本地导入成功、保存与独立重开验收。缺口需要真实业务调用及独立文件/模型读回，不由本报告填补。

本地固定来源目录：`local/research/easyeda-cli-skill/becfd43ab17d6456d0d42347324ac88e72c54651/`。其中 `review-receipt.json` 记录 7 份来源文件的 Git Blob/checkout 双哈希及 10 份既有本机证据，SHA-256 为 `97e2a556b0bb69dc6581da101d176403437ceacf919a432e24885cefe0ed222a`。私有会话、工程身份和完整设计数据未写入本报告。
