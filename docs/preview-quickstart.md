# PCB-Agent Windows 预览包

本包包含嘉立创 EDA 原生 `.eext`、本地 Python 计算内核、启动器和公开合成示例。便携 Windows 包自带运行时，解压后可直接启动；源码预览包仍需要 Windows 与 Python 3.11+（含 `venv`、`pip`）。不需要克隆 Git 仓库。

这是只读工程分析与几何试算预览版。原生 EDA 安装、真实宿主通信与工程读写验收尚未完成；不能视为 G1 已通过。负责人已授权安装本项目扩展并运行只读流程，但本包及启动器不会自动安装或控制 EDA。

## 嘉立创原生插件入口

在嘉立创 EDA 专业版 4.1.126 中，打开 **高级 → 扩展管理器 → 导入**，选择随包的 `pcb-agent_v<版本>.eext`；“已安装”页可查看安装结果。扩展配置的入口为顶栏 **PCB-Agent → 打开 PCB-Agent**，适用于开始页、原理图和 PCB。首次打开可先保持工程未选中，检查面板能否显示，再从隔离测试工程读取数据；没有选中工程时应显示不可用，不能将空数据当作捕获成功。原生安装、面板显示和内核通信须分别实际确认。

若文件选择框无法由自动控制工具操作，可手动粘贴 `.eext` 的完整路径并点击“打开”。不要修改全局信任设置；若出现权限或信任提示，由用户本人处理。CLI 的 `functions` 只能检查当前会话是否识别扩展注册项，不能代替安装和面板运行。

开始页未打开工程时也可验证通信：打开面板，复制 Origin 到本地启动器，启动只读内核并将配对码填回面板，点击“连接并验证”。认证后可查询 CLI 状态、扩展注册状态及 API 能力目录；模型校验、几何和 BOM 任务仍禁用，直到读取完整工程身份。配对码被拒绝或过期时，从当前运行的内核窗口重新复制；连接超时则检查内核是否运行及 Origin 白名单是否一致；EDA 拒绝注册 WebSocket 时检查扩展管理器的“外部交互”权限；内核健康检查未就绪时重启本地内核后重连。此路径用于验证连接，不会打开或修改工程。

安装后可从便携包根目录运行只读 CLI 检查，并保存脱敏回执：

```powershell
.\Start-PCB-Agent.cmd host-check --receipt local\host-check.json
```

结果包括客户端/Bridge 连接与版本、CLI 会话中的扩展注册观察、当前 CLI 可见的工程树摘要，以及 `next_step` 操作提示。它不打开工程、不修改设计；当前没有 CLI 用户工程会话时显示工程捕获 unavailable，器件/Pin/Pad/Net 数据保持未知。`host_transport` 固定为 `unknown / requires_running_plugin_iframe`，因为 CLI 无法证明插件 IFrame 正在运行。若提示打开 PCB-Agent 菜单，进入 **PCB-Agent → 打开 PCB-Agent**，在面板运行/导出宿主诊断；若提示导入扩展，只通过 **高级 → 扩展管理器** 导入包。CLI 注册项只能作为安装线索，不能代替面板加载、真实 SYS_WebSocket 通信或工程捕获验收。该文件是 `pcb-agent-host-diagnostics/1` 的部分快照，可在“离线工程分析”中重开查看，或运行 `Start-PCB-Agent.cmd analyze --input local\host-check.json --receipt local\host-check-reopened.json`；重开报告会保留安全的下一步代号，不会重新访问 EDA。

可用 CLI 请求打开已安装插件的面板：

```powershell
.\Start-PCB-Agent.cmd open-panel --receipt local\open-panel.json
```

该命令只在恰有一个存活的用户 EDA 会话、且其中已注册 PCB-Agent `openDashboard` 回调时调用入口；没有会话、多会话、未安装或状态未知时不会选择或关闭会话。`open_requested_unconfirmed` 表示 EDA 回调报告已请求打开，不证明面板实际显示；请在 EDA 界面确认。命令不会选择工程、读取 PCB 设计或执行设计写入。

也可用单一入口检查 EDA/扩展状态并按条件请求打开面板：

```powershell
.\Start-PCB-Agent.cmd panel-check --receipt local\panel-check.json
```

`panel-check` 汇总客户端版本/连接、扩展回调注册状态与安全下一步；只有唯一存活用户会话且注册了 PCB-Agent 回调时才会请求打开。零个可检查会话时回调状态为 unknown，不会误报扩展未安装；有会话且未发现回调时，恢复步骤会给出当前版本 `.eext` 文件名，并按“停用旧版（如有）→导入当前包→启用扩展及该扩展的外部交互权限→完全退出并重开 EDA→重跑 panel-check→仅在回调注册后运行 open-panel”的顺序提示。多会话时不会选取或关闭会话。回执中的打开请求不证明面板已显示；此命令不读取工程对象，也不执行设计写入。

扩展启动后会立即注册 `openDashboard`，遇到暂时性异常时再按 250/500/1000 ms 有界重试（每次激活生命周期最多 4 次）；计时器待执行或注册成功时重复激活不会重复注册，重试耗尽后停用再启用才重新开始。此机制只改善启动时序恢复，不代表注册成功或面板显示；仍以 `panel-check` 的实际观察和 EDA 界面确认结果为准。

