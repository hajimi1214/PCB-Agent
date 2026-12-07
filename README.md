# PCB-Agent

PCB-Agent 正在建立一个以证据为基础、与 EDA 厂商解耦的 PCB 工程核心。嘉立创 EDA 专业版是第一个适配目标；当前阶段是 **G0：迁移审查、官方技术研究、基础架构和真实工程回归**。

当前软件已经包含工程事实模型、声明级 SCH/PCB/物理 Pad 比较器、带本地回执的比较命令、只读官方 CLI 查询、一组哈希固定的 EDA 动作，以及受限的原生 Source 捕获。Pro 4.1.126 上，目标副本已保存并在独立新会话中重新打开；重开后观测到 14/84/96/19/8 的目标计数。官方文件 API 已对 8 组精确 Device 返回文件，但完整归档语义解析与新比较尚未实现；原 Device getter 失败和完整比较 FAIL 继续保留。实时 Source 与原生磁盘文档段也存在记录类型和数量差异。项目**尚未实现经过真实工程验收的自主布局或布线系统**，G0 仍为 CONDITIONAL PASS。详情见 [G0 验收报告](docs/g0-acceptance-report.md)。

本仓库 `hajimi1214/PCB-Agent` 按项目负责人于 2026-12-07 提供的最新要求保持 **公开**。远端曾由 public 改为 private，随后于北京时间 2026-12-07 20:29 按最新指令恢复 public 并回读确认；完整状态变化和公开前扫描记录见[迁移报告](docs/migration-report.md)。每个实质研发里程碑均须提交、推送并核对远端提交，私有工程和运行证据继续留在 Git 忽略目录。

## 5 分钟：安装并运行一个比较案例

需要 Python 3.11 或更新版本。基础比较器不需要 EDA、账号或第三方 Python 依赖。以下命令在 PowerShell 中从仓库根目录运行：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
```

运行一个正向合成案例。成功时命令输出 `status: pass` 和计数摘要，并以 0 退出；完整回执写入 Git 忽略的 `local/`：

```powershell
.\.venv\Scripts\pcb-agent.exe compare `
  --input examples/valid-duplicate-pads.json `
  --receipt local/cases/valid-duplicate-pads.json
```

再运行两个负向案例，比较器应以退出码 1 报告比较失败；这代表输入中的问题被发现：

```powershell
.\.venv\Scripts\pcb-agent.exe compare `
  --input examples/wrong-pad-net.json `
  --receipt local/cases/wrong-pad-net.json

.\.venv\Scripts\pcb-agent.exe compare `
  --input examples/missing-explicit-nc.json `
  --receipt local/cases/missing-explicit-nc.json
```

三个案例全是合成声明数据：一个验证重复编号的物理 Pad 被逐个比较；另两个分别验证错网和缺少显式 NC 会失败。它们测试比较逻辑，不验证真实 EDA、铜几何、DRC、制造或硬件功能。回执不可覆盖；再次运行时换一个新的 `--receipt` 路径。

## 当前命令

`pcb-agent compare` 对一个离线捕获进行受限读取、哈希记录、身份预检和声明比较。可用 `--capture-manifest` 绑定输入来源文件的路径、大小、SHA-256 和可选 JSON pointer；manifest 只证明这些字节之间的对应关系，调用者填写的“来源”标签不证明文件由 EDA 实时产生。`--expected-replay` 用于对比一个已经登记的历史结果回执。

只读 CLI 命令可查询本机安装端的连接、会话和 API/工程格式说明。仅在已安装嘉立创 EDA 专业版时使用：

```powershell
.\.venv\Scripts\pcb-agent.exe doctor `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/runtime/doctor.json

.\.venv\Scripts\pcb-agent.exe sessions `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/runtime/sessions.json

.\.venv\Scripts\pcb-agent.exe doc api `
  --class-name PCB_Document --method-name getRatlines `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/research/get-ratlines.json