检查回执可用离线分析重新打开并另存结果：

```powershell
.\Start-PCB-Agent.cmd analyze --input local\panel-check.json --receipt local\panel-check-reopened.json
```

重开只校验并显示已保存的脱敏快照，不会重新连接 EDA 或触发面板打开。

面板的“运行只读联调检查”现可在本地内核尚未认证时执行 IFrame 预检：只读取 IFrame 当前文档摘要，内核 CLI 与扩展注册状态明确标为 unknown，且不发送内核请求；认证后可再运行一次补齐 CLI 状态。两种路径均可导出脱敏诊断 JSON。未读取到的对象计数保持 unknown。真实宿主连接须在 EDA 实际加载扩展后验证；合成消息测试不替代该验收。

## 一键运行或启动

### 从输入到可保存结果

| 你手上的输入 | 界面操作 | 可保存的结果 |
| --- | --- | --- |
| KiCad `.kicad_pcb` | 打开 PCB/JSON/BOM CSV → 运行分析 → 查看 KiCad Net 清单及几何示意 | 导出 KiCad 分析包，一次保存清单、几何、Pad/Net CSV、分析 JSON 与 PCB-IR |
| 插件导出的 PCB-IR JSON | 打开 PCB/JSON/BOM CSV → 运行分析 → 选择 Board | 工程清单 CSV、分析 JSON；已知测点可计算点距并导出结果 |
| BOM 成本草稿 CSV | 打开 PCB/JSON/BOM CSV → 运行分析 | 原始、经济、稳定供应三方案的 CSV 和 JSON，未知价格保留未知 |
| 暂时没有工程文件 | 点击运行带孔面积示例或运行点间距离示例 | 可保存并重新打开的几何分析 JSON |

也可以直接运行包内的合成 KiCad 板，验证导入、PCB-IR V1 校验和完整分析包导出，无需准备自己的工程：

```powershell
.\Start-PCB-Agent.cmd demo-kicad-bundle
```

它会在 `local/demo-runs/` 下按输入 SHA-256 创建一个新的结果目录，内含 `analysis.json`、器件/几何/Pad/Net CSV、`pcb-ir-v1.json` 和 `manifest.json`。结果明确标记为合成 KiCad 部分预览，不访问 EDA、不修改设计；相同样例再次运行会因不覆盖已有结果而拒绝。

要直接试运行 PCB-IR→布局/布线候选，可在包目录运行：

```powershell
.\Start-PCB-Agent.cmd autodesign-ir --input examples\autodesign-ir.synthetic.json --receipt local\autodesign-ir.json
```

标准输出会显示可行候选和 Pareto 前沿数量、选中候选的估算走线长度/过孔数及布局目标值；回执保留完整候选与独立网格复核结果。该公开样例为合成数据，输出只是软件候选，不是 EDA 原生 DRC、制造验证或设计写入结果。

也可对同一 PCB-IR 请求运行最多三个网格间距的离线重试：请求 JSON 使用 pcb_ir、board_id、grid_pitch_mm_candidates（正数数组）和可选 rules 字段，命令为：

```powershell
.\Start-PCB-Agent.cmd routing-ir-retry --input local\routing-ir-retry-request.json --receipt local\routing-ir-retry.json
```

回执保留每个 trial、择优网格和失败原因；该命令不访问 EDA、不写入设计，也不执行原生 DRC。生成的回执也可在便携启动器“离线工程分析”中重开，查看 trial 数、择优网格和软件验证边界；重开不会重新连接 EDA。
也可将同一 JSON 请求直接打开到便携启动器的“离线工程分析”页并运行分析，省去手工调用 CLI；仍使用相同证据、规则和最多三个网格的门槛，结果明确标记为离线候选。

也可运行包含多端网络的 PCB-IR 合成样例：

```powershell
.\Start-PCB-Agent.cmd autodesign-ir --input examples\autodesign-ir.multiterminal.synthetic.json --receipt local\autodesign-ir-multiterminal.json
```

该样例使用公开合成的 PCB-IR 多端网络，验证多端路由候选生成；结果仍是离线软件候选，不访问 EDA，也不执行设计写入。

在 v0.1.9 及之后的插件面板展开“自主布局与布线候选”，使用“打开已有自动设计结果 JSON”选择生成的 `local\autodesign-ir-multiterminal.json`，即可查看器件包络、Pad 和按铜层着色的走线。此导入不要求连接内核或选中工程，也不会执行设计操作；缺少毫米走线操作时仅显示已知对象并提示路径未绘制。

还可从同一便携包直接运行三端网络布局/布线示例：

```powershell
.\Start-PCB-Agent.cmd autodesign --input examples\autodesign.multiterminal.synthetic.json --receipt local\autodesign-multiterminal.json
```

该例演示一个逻辑 Net 的多个 Pad 通过网格生成树连成软件候选；树的独立检查只确认候选端点拓扑，不证明 EDA 铜几何连通或原生 DRC。

导出请选择新文件名；程序不覆盖输入和已有结果。再次打开 PCB-IR、几何或 BOM 分析 JSON 时会按其中保存的输入重新分析；KiCad 分析 JSON 恢复已保存的部分解析结果，不重新读取原始板文件。KiCad 的 `partial` 和字段 `unknown` 会保留，不表示已通过电气或制造验证。

插件面板的“运行只读联调检查”会并行读取当前 IFrame 可见文档摘要、EDA CLI 健康与扩展注册状态；点击“导出联调回执”下载 `pcb-agent-host-diagnostics.json`。将文件放入便携包 `local/` 后，可在“离线工程分析”中打开并运行分析；或从包目录运行 `Start-PCB-Agent.cmd analyze --input local\pcb-agent-host-diagnostics.json --receipt local\host-diagnostics-reopened.json`。结果会显示回执原状态、文档类型和对象计数，保留 unknown，并明确标记为保存快照，不会重新连接 EDA 或重新读取工程。该流程仅验证诊断文件的导出/重开可读性，不是原生宿主运行或工程身份认证证据；接收文件未包含工程 UUID、名称或路径。

1. 完整解压 ZIP 到可写目录。若包内有 `PCB-Agent.exe`，它是便携启动器，双击 `Start-PCB-Agent.cmd` 会直接打开；没有该 EXE 时使用源码预览启动器。
2. 便携启动器提供“离线工程分析”页：可点击“运行几何示例”、“运行 PCB-IR 示例”、“运行 BOM 成本 CSV 示例”或“运行多端 PCB-IR 自动设计示例”直接试用，也可选择自己的 PCB-IR V1 JSON、几何关系 JSON、BOM 成本草稿 CSV 或包含 `pcb_ir`、`board_id`、`grid_pitch_mm` 和 `rules` 的自动设计请求。有效 PCB-IR 会显示 Board、器件、逻辑 Pin、物理 Pad、Net 和显式 NC 的已捕获数、预期总数及覆盖状态；unknown 会显示为未知，不推断为工程总数。自动设计会在“自动设计候选”页列出可行性、Pareto 状态、独立网格验证、过孔、估算线长和布局指标；指标是软件候选比较结果，不是通过原生 DRC。导出候选结果 JSON 后，可重新打开该结果；启动器会从其中保存的输入再次运行确定性计算，忽略保存结果中的候选数据。BOM 示例显示原始、经济、稳定供应方案，可导出方案 CSV。几何示意页用蓝色和棕色分别显示实际输入 A/B，支持圆、矩形包围盒和线段；PCB-IR 页只按经过模型校验且 frame/unit 一致的 typed pose 显示器件位置，方向箭头仅在顶面、镜像为 false、角度约定已知时显示。未知位置保留为 skipped，不读 `native_pose_json` 猜坐标；其它形状保留明确未支持提示，结果在“结果 JSON”页查看。分析结果可导出为新文件。该流程不访问 EDA，也不修改输入。
   在嘉立创 EDA 插件面板中，读取当前 PCB 后可在“自主布局与布线候选”区域运行“PCB-IR 只读路由候选”；也可在“有界重试网格间距”输入 1 至 3 个逗号分隔的正数毫米间距，让内核从干净状态分别试算并择优。若当前 PCB-IR 已含完整同源规则，规则输入可留空；否则粘贴同一捕获的四项路由规则 Fact。面板不猜默认线宽或间距。结果会显示两端网络、未处理网络、Board-frame 网格变换、中心线预览和重试选择；它不写入 EDA，也不是原生 DRC。通过软件复核后可生成受 Net/层身份校验的写回计划；计划会保留每个 trial 的状态并锁定选中网格，若重试摘要不一致则拒绝生成。没有可信隔离工程绑定时执行按钮保持关闭。
3. 点击 **运行带孔面积示例**，可看到 10×10 mm 外环和 2×2 mm 孔洞的示意及 `96 mm²` 结果，再点击 **导出结果 JSON** 保存分析。
   点击 **运行点间距离示例** 可测量同一板坐标系内 `(0, 0)` 与 `(3, 4)` 两点，显示 `5 mm`、两点和连线。也可在几何示意页手动填写两点坐标和单位后点 **计算并预览**；手动坐标明确标为用户输入，不证明来自 EDA。导出 JSON 保留提交坐标和实际计算结果，重新打开几何报告会从保存的输入重新计算。该值是点间几何距离，不表示焊盘边缘间距、DRC 或制造检查。
4. 源码预览包双击 `Start-PCB-Agent.cmd`，选择 **1** 运行无需 EDA 的公开示例，或选择 **2** 打开本地内核窗口。首次启动会在包目录创建 `.venv` 并安装依赖；首次安装需要联网。
5. 离线示例通过后，会在 `local/demo-runs/<运行编号>/` 写入本次比较、PCB-IR 校验和几何试算回执，包括点距 `5 mm` 的示例。运行编号各不相同，不会覆盖旧结果。所有示例不访问 EDA，也不修改设计。
6. 内核窗口需要填写插件面板显示的 IFrame Origin。填写后点击“启动只读内核”，再复制配对码。配对码只用于本次内核进程，不要发送给他人。

多板 PCB-IR 校验通过后，在 **PCB-IR 元件位置** 页使用 **Board** 下拉框逐板查看。多板输入不会默认选板或混合坐标；单板输入自动选中。选中空板时旧位置图会清除，导出结果保留当前 Board 选择及其位置示意。