```

查询文档只说明安装端能够返回对应参考条目。必须继续检查 API 的业务返回、异步终态、工程文件和独立会话读回，才能判断实际设计操作是否成功。当前用户界面会话和 CLI 新建 headless 会话在运行模式上有差异；运行细节和能力状态见 [CLI/API 研究](docs/research/lceda-cli-research.md) 与[能力矩阵](docs/api-capability-matrix.md)。

真实工程操作尚处于受限执行与验证链开发阶段。不要将私有工程、网表、真实 UUID、会话标识、账号信息或原始回执放入 tracked 文件；现场证据保存在 Git 忽略的 `local/`。

## 验证和发布状态

本地基础检查：

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

GitHub Actions 当前配置在 Windows 和 Ubuntu 上运行 Python 单元测试、六份 Node 合同测试（含 Device 文件读取）、编译检查、wheel 内固定动作哈希核验、三个文档案例及工作树/历史发布扫描。CI 只验证软件合同和仓库内容，不会启动嘉立创 EDA，也不能给真实板子签核。

迁移基础的离线回放已匹配历史 G0 结果。当前 Pro 4.1.126 的真实云目标已导出并分块导入为登记的本地原生副本；原生保存返回成功，保存前后 19 个文件哈希一致，保存后独立新会话的路径、工程身份和 ready 屏障已核验。最新独立重开捕获使用修复后的 Pad 动作，取得目标板 14 个器件、84 个逻辑 Pin、96 个物理 Pad、19 个网络和 8 个显式 NC；身份门槛通过，所列器件、Pad、网络和 NC 差异均为零。**完整比较仍因 14 条库绑定异常返回 FAIL**：该次 getter 未解析8组精确 Device。此前两次捕获的库失败也继续保留，不能把这些分项观察合并为 G0 PASS。

后续固定只读文件动作经官方 `getDeviceFileByDeviceUuid` 对这 8 组精确 Device 均取得 `.elibz2` 文件，大小为 6,287–10,670 字节，读取前后19个原生文件 manifest 不变。首份 ZIP 只有两个 entry，Device 位于 `device2.json.devices`，另一 `.elibu` 包含 Symbol/Footprint 且没有 `DEVICE` 文档头。随后独立诊断对全部8份的精确UUID、路径和Symbol引用检查均匹配；版本化归档验证器与新比较链仍待集成，8/8 文件取得不代表 getter 恢复、库归属认证或 G0 通过。

最近的定向软件检查为运行层 Python 78/78、六份 Node 合同235/235；26个固定动作的打包清单、25个运行层 action、19项迁移记录及 wheel 独立安装哈希校验均已通过。更早的全量 Python 批次运行134项，133通过、1项skip；该数字不代表包含最新变更的全量复测。软件合同不等于真实 EDA 全验收。G0 仍是 **CONDITIONAL PASS（保存和独立重开分项已确认，真实工程完整比较未通过）**，不得进入 G1。各批次证据与限制见 [G0 验收报告](docs/g0-acceptance-report.md)。

## 来源、许可证和赛事

本项目来源于 [hajimi1214/PCB](https://github.com/hajimi1214/PCB)，源审查基准提交为 `3f7712a78d2478a82b8379d508c33fb77213727b`。原仓库、工作树和 Git 历史保留；新仓库采用逐文件筛选迁移，没有复制旧 Git 对象图。每个已迁入源资产的来源、SHA-256、转换和许可状态登记在[迁移清单](docs/migration-manifest.json)；审查分类见[旧项目代码审查](docs/legacy-code-audit.md)和[迁移报告](docs/migration-report.md)。

原项目所有者未为自有代码选择开源许可证；新仓库也没有自行添加许可证。所有者已授权这次迁移，但该授权不等于一般性的公开再分发许可。第三方代码、CAD 工程、文档和数据仍需分别核对各自的许可证。仓库公开可见不等于已取得开源许可。

指定的[赛事页面](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)本批未能读取规则正文；既有旧报告所记条款尚待官方正文复核。项目源于旧 PCB 项目这一事实已记录在仓库文档；赛事资格、旧项目迁移是否满足“新立项”要求均未确认。参赛资格不会改变本阶段 G0 验收门槛。

## 文档

- [架构](docs/architecture.md)：工程核心、Agent、EDA adapter 和独立验证边界。
- [路线图](docs/roadmap.md)：G0 里程碑和未完成事项。
- [迁移报告](docs/migration-report.md)：来源、许可证、模块取舍与迁移状态。
- [能力矩阵](docs/api-capability-matrix.md)：Pro 4.1.126 文档声明、实测和 unknown 的区分。
- [G0 验收](docs/g0-acceptance-report.md)：证据级别、当前判定和阻塞项。
- [研究目录](docs/research/)：嘉立创 API/CLI、算法和赛事来源及限制。