导入自己的数据时，在“离线工程分析”页点 **打开 PCB/JSON/BOM CSV** 选择 PCB-IR V1 文件，再点 **运行分析**。通过校验后，在 **几何示意** 页选 Board，再从 A/B 列表分别选择有 `observed` 或 `derived` 几何证据的走线端点或过孔/圆孔中心，点 **计算两个已知点的距离**。计算只接受同一 Board、frame 和单位；`unknown`、`candidate`、重复图元 ID 或不兼容坐标不会进入可选测点。它使用 PCB-IR 中记录的数值和单位，不能证明这些坐标的物理单位或工程来源身份，不代表焊盘边缘间距、DRC 或制造验证。

便携版可在“离线工程分析”页点 **打开 PCB/JSON 文件** 选择 KiCad `.kicad_pcb` 文件，生成只读源文件摘要、器件/走线/过孔清单和板坐标几何示意，并导出 JSON 分析回执、清单 CSV 或几何 CSV。点击 **导出 KiCad → PCB-IR V1** 可另外生成 typed PCB-IR JSON；转换器从原始文件重新读取并核对导入时的 SHA-256，源文件若已变化会拒绝导出。输出先经过 PCB-IR V1 结构与语义校验；不支持或未捕获的字段保持 `unknown`，模型和覆盖状态保留 `partial`。几何 CSV 保留可解析的板框直线、铜线段、过孔中心和封装位置；每行标记 `partial_preview`，不代表 PCB-IR 几何、网络连接或物理单位验证。Pad 明细包含文件声明的 Pad 编号、形状、尺寸、图层、Net 名称和封装局部坐标；这些局部坐标不会变换到板坐标，也不用于预览绘制或推断连通。Net 成员 CSV 汇总 Pad、走线段、圆弧和过孔声明的 Net 编号；缺失或冲突归属标为 `UNKNOWN`，不计算电气连通或 DRC。预览用深色直线显示可解析的 `Edge.Cuts`；曲线和复杂轮廓保持 unknown，不闭合补线。解析后可用 **导出 KiCad 分析包** 将当前源文件重新读取并写入所选目录下的新子目录，内含 `analysis.json`、`inventory.csv`、`geometry.csv`、`pad-details.csv`、`net-inventory.csv`、`pcb-ir-v1.json` 和 `manifest.json`；原始字节哈希与导入摘要不一致时会拒绝导出，已有结果不会覆盖。PCB-IR 文件经过模型结构与语义校验，但整个包仍是部分解析结果，不访问或修改 EDA。原始文件不会修改，导出的 PCB-IR 不保留本机路径。该导入不提供原理图对照、电气连通、DRC、制造或 EDA 验收；未支持的对象保持未计入/unknown。`partial` 表示只解析了当前支持的源文件子集，不代表真实 EDA 验收。

PCB-IR 与 geometry CSV schema/3 会保留走线和过孔的源文件 Net 声明；0 号空网是已知未连接，声明缺失或冲突保持 `unknown`，走线宽度以 mm typed quantity 保存，过孔钻孔值保留在 `native_geometry_json` 并导出到 CSV，宽度或钻孔缺失、无效时也保持 `unknown`，这些字段均不构成 DRC 或制造验证。

分析后可打开 **KiCad Net 清单** 页，查看源文件中每个 Net 编号对应的 Pad、走线段、圆弧和过孔计数。代码 `0` 的空名称显示为未连接声明；缺失、不完整或冲突的归属以未知行及未知计数显示。这里统计的是文件字段归属，不代表电气连通或 DRC。

Net 声明成员也可单独导出，未知归属保留在 `UNKNOWN` 行；这只汇总 `.kicad_pcb` 的声明字段，不代表电气连通或 DRC：

```powershell
.\Start-PCB-Agent.cmd net-inventory-csv `
  --input "D:\boards\controller.kicad_pcb" `
  --output local\net-inventory.csv `
  --receipt local\net-inventory.json
```

也可用一个命令把 KiCad 导入、清单与几何 CSV、分析回执打成同一分析包。便携包根目录打开 PowerShell，先创建一个新的输出目录（必须位于 `local/` 下且导出时已存在）：

```powershell
New-Item -ItemType Directory -Force local\kicad-analysis | Out-Null
.\Start-PCB-Agent.cmd export-kicad-bundle `
  --input "D:\boards\controller.kicad_pcb" `
  --output-dir local\kicad-analysis
```

命令会在该目录下创建按源文件 SHA-256 命名的新子目录，输出 `analysis.json`、`inventory.csv`、`geometry.csv`、`pad-details.csv`、`net-inventory.csv`、经 PCB-IR V1 校验的 `pcb-ir-v1.json` 和 `manifest.json`；重复导出到相同目录会拒绝覆盖。命令先重读原始 KiCad 文件并核对 SHA，输入变化时拒绝生成；结果状态为 `partial`，并标记 `eda_access=false`、`design_writes=0`。PCB-IR 不包含原理图对照或电气连通、DRC、制造验证。

只需要 PCB-IR JSON 时，可从便携包根目录直接运行：

```powershell
.\Start-PCB-Agent.cmd export-kicad-ir `
  --input "D:\boards\controller.kicad_pcb" `
  --output local\controller-pcb-ir.json `
  --receipt local\controller-pcb-ir-receipt.json
```

JSON 输出包含通过 PCB-IR V1 模型结构与语义校验的部分转换结果；回执记录源文件和输出文件 SHA-256、对象数量及 `partial` 验证范围。两个输出都必须是 `local/` 下的新文件，已有文件不会覆盖。转换以原始 KiCad 字节为输入，不信任先前可编辑的分析摘要；它不读取原理图、不验证电气连通、DRC、制造或 EDA 工程身份，也不访问 EDA。

试用合成数据时，点 **运行 PCB-IR 测距示例**，选择 Board `SYNTHETIC-BOARD`、A 点 `TRACK-1 · 走线终点`、B 点 `VIA-1 · 过孔中心`，计算得到 `5 mm`。这是合成样例，不是实际 EDA 工程验收。同一工程可继续计算其他点对；打开新输入文件会清除先前选点来源。点 **导出结果 JSON** 保存本次输入和结果；重新打开该报告会从保存的输入复算。

也可在便携包根目录打开 PowerShell，按图元 ID 直接运行，无需手工提取坐标：

```powershell
.\Start-PCB-Agent.cmd analyze --input examples\pcb-ir-measurement.json --board-id SYNTHETIC-BOARD --point-a TRACK-1:end --point-b VIA-1:center --receipt local\distance.json
.\Start-PCB-Agent.cmd analyze --input local\distance.json --receipt local\distance-recomputed.json
```

`--board-id` 使用 PCB-IR 的 `board_id`，`--point-a` 与 `--point-b` 使用 `图元ID:start`、`图元ID:end` 或 `图元ID:center` 格式；三项须同时提供。图元必须在指定 Board 中唯一，并有可用的已知几何证据；坐标 frame 或单位不一致时拒绝计算。省略这三项时保留原有分析行为。所有输出文件须为 `local/` 下的新文件。第二条命令会重新打开第一条生成的回执，并按其中保存的输入复算。

在“EDA 插件内核连接”页点击 **读取 CLI 诊断**，可查看本机嘉立创 EDA CLI 的连接、版本匹配、运行模式和文档化能力；点击 **导出诊断摘要 JSON** 可保存脱敏摘要。摘要不含会话 ID、工程 UUID 或路径，并标记 `design_writes=0`。该诊断只证明 CLI/文档状态，不证明插件已安装或当前工程已读取。

CLI 只读诊断还会显示 **“PCB-Agent 扩展=已识别 / 未识别 / 未知”**。它只读取 CLI 会话中的扩展函数注册清单，并显示是否发现注册项、已检查会话数和检查完整性；会话 ID、窗口标题、工程路径和原始会话清单不会展示或写入导出摘要。这个状态只代表 CLI 会话观察，不等于嘉立创 EDA 宿主已经安装、加载或运行 PCB-Agent，也不证明当前工程已读取或获得写入授权。检查不完整、字段无效或 CLI 不可用时显示“未知”。

也可在便携包根目录直接运行 `Start-PCB-Agent.cmd extension-status --receipt local/extension-status.json`，导出同范围的脱敏摘要。命令跳过明确关闭的 CLI 会话，不会打开、关闭或切换会话；“已识别”仍只代表至少一个被检查会话的函数清单出现 PCB-Agent 注册项。

点击 **只读读取唯一活动工程** 会在 CLI 会话清单中寻找唯一存活的用户会话，并执行固定 `inspect_project` 只读动作；只显示 Board/PCB/原理图数量，不显示工程标识。没有活动用户窗口、多窗口歧义或没有选中工程时分别显示 unavailable、ambiguous 或真实业务状态；不会切换/关闭会话，也不会写工程。

读取成功后可点击 **导出工程观察 JSON** 保存脱敏摘要；摘要明确区分已观察的工程树与尚未读取的器件、Pin、Pad、Net、连通性字段，不包含会话、路径或工程 UUID。

想直接查看工程对象和 PCB-IR 结果时，在同一页点击 **只读采集并分析当前工程**。不需手动复制 session ID：程序只接受一个用户 EDA 会话、一个 Board 和一个关联原理图页。多个用户会话时不自动选择；若 EDA CLI 不在 PATH，点 **选择 EDA 程序** 并选本机 `lceda-pro.exe`。成功后自动跳至 **离线工程分析**，载入模型校验、清单、可用预览及报告/清单导出。关联文档可能因捕获而切换 EDA 焦点，但本流程不修改设计；它通过本机 CLI 固定只读动作实现，不等于原生插件宿主运行或可信 IFrame 工程绑定。

如果需要对唯一完整 Board 做一次固定 CLI 只读捕获，可在源码预览包或 Windows 便携包中执行。便携包不需要另外安装 Python；先在包目录打开 PowerShell：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent capture-project `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:/嘉立创EDA/lceda-pro/lceda-pro.exe" `
  --receipt local/cli-capture/result.json `
  --ir-output local/cli-capture/project-ir.json
```

命令只接受一个完整的 Board→PCB→原理图→页面关系，结果和原始 action 回执写入 `local/`；多 Board、缺少关联文档或没有当前工程会返回明确的 unknown/ambiguous 状态。它是固定 CLI 的只读声明捕获，不是原生插件宿主验收，也不执行设计写入。

在 Windows 便携包中可用随包入口执行同一捕获，不需要 Python：

```powershell
.\Start-PCB-Agent.cmd capture-project `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/cli-capture/result.json `
  --ir-output local/cli-capture/project-ir.json
```

可选 `--ir-output` 会输出校验后的 PCB-IR，可在便携启动器“离线工程分析”中打开。已有六字段 `comparison-input.json` 也可直接打开，无需重新捕获。转换保留独立 Pad、重复编号、网络声明与显式 NC；未捕获的几何、原生文档身份和 Pin→Pad 绑定保持未知，coverage 保留 partial。输出包含私有工程数据，请勿公开提交。

只需读取当前工程树摘要时，可执行固定动作 `inspect_project`：

```powershell
.\Start-PCB-Agent.cmd observe inspect_project `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:/嘉立创EDA/lceda-pro/lceda-pro.exe" `
  --receipt local/runtime/observe-project.json
```

`observe` 的终端摘要不会暴露会话和工程 UUID，回执保存在 `local/`；当当前会话没有选中工程时会返回 `unavailable`。`capture-project` 与 `observe` 都调用本机已运行的嘉立创 EDA CLI 固定只读动作，不修改工程设计；捕获关联文档可能切换 EDA 焦点。它们不等于 PCB-Agent 已在 EDA 中安装或运行，也不验证原生宿主通信、工程身份绑定或写入能力。`doctor`、`help`、`sessions`、`capabilities`、`doc` 与 `compare` 暂继续使用源码包 Python CLI。

成功捕获时，终端和指定回执只保留脱敏摘要：实际器件、Pin、Pad、Net、显式 NC 数量，声明比较和来源链状态，及四条固定限制说明。原始 action 证据仍留在 `local/`，不会通过终端输出路径、会话 ID 或工程 UUID。捕获数量按当前工程实际值记录，不套用 G0 固定工程的 14/84/96/19/8 门槛。

源码预览包也可以在命令行直接运行 `Start-PCB-Agent.cmd offline` 或 `Start-PCB-Agent.cmd kernel`。首次启动需 Python 3.11+；只有选择内核窗口时，Python 还需包含 Tkinter。便携包无需这些前置安装。便携包的控制台命令由 `PCB-Agent-CLI.exe` 提供，并经 `Start-PCB-Agent.cmd` 支持 `capture-project` 和 `observe inspect_project` 这两项固定只读 CLI 命令，以及 `analyze`、`inventory-csv`、`geometry-csv`、`pad-details-csv`、`net-inventory-csv`、`export-kicad-bundle`、`export-kicad-ir`、`bom-cost`、`validate-ir`、`geometry` 离线命令。KiCad 导入展示和 CSV/PCB-IR 导出不访问 EDA、不修改源板。

便携包的 `offline` 和 `kernel` 均打开现有启动器窗口：离线示例在“离线工程分析”页手动运行，本地内核也需在窗口中点击启动，不会因命令名称自动连接 EDA。源码预览包的 `offline` 仍运行五项公开示例，`kernel` 打开启动器。两种包均可用 `Start-PCB-Agent.cmd analyze ...` 等命令；源码包须先完成 `.venv` 依赖安装，未安装时入口会给出安装步骤并返回失败，不自动改动全局 Python。请在解压目录运行命令，相对输入和 `local/` 输出均以当前目录为准。

停止内核或关闭其窗口不会关闭 EDA。

若需要在终端生成一次脱敏的固定只读观察回执，可使用已有 CLI 会话 ID：

```powershell
.\.venv\Scripts\pcb-agent.exe observe inspect_environment `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/runtime/observe-environment.json
```

`inspect_project` 在没有当前工程时会返回 `status=unavailable`；这是实际业务状态，不会被当成读取成功。该命令只调用仓库固定的只读动作，不执行 EDA 写入。

## 无需安装插件，直接运行离线案例

如果暂时不安装 EDA 插件，只需解压后在包目录打开 PowerShell，执行一次依赖安装：

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
```

也可以直接用命令行完成离线分析和清单导出：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent analyze `
  --input examples/pcb-ir-valid.json `
  --receipt local/analysis.json
.\.venv\Scripts\python.exe -m pcb_agent inventory-csv `
  --input local/analysis.json `
  --output local/inventory.csv `
  --receipt local/inventory-receipt.json
```

`analyze` 可读取 PCB-IR、`pcb-agent-analysis-report/1`、`pcb-agent-offline-analysis/1` 或几何 JSON。第一条命令生成保留 PCB-IR 的统一分析回执，第二条命令重新校验其中模型并生成工程清单 CSV。启动器也可选择该回执继续分析和导出。两条命令都只写 `local/`，不访问 EDA；unknown coverage 会保留为 `UNKNOWN`。分析回执含工程模型，请按私有 CAD 管理；旧版未保存 `pcb_ir` 的回执需从原输入重新生成。

便携包中的 `PCB-Agent.exe` 可直接执行上述离线命令，也可以用 `Start-PCB-Agent.cmd analyze ...` 转发，无需 Python。

BOM 成本优化也有一个公开合成案例：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent bom-cost `
  --input examples/bom-cost-basic.json `
  --receipt local/bom-cost.json `
  --csv-output local/bom-cost.csv
```

该案例只演示确定性候选筛选和价格计算；它不访问器件在线库，不代表真实报价，也不会修改原理图。CSV 展示三种方案的总价、明细、价格来源与替换确认标记，适合表格中比较；unknown 价格保留为空值及状态。

嘉立创 EDA 插件可导出 schema `/1` BOM 成本草稿 CSV。便携版在“离线工程分析”页选择它并运行分析，即可查看原始、经济和稳定供应三种方案，再导出 JSON 回执或 BOM 方案 CSV；也可用命令行完成同一确定性计算：

```powershell
.\Start-PCB-Agent.cmd bom-cost `
  --input "D:\采购评估\bom-cost-input.csv" `
  --receipt local\bom-cost-import.json `
  --csv-output local\bom-cost-import.csv
```

导入的报价和兼容性事实来自 CSV，程序不联网核实；unknown 不会通过替代器件的硬约束，计算不会改写原理图。成本优化输入也支持原有 JSON 格式。

### PCB/SMT 制造报价比较与候选设计报告

插件面板的“PCB 与 SMT 制造报价比较”只接受用户提供的 BoardSpec、带时区的 `as_of`、报价阶梯和可选 SMT 报价。它严格绑定当前 PCB 任务目标，但不会从 EDA 猜板尺寸/层叠，也不会联网认证供应商；过期、缺失、不适用或币种不一致的报价保留为 `unknown`。

不打开插件面板时，也可使用确定性 CLI 计算：

~~~powershell
.\Start-PCB-Agent.cmd manufacturing-cost --input local\manufacturing-cost-input.json --receipt local\manufacturing-cost.json
~~~

回执会标明 `caller_supplied_not_supplier_authenticated`、`eda_access=false` 和 `design_writes=0`；这不是供应商报价认证或制造批准。

自动设计候选生成后，面板的“导出候选设计报告 JSON”会保存候选、任务摘要、软件独立复核、最近制造报价比较和所有未完成的原生验收边界。导出的 `pcb-agent-design-report/1` 可在便携启动器“离线工程分析”中重新打开，也可执行：

~~~powershell
.\Start-PCB-Agent.cmd analyze --input local\pcb-agent-design-report.json --receipt local\design-report-reopened.json
~~~

重开只校验和显示保存的离线报告，不重新连接 EDA、不重新读取工程，也不把软件候选报告变成原生 DRC、写回、保存重开或制造验收证据。

安装完成后可以直接运行离线命令，例如：

```powershell
.\.venv\Scripts\pcb-agent.exe validate-ir --input examples/pcb-ir-valid.json --receipt local/cases/pcb-ir-valid.json
```

这条路径不启动 GUI、不需要 EDA 或插件面板；CLI 的其它示例也可用同一虚拟环境运行。若 `py` 不可用，可用 Python 3.11+ 的完整安装替换该命令；启动 GUI 时还需要该安装包含 Tkinter。只有要让 EDA 插件连接本地计算内核时，才双击 `Start-PCB-Agent.cmd` 并提供插件当前的 IFrame Origin。Origin 无法从未安装的面板取得时，不要用手填地址代替。

## 原生插件入口

通过嘉立创 EDA 专业版的扩展管理导入包内 `pcb-agent_v<版本>.eext`，从 **PCB-Agent → 打开 PCB-Agent** 启动面板。具体导入步骤以当前客户端为准；本机尚未完成安装验收。

在面板的“本地计算内核”区域复制 IFrame Origin 到内核窗口，启动后把配对码粘回面板并连接。Origin 用于限制连接来源，不证明工程副本身份；`null` 来源不支持连接。

BOM 成本方案支持导出与回导成本草稿 CSV。导入只更新面板内的草稿，可批量编辑价格阶梯、库存、交期和五项兼容事实；CSV 来源不会联网核实，`UNKNOWN` 不会转为兼容通过或零值。无效文件会被拒绝并保留现有草稿，原理图不会被改写。

## 走通几何试算

PCB 捕获后，面板另有“板框轮廓示意”：按 Polygon 原始 SVG 坐标显示直线多边形及无旋转、无圆角矩形，列出跳过的曲线和未知原因。该图与器件位置图使用独立坐标，不判定孔洞、可用区域或板框有效性；切换原理图或读取失败会清除旧图。此功能已完成软件接线，真实 EDA 宿主仍未验证。

在该区域显式指定原始坐标的试算单位，选择单个轮廓后点击 **将单个轮廓载入面积试算**，即可载入几何输入。单位来自用户输入，当前没有 EDA 物理单位证明；提交任务前会重新读取相同轮廓。每次仅计算一个图元，不合并独立轮廓、不将其他图元推断为孔洞，也不作为可制造板面积。手动编辑 JSON 后，输入转为手动试算。

1. 打开 PCB 文档，在面板点击“生成 PCB-IR 预览”。
2. 在“捕获几何对象 A/B”中分别选择一条已捕获的走线或过孔，点击“将捕获走线/过孔载入 A/B”。字段不完整或重复 ID 的对象不会参与。
3. 点击“运行几何试算”，再点击“读取任务状态”查看内核结果。提交前会重新读取图元，并更新输入和示意图。
4. 面板中的几何 JSON 可以编辑和预览，但提交内核任务需要当前 EDA 面板捕获的目标上下文；编辑 JSON 不代表数据来自当前工程。过孔按外径圆盘计算，不能据此推断孔环、跨层连通或制造要求。
5. 结果可用后点击“导出几何试算报告 JSON”，保存本次实际提交输入、内核结果或错误及捕获时间。修改文本框不会改写这份报告中的已提交输入。

选择点距模式时，可分别指定走线起点、终点或过孔中心。载入后预览 A/B 两点及连线，提交前按对象 ID 重新采集所选端点，结果显示距离和单位。这是点间几何距离，不是焊盘边缘间距或 DRC；未知坐标、单位或跨坐标框架的对象不参与。原生宿主运行仍未验证。

导出的几何报告可直接在便携启动器的“离线工程分析”中打开，重新计算保存的输入并预览、导出，也可执行 `Start-PCB-Agent.cmd analyze --input <报告.json> --receipt local/<复算.json>`。复算不使用报告中保存的旧结果，不重新访问 EDA；若要取得最新工程坐标，须回到原生面板重新提交。

手动 JSON 可预览矩形包围盒（`aabb`）与圆弧（`arc`）。圆弧示意不扩张内核算法支持范围；尚不支持的精确关系仍返回 `unknown`。

## 无需 EDA 的离线几何计算

几何核心也可独立运行，不需要启动 EDA 或插件面板：

```powershell
.\.venv\Scripts\pcb-agent.exe geometry --input examples/geometry-touching.json --receipt local/cases/geometry-touching.json
```

该案例应返回 `status: complete`、`relation: touching`，并在 `local/cases/geometry-touching.json` 写入输入与结果回执。输出目录必须在 `local/` 下且文件必须是新文件。离线几何结果不证明输入来自 EDA，不是 DRC 或制造验收。

单个 typed polygon 还可使用 `operation: "area"` 计算外环减孔后的面积。以下 JSON 可作为离线几何输入，或在已连接内核的面板中作为本地几何任务输入；坐标必须使用十进制字符串：

```json
{"operation":"area","context":{"board_id":"example-board","frame_id":"board","unit":"mm"},"polygon":{"kind":"polygon","outer":[["0","0"],["10","0"],["10","10"],["0","10"]],"holes":[[["4","4"],["6","4"],["6","6"],["4","6"]]]}}
```

确定性核心返回 `area: "96"`、`area_unit: "mm^2"`；外环和孔环的顺逆时针方向不影响结果。面板提交仍需当前 PCB 捕获上下文，手动输入不代表工程捕获。这个值只描述提交的一个多边形，不是多个独立板框的并集、可制造板面积、DRC 或制造报价；非法或未知几何不能据此推算面积。

两个明确坐标也可计算点间距离：`./.venv/Scripts/pcb-agent.exe geometry --input examples/geometry-point-distance.json --receipt local/cases/geometry-point-distance.json`。回执保留输入点、单位和距离；非零坐标不确定度会拒绝计算。距离只用于几何测量，不是 Pad 边缘间距、DRC 或制造判断。

结果只表示给定几何形状的关系或面积，不是 DRC、电气间距、铜连通或制造结论。本版不会移动器件、创建铜图元或保存工程修改。

## 无 EDA 时运行公开案例

启动器完成首次依赖安装后，可在解压目录执行：

```powershell
.\.venv\Scripts\pcb-agent.exe compare --input examples/valid-duplicate-pads.json --receipt local/cases/valid.json
```

正向案例应退出 0。将输入改为 `wrong-pad-net.json` 或 `missing-explicit-nc.json`，并为 `--receipt` 使用新的文件名，两个负向案例应退出 1。它们是比较算法的合成案例，不是真实 EDA 验收。

## 无需 EDA 的 PCB-IR 模型校验

依赖安装完成后，在解压目录运行：

```powershell
.\.venv\Scripts\pcb-agent.exe validate-ir --input examples/pcb-ir-valid.json --receipt local/cases/pcb-ir-valid.json
```

该样例完全由合成测试数据生成，其中工程身份、证据引用及摘要均为虚构声明，不是真实 EDA 捕获。命令检查 PCB-IR V1 结构和语义，返回 `status: valid`、退出码 0，并将输入字节 SHA-256、诊断与计数写入新 `local/` 回执。语义不通过返回 `invalid`、退出码 1；读取或解码错误返回 `unknown`、退出码 2。再次运行需更换回执文件名。

回执明确 `eda_access: false`、`design_writes: 0`、`input_project_identity_authenticated: false`。模型校验不认证工程身份或证据来源，也不证明电气、DRC、制造或功能通过。

## 常见问题

- 缺少 Python：安装 Python 3.11+，确保 `python` 或 `py` 命令可用，再启动。
- PowerShell 阻止脚本：按组织或本机策略放行该项目脚本；启动器不自动修改系统执行策略。
- 端口 49621 已占用：停止先前启动的 PCB-Agent 内核后重试。
- Origin 为 `null`：当前环境不满足连接条件，不能通过手填工程路径绕过。
- 面板安装或连接失败：保留错误提示；不要将离线案例通过当作真实宿主通过。

源码：https://github.com/hajimi1214/PCB-Agent/tree/codex/g1-native-plugin 。项目所有者尚未选择自有代码开源许可证；本预览包不授予额外许可，也不包含 SDK 源码或私有 CAD。
