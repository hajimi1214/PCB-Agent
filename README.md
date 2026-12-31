# PCB-Agent

PCB-Agent 正在建立一个以证据为基础、与 EDA 厂商解耦的 PCB 工程核心。嘉立创 EDA 专业版是第一个适配目标；当前阶段是 **G1：嘉立创 EDA 原生插件框架与 PCB 工程数据底座**。G0 已冻结；当前 G1 目标是构建真实可安装、可运行的原生扩展并接通工程核心，尚未声称插件产品已完成。

当前仓库包含工程事实模型、声明级 SCH/PCB/物理 Pad 比较器、只读官方 CLI 查询、原生扩展面板/捕获骨架和独立布局布线候选核心。**Pro 4.1.126 的工程 G0 验收为 PASS**：真实 `/2` 采集完整比较通过，联合核验确认 14 个器件、84 个逻辑 Pin、96 个物理 Pad、19 个网络、8 个显式 NC，以及原生保存、独立新会话重开和 19 文件完整性。G0 不包含 DRC、铜连通、制造、功能或赛事资格通过。真实项目读取、IPC 配对、写回/保存重开、DRC 和新工程验收仍未完成。算法软件验证不等同真实生产验收。详情见 [G0 验收报告](docs/g0-acceptance-report.md) 和 [G1 验收台账](docs/g1-acceptance-report.md)。

本仓库 `hajimi1214/PCB-Agent` 按项目负责人于 2026-12-07 提供的最新要求保持 **公开**。远端曾由 public 改为 private，随后于北京时间 2026-12-07 20:29 按最新指令恢复 public 并回读确认；完整状态变化和公开前扫描记录见[迁移报告](docs/migration-report.md)。每个实质研发里程碑均须提交、推送并核对远端提交，私有工程和运行证据继续留在 Git 忽略目录。

当前源码 manifest 为 `v0.1.105`。嘉立创 EDA 原生异步布线仅面向可信本地隔离副本；按完整飞线网络和已观测启用 SIGNAL/PLANE 铜层运行，保留既有走线，提供轮询与取消。另新增可选本机 FreeRouting CLI：从当前 PCB 导出 DSN，经认证 IPC 生成 SES 候选；仅在隔离副本、离线模式、网表门禁通过和 EDA 原生确认后允许 SES 导入并请求保存，随后重新捕获、检查飞线和原生 DRC。失败或结果不确定时防重放门禁锁定。FreeRouting 需由用户单独安装；v2.6.0 有后台 GitHub 版本查询。该导入接线尚未在真实宿主验证，不能视为可生产路由。

当前 `v0.1.105` 官方 SDK 1.6.31 候选包有 56 个归档项（54 文件、2 目录）、728,960 bytes，SHA-256 `f7d2618b8abbb2c828cb0636a56467a923b561c1f1a20453375ff54a3442c78a`；固定 SDK commit 双构建可复现，包内含分块 IPC 上传入口。候选位于本机忽略目录，未安装到真实 EDA，也不是公开下载 artifact。FreeRouting 路由边界见[技术说明](docs/freerouting-candidate.md)。

2026-12-30 真实宿主只读状态：JLCEDA Pro `4.1.126.e878aa07` 的 CLI `doctor` 为 connected/versionMatch=true，运行模式 ONLINE；脱敏 session 摘要仅有一个 alive 用户 GUI 会话。开发热推端口 59394 只有 LISTEN、无 ESTABLISHED 客户端，因此没有证据证明热推已生效；CLI extension-function 索引为空，但不据此判定 IFrame 菜单插件未安装。v0.1.104 候选另行生成于本机忽略目录，尚未安装到真实 EDA。未读取工程路径/标题、未操作工程、未写入。真实工程读取、规则实读、认证 IPC、原生路由执行、保存/独立重开、DRC、CAM/DFM 和生产仍 **NOT VERIFIED**。
2026-12-31 合成 loopback 测试返回的 `synthetic_no_eda` 是明确注入的无真实 EDA 状态，只证明本地合成 IPC 生命周期；不证明宿主连接、工程读取或规则实读成功。

## 5 分钟：安装并运行一个比较案例

需要 Python 3.11 或更新版本。基础比较器不需要 EDA 客户端或账号；安装完整项目时会安装 IPC 服务使用的 `websockets` 依赖。以下命令在 PowerShell 中从仓库根目录运行：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
```

## 在原生面板中运行只读工程校验

### 开发包与正式更新

首次本地安装时，在嘉立创 EDA 扩展管理器导入并启用一个 `.eext`；本机 `v0.1.105` 候选位于 `local/ci/official-eext-v0.1.105/pcb-agent_v0.1.105.eext`（该忽略目录不随公开仓库分发）。普通源码改动优先使用下述 Debug 热推送，不重复导入包；只有热推端确有已连接 EDA 客户端时才能确认热更新生效。

本仓库生成的 `.eext` 是开发候选包；**普通源码改动不应重新导入**。首次安装一个版本后，开发者在另一个终端运行 `cd extension; npm run dev`，让嘉立创 EDA 的开发联调端连接 `ws://127.0.0.1:59394`；源码变化会自动重新打包并推送，EDA 端无需再次走扩展管理器。EDA 页面必须处于官方 Debug 模式（编辑器 URL 带 `cll=debug`；普通 `cll=warn` 页面不会订阅热加载通道）。桌面客户端可连续按 `F12` 三次打开开发者工具，在 Console 执行 `window.location.href = 'https://client/editor?cll=debug';`；该操作会重载编辑器，先确认当前没有未保存工程内容。不要附加 `safetyMode=true`，该选项会全局禁用扩展。终端若持续显示 `Updated 0 connected EDA development client(s)`，说明宿主尚未连接开发通道，此时不能把“热更新”误报为已生效。详见[官方调试指南](https://prodocs.lceda.cn/cn/api/guide/invoke-apis.html)。

源码检出目录也可直接运行 `Start-PCB-Agent.cmd dev` 启动同一开发通道；便携预览包不包含 Node.js 和扩展源码，因此该命令会明确提示不可用，不会尝试覆盖已安装扩展。该 watcher 只热推送 `extension/` 目录的面板/扩展代码；Python 内核源码变化需先在内核窗口停止进程（确保没有运行中的 IPC 任务），再运行 `Start-PCB-Agent.cmd kernel` 重新启动；这不要求重新导入扩展包。
开发 watcher 启动时只清理由本项目命名的旧 `-dev.<12 位时间戳>.eext` 文件，保留正式包、本次调试包和其他扩展文件；收到 Ctrl+C/SIGTERM 正常退出时再删除本次调试包，避免开发产物长期堆积。

只有以下情况才需要重新导入正式 `.eext`：扩展 UUID、入口、菜单/权限、宿主兼容范围发生变化，或要做一次正式宿主验收/发布。正式构建仍使用 `npm run build`，不因每个小修复递增正式版本。EDA 扩展管理器虽然有“自动更新”开关，但本地导入记录默认是 `isAutoUpdate=false` 且不属于扩展市场（`isInExtensionStore=false`）；没有同 UUID 的市场版本源就没有可检查的更新。本地包因此不能自行替换已安装包；发布同一 UUID 到官方扩展市场后，是否自动更新仍以当前 Pro 宿主和市场状态为准。因此本项目将“开发热推送”作为日常研发路径，将“市场自动更新”作为正式分发路径，将“本地包导入”限制为首次安装和发布验收。参考[官方 SDK 开发推送源码](https://github.com/easyeda/easyeda-api-sdk/blob/53b8e442452a064418e84ed0abf91f789e3160e2/build/dev.ts)、[扩展使用指南](https://prodocs.easyeda.com/cn/api/user-guide/using-extension.html)与[扩展广场说明](https://prodocs.easyeda.com/cn/api/guide/extensions-marketplace.html)。

Windows 可交付预览包把 `.eext`、本地内核、KiCad 合成示例和启动入口放在同一 ZIP；解压后双击 `Start-PCB-Agent.cmd`，无需克隆仓库。运行 `Start-PCB-Agent.cmd demo-kicad-bundle` 可一键走完包内合成 KiCad 板导入、PCB-IR V1 校验与分析包导出。便携启动器也可只读导入自己的 KiCad `.kicad_pcb`，搜索板上 Pad、查看形状/尺寸/图层/声明网络/封装局部坐标，并在 **KiCad Net 清单** 页检查每个声明 Net 的 Pad、走线段、圆弧和过孔计数；可导出分析回执、器件清单、几何、Pad 明细和 Net 成员 CSV，也能从面板按钮或 `export-kicad-ir` 命令导出经 PCB-IR V1 校验的 partial JSON。源文件没有提供的字段会保留为 unknown；Net 摘要只统计源文件声明的对象归属，不计算电气连通或 DRC。KiCad 转换器只解析支持的 `.kicad_pcb` 子集，不读取原理图、不验证电气连通、DRC、制造或 EDA 工程身份。它也可运行几何与 PCB-IR 示例、绘制 A/B 几何输入，并在 PCB-IR 有同一 Board frame 和单位的 typed pose 时显示器件位置。具体步骤见[预览包快速开始](docs/preview-quickstart.md)。开发者先生成官方 SDK `.eext`，再运行 `python tools/build_preview_bundle.py`，产物位于忽略目录 `local/releases/`。便携流程不修改输入或调用 EDA；插件的真实宿主运行尚未验收。

首次运行时，启动器会自动在仓库 `.venv` 创建 Python 3.11+ 虚拟环境并安装项目依赖，不修改全局 Python；已有环境只做依赖检查。运行本地只读内核启动器：

```powershell
.\Start-PCB-Agent.cmd kernel
```

在 EDA 的 PCB-Agent 面板中，将“本地计算内核”区域显示的 IFrame Origin 原样填入启动器的 Origin 白名单，再启动内核并复制配对口令；回到面板粘贴口令并连接。Origin 只用于限制 WebSocket 来源，不证明工程身份或授权写入；`null` 不透明来源无法通过本机内核的 Origin 校验。PCB-IR 模型校验、几何关系试算与 BOM 成本优化通过同一认证任务通道访问本地计算内核，不会修改 EDA。连接内核后还可查询官方 CLI 的 `doctor`、纯文本 `--help` 版本首行与 `mode query` 状态；面板展示连接、版本匹配、客户端版本、Bridge 版本和运行模式，不传工程路径或会话清单。便携启动器的 CLI 只读诊断还会显示“PCB-Agent 扩展=已识别 / 未识别 / 未知”：它只读取 CLI 会话的扩展函数注册清单，显示是否发现注册项、已检查会话数及检查完整性；会话 ID、窗口标题、工程路径和原始清单不会返回面板。这个状态只代表 CLI 会话观察，不等于嘉立创 EDA 宿主已经安装、加载或运行插件，也不认证当前工程或授权写入。另可查询安装端 CLI 文档中的固定 API 能力目录，包括 PCB Net 长度读取声明；这只显示当前客户端文档与可见性，不是插件宿主调用测试。完整检查仍未发现注册项，只表示本次检查的 CLI 会话注册表中没有该项，不等于扩展未安装或不可用；检查不完整时状态为未知。以上 CLI 诊断都不证明插件面板正在运行。当前客户端没有可信 IFrame 到 EDA 会话/工程路径绑定能力，原生写入因此保持禁用；扩展在 Pro 4.1.126 中的安装、真实面板捕获和端到端通信尚未验收。

本地计算内核目前提供三个确定性能力：`model.validate` 校验 PCB-IR V1 结构，`geometry.evaluate` 计算两个几何对象之间的关系，`bom.cost.optimize` 根据用户提供的价格、库存和五项硬兼容事实计算原始、经济与稳定供应方案。BOM 方案可从原理图面板提交，也可在便携程序“离线工程分析”页运行；价格和兼容事实由用户提供，不会联网认证，也不会改写原理图。几何核心也提供离线命令 `pcb-agent geometry --input <request.json> --receipt local/<result.json>`，可不启动 EDA 或插件面板而运行公开合成案例，回执保存在新建的 `local/` 文件中；独立运行不证明输入来自 EDA。原生面板中的几何试算则需要当前 PCB 面板捕获和已连接内核：在焦点为 PCB 时点“生成 PCB-IR 预览”，从“捕获几何对象 A/B”分别选一条完整走线或过孔，点“载入 A/B”，再点“运行几何试算”。提交时面板会按图元 ID 重新读取当前数据，并更新输入与预览；板、对象或坐标信息不一致时拒绝提交。手动输入支持 AABB 矩形和圆弧预览。过孔按外径圆盘计算，不表示钻孔环形铜或跨层连通；弧线、重复 ID 和未知尺寸不参与捕获。面板结果可导出为包含实际提交输入和内核输出的 JSON 报告。几何关系只供试算，不是 DRC、电气间距、铜连通、制造或功能验证，也不代表 EDA 宿主运行已验收。
### 插件安装到宿主诊断的恢复闭环

这条流程只检查扩展注册、面板请求和脱敏宿主状态，不读取 Cookie、IndexedDB、账号或私有工程内容。

1. 在嘉立创 EDA Pro 的“高级 → 扩展管理器 → 已安装”中停用旧版 PCB-Agent（如有），导入当前 `.eext` 包，在同一页启用 PCB-Agent，并只打开该扩展需要的外部交互权限。
2. 完全退出并重新打开 EDA Pro，保持一个用户窗口，然后运行：

   ```powershell
   python -m pcb_agent panel-check --receipt local/panel-check.json
   ```

   Windows 便携包使用 `Start-PCB-Agent.cmd panel-check --receipt local/panel-check.json`。只有回执中的 `extension_registry.dashboard_callback_registered=true` 才继续请求面板；`false` 或 `null` 时按回执中的包名和恢复顺序处理，不运行写入动作。
3. 回调已注册但面板未显示时，单独请求一次面板：

   ```powershell
   python -m pcb_agent open-panel --receipt local/open-panel.json
   ```

   便携包对应 `Start-PCB-Agent.cmd open-panel --receipt local/open-panel.json`。`open_requested=true` 只表示已向宿主发出请求，必须在 EDA 界面确认面板实际显示。
4. 面板显示后导出脱敏宿主诊断：

   ```powershell
   python -m pcb_agent host-check --receipt local/host-check.json
   ```

   在 `panel-check`、`open-panel`、`host-check` 和面板显示/工程读取全部有独立证据前，产品状态保持 `NOT VERIFIED`；这些命令始终写入 `design_writes=0`，不能替代隔离工程写回、保存重开或原生 DRC 验收。

### 独立布局与布线候选

本地内核已提供确定性 PCB-IR 校验、几何、BOM 成本、器件拓扑和布局/布线候选能力。可从仓库根目录直接运行公开合成样例：

```powershell
python -m pcb_agent placement-plan --input examples/placement-plan.synthetic.json --receipt local/placement-plan.json
python -m pcb_agent placement-candidates --input examples/placement-candidates.synthetic.json --receipt local/placement-alternatives.json
python -m pcb_agent schematic-placement-candidates --input local/schematic-placement-request.json --receipt local/schematic-placement-alternatives.json
python -m pcb_agent routing-plan --input examples/routing-plan.synthetic.json --receipt local/routing-plan.json
python -m pcb_agent routing-candidates --input examples/routing-plan.synthetic.json --receipt local/routing-alternatives.json
python -m pcb_agent routing-ir-plan --input examples/routing-ir-plan.synthetic.json --receipt local/routing-ir-plan.json
python -m pcb_agent autodesign --input examples/autodesign.synthetic.json --receipt local/autodesign.json
python -m pcb_agent autodesign --input examples/autodesign.multiterminal.synthetic.json --receipt local/autodesign-multiterminal.json
python -m pcb_agent autodesign-ir --input examples/autodesign-ir.synthetic.json --receipt local/autodesign-pcb-ir.json
python -m pcb_agent autodesign-ir --input examples/autodesign-ir.multiterminal.synthetic.json --receipt local/autodesign-ir-multiterminal.json
```

布局算法根据明确输入的矩形器件包络、板框、keepout 和连接关系生成合法化候选，并搜索正交旋转。`placement-candidates` 对平衡、连接性、紧凑度和姿态稳定目标分别试算，合并重复布局并标出 Pareto 候选。路由算法使用 A* 网格、多层/过孔代价、障碍膨胀和协商拥塞重布线；`routing-candidates` 对路径长度、过孔、转弯和拥塞成本生成候选，并独立网格复核。输入是公开合成事实，算法不会访问 EDA 或写入设计，也不代表真实封装几何、原生 DRC、电气连通或制造验证。命令将候选方案和验证范围写入 `local/` 新回执；后续 EDA 写入仍须依赖可信身份绑定与登记隔离副本。

`routing-ir-plan` 从 typed PCB-IR 读取板框、焊盘、网络、层和已记录的布线硬约束，再执行多层路由并独立复核网格候选。网格间距是明确的求解分辨率；规则缺失、冲突或无法映射时命令会拒绝规划。示例板为合成数据，不是 EDA 工程验收。

面板的实验性 PCB-IR 飞线路由可接收 tscircuit pcb_trace_hint 适配包，将提示点作为软 waypoint 交给 PCB-Agent 自有 A*；原生 Circuit JSON 不能直接上传，必须补齐当前 Board/capture 身份、坐标变换与端口到 PCB-IR Pad crosswalk。提示不会覆盖硬规则，非法绑定被拒绝，不可行路径回退默认寻路。输入合同与限制见[tscircuit 路由提示包](docs/tscircuit-route-hints.md)。此能力只有软件候选证据，不代表真实 EDA 写回、原生 DRC 或生产验收。

`autodesign` 将布局候选、Pad 局部坐标姿态变换、多层路由和独立网格复核串成一次计算，并返回可审阅的 typed 操作候选。当前样例要求明确矩形空板、器件包络/位姿、圆形单层 SMD Pad、网络和布线规则；PCB-IR 多端网络会保留完整物理 Pad 成员，并由确定性曼哈顿生成树生成分支候选。有限的稳定、约束优先和最长优先顺序从独立预算与障碍状态开始试算，完整候选须通过逐分支网格、跨网间距和端点树连通复核后才可入选。样例运行标记 `eda_access=false`、`design_writes=0`，不代表真实 EDA 板结果、原生 DRC 或电气连通。

PCB-IR 自动设计接受完整且同一 Board 捕获来源的多边形板框（可含已验证内孔）、cutout、hole 与 keepout，并把同一保守网格掩码用于器件布局和所有活动铜层路由；候选预览会画真实板框及已知内部孔。Board-frame、mm 单位的圆形 CUTOUT/HOLE/KEEPOUT 与 Via 按圆盘—网格方格相交栅格化，Board-frame/mm 直线 Track 按线宽胶囊栅格化；其他 Frame 或单位的圆、Via、Track，Arc（扫角未知）和铜区继续使用保守 AABB。未知几何/孔环、来源错配、越板或复杂度超限均 fail closed；完整 autodesign 对任何已有铜仍拒绝，不能增量布线。上述只产生软件布局/路由候选，不代表物理铜连通、原生 DRC、制造、真实 EDA 宿主或写回通过。

多端网络固定当前 Manhattan MST，只试稳定分支顺序和约束优先顺序；分支数不超过 8 时最多再试最长优先顺序。每种顺序从新的过孔预算和障碍状态开始，完整比较树布线；相同分支排列只计算一次。只有全部分支通过独立网格、树连通、跨网络间距和总过孔预算检查时才可入选，再按过孔数、估算线长和稳定策略顺序择优。无完整可行候选时保留稳定顺序的诊断且不选择路线。网格验证仍不是原生 DRC、真实铜连通或制造验收。

全为二端网络时，每个布局分别尝试稳定网络 ID、约束优先顺序；不超过 12 个网络时再尝试最长网络优先。相同排列复用路由计算，仅在完整独立复核通过的方案中按过孔数、估算线长和稳定策略顺序择优。`routing_order_trials` 保留每次策略及验证/质量指标；没有合格方案时不选择路线，并保留稳定顺序的失败诊断。

`autodesign-ir` 接受 `{pcb_ir, board_id, grid_pitch_mm, rules}`：从严格解码的 PCB-IR 选择一个 Board，并要求实测/派生证据的板框、姿态、Pad 几何、网络、图层和 DRC/制造规则，以及调用方明确提供并绑定 Footprint ID 的封装外形、允许旋转、Pad 类型和每网路由策略。实测矩形、椭圆和椭圆形非电镀 SMD Pad 用外接圆作为保守避让包络，回执保留原形状与尺寸，不把近似说成原生轮廓。请求方提供的 PCB-IR 不会被 CLI 或内核认证为来自真实 EDA；缺字段、未覆盖、已有铜及当前不支持的几何会拒绝规划。回执只写入 `local/`，候选不写入 EDA，也不代表原生 DRC/制造通过。

插件的“自主布局与布线候选”区域可直接显示内核返回的已选候选：器件包络、Pad、按铜层着色的走线与过孔位置。也可用“打开已有自动设计结果 JSON”导入上述 CLI 回执，无需选中工程或连接内核；导入仅预览，不执行回执中的操作。预览只使用明确的毫米坐标，缺少板框时按对象范围缩放，不能当作真实 EDA 画布或 DRC 结果。

`schematic-placement-candidates` 的输入 JSON 包含一个按工程核心 `Schematic` 结构序列化的已选定 `schematic`，以及独立的 `placement_problem`。后者须明确给出板框/坐标系、单位、网格间距、器件矩形包络和当前中心坐标；工具不从原理图或焊盘范围猜测几何。只有 observed/derived 网络及端点参与连接目标，unknown/conflict 等网络保留跳过原因；调用方提供的 `nets` 会被原理图证据替换。回执包含四种目标下的去重候选和 Pareto 标记，仅供软件试算，不访问或写入真实 EDA，也不宣称原生 DRC 通过。

点距模式可从捕获走线中选择起点/终点，或选择过孔中心。面板绘制 A/B 点及连线，提交前重新读取所选坐标，由 Python 返回距离与单位。导出的几何报告可在便携启动器中重开并复算；点距不等于焊盘边缘间距或 DRC。[使用步骤](docs/preview-quickstart.md#走通几何试算)包含操作与范围说明。

生成本地 PCB-IR 预览后，还可以导出 **工程分析报告 JSON**。报告把当前捕获的 PCB-IR、对象统计、coverage 和限制说明放在同一文件中，固定标记 `read_only=true`、`design_writes=0`；它方便提交评审和复核，但不把 unknown 当成完整工程数据，也不证明 DRC、制造或保存重开通过。

同一套离线分析也提供脚本化清单导出：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent inventory-csv `
  --input examples/pcb-ir-valid.json `
  --output local/inventory.csv `
  --receipt local/inventory-receipt.json
```

命令先执行 PCB-IR V1 校验，再写出工程清单 CSV 和脱敏 JSON 回执；输入无效时不会生成 CSV，unknown coverage 不会被转换成零值。

如果需要只生成统一离线分析回执，可执行：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent analyze `
  --input examples/pcb-ir-valid.json `
  --receipt local/analysis.json
```

该命令支持 PCB-IR、`pcb-agent-analysis-report/1`、`pcb-agent-offline-analysis/1` 和几何 JSON；结果统一写入 `local/`，并明确 `eda_access=false`、`design_writes=0`。PCB-IR 分析回执保留工程模型，启动器或 `inventory-csv` 可重新读取并重新校验，不信任旧摘要；这些文件包含工程数据，请按私有 CAD 管理。

BOM Cost Optimizer 也可离线运行确定性候选筛选和成本计算：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent bom-cost `
  --input examples/bom-cost-basic.json `
  --receipt local/bom-cost.json `
  --csv-output local/bom-cost.csv
```

它只使用输入中的价格证据和五项硬兼容事实；估算或未知价格会保留原状态，不访问在线器件库，也不会自动替换原理图器件。可选 CSV 输出包含原始、经济、稳定供应三种方案的总价、逐项成本、价格来源及替换确认标记。

还可比较板面积/层数方案对应的 PCB 制造与 SMT 报价，金额、数量阶梯、有效期、适用板型和来源都必须显式提供：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent manufacturing-cost `
  --input examples/manufacturing-cost.synthetic.json `
  --receipt local/manufacturing-cost.json
```

该示例使用明确标记的合成估价；真实报价必须来自用户或供应商，并按来源、币种、采购数量和更新时间记录。过期、数量不符、适用规格未知或缺报价均不推测总价；这只是报价比较，不是供应商实时报价、DFM 或制造放行。

`geometry.evaluate` 也支持 `operation: "area"` 的单个 typed polygon 面积试算：先校验外环及孔环，再计算外环面积减去孔面积，返回十进制字符串 `area` 和输入单位平方 `area_unit`（例如 `mm^2`）。离线 JSON 与本地几何任务使用同一确定性核心；[快速开始](docs/preview-quickstart.md#无需-eda-的离线几何计算)提供带孔示例。它只度量提交的一个多边形，不合并多个独立轮廓，也不代表可制造板面积、DRC 或制造报价。

当前焦点为 PCB 且字段可用时，面板会绘制已观测器件中心与旋转方向，可按位号搜索并高亮。具有唯一器件归属和唯一 Pad ID 的 Pad 可从 Net/Pad 或 DRC 行查看 API 原始 X/Y；官方 API 未明确 Pad 坐标与器件坐标的框架关系，也未说明 X/Y 是否为 Pad 几何中心，因此只以文本显示，不叠加到空间图或用于几何判定。Net 清单中的 Pad 还可定位所属器件中心示意；这不表示 EDA 中的实际选中状态。生成 PCB-IR V1 本地预览后，可手动导出 JSON 文件供离线检查；工程刷新会清除旧预览并禁用导出。PCB-IR 会把工程归属已确认的 Board 关系元数据单独保存在 `project.board_relations`；它不将未读取的其他 Board 对象伪装成空数据。缺少有效位置或角度的器件不会被猜测绘制，预览也不表示板框、封装轮廓、走线或真实设计写入。

工程信息区同时列出官方 Board 元数据返回的 Board 名称、所属工程、原理图页面数和 PCB 文档身份，并标记是否能唯一关联到当前焦点；关联不完整时保持未知。分类计数分别显示当前焦点、同工程其他 Board、其他工程记录和关联未知的返回行数量。当前工程内且文档 UUID 已观测的 Board 可逐个打开其原理图页，或打开 PCB；操作等待文档就绪、激活标签并核对工程及文档身份后重新读取。它只切换/打开文档，不修改设计。其他 Board 的器件、Pin、Pad、Net、图层与铜对象不会据此声称已读取。

该关系清单可导出 CSV，包含本次捕获的焦点文档、采集时间、Board 关系字段及各字段的 observed/unknown 状态；未知原因会随数据保留。CSV 不含其他 Board 的工程对象，也不证明已安装插件在真实 EDA 宿主中运行。

PCB 捕获中的板框 Polygon 现有独立轮廓示意，支持直线多边形及无旋转、无圆角矩形。它保留原始 SVG 坐标（Y 向下），与器件位置图分开，明确显示未支持和未知项；切换原理图或读取失败时清除旧轮廓。这只显示已捕获输入，不判定外框/孔洞关系、板框有效性、DRC 或制造要求，真实插件宿主仍待验证。

原生面板支持窄侧栏显示（最小 CSS 布局宽度 320px），器件统计、工程信息和内核连接控件会在窄窗口下自动换列。

### PCB 只读检查工具

在插件面板中点击 **重新运行 DRC** 会对当前焦点 PCB 调用嘉立创 EDA 原生详细 DRC，并显示状态、违规分组、计数和有限数量的明细。`incomplete`、API 错误或无效返回不会显示为通过。

DRC 结果可分别导出为 JSON 和 **DRC 明细 CSV**。CSV 包含工程/Board/PCB 身份、检查状态、时间、总数、已捕获/截断状态、规则分组以及全部已捕获违规行，不受明细搜索影响；坐标单位为 mil，API 未返回的可选字段标记为 `UNKNOWN:not_returned`。导出仅记录 EDA 返回结果，不执行修复，也不代表制造检查或功能通过。

如果某条 DRC 违规的 Pad 或器件 ID 唯一匹配当前捕获，可从违规行请求嘉立创 EDA 官方 Beta API 在 EDA 中选择该对象；其 Net 唯一匹配当前已观测网络时，也可从违规行直接高亮或取消高亮该 Net。高亮操作只影响画布显示，不修改 PCB 数据，也不证明铜几何连通或 DRC 已修复。对于违规行 obj1/obj2 的图元 ID，若在当前捕获铜图元中唯一匹配，也可请求同一 Beta API 选择对应铜图元；当两个对象都能唯一匹配到当前捕获且 ID 不冲突时，可一次请求选择两者，并分别读回确认两个 ID。对象缺失、重复或未知时不提供联选。选择或高亮可能影响当前画布状态，真实插件宿主行为尚未验证；API 返回成功或读回选择均不等同于 DRC 修复、铜几何连通或工程修改。

点击 **重新读取飞线** 会分页读取 EDA 当前 PCB 的原生 ratline 清单，显示未连接网络指示、两端对象、坐标与长度。若某端点 ID 唯一匹配已观测 Pad 并能唯一关联到器件，可定位到该器件中心示意；不会推导端点几何或创建走线。若端点 Pad ID 在当前捕获中唯一匹配，也可请求官方 Beta API 选择该 Pad，并读回选中 ID；只有读回包含该 ID 才报告已确认，否则标为未确认或读回不可用/失败。端点 Pad 的 Net 若唯一匹配已观测网络，也可从飞线行直接高亮或取消高亮该 Net；此操作只影响画布显示，不证明铜连通或 DRC 通过。上述 Beta 操作可能影响当前选择或画布高亮，真实插件宿主行为尚未验证。面板最多读取五页；遇到读取上限会标记结果不完整。读取后可点击 **导出已捕获飞线 JSON**，下载 `pcb-agent-captured-ratlines.json`；文件包含项目 UUID、Board 身份、PCB UUID、采集时间、飞线明细，以及 `complete` / `truncated` 状态。还可导出 **已捕获飞线 CSV**，下载同一批完整或部分捕获数据及其状态、报告总数和原始坐标；坐标单位未知，且导出不随界面筛选变化。若读取不完整，导出会保留截断标记，此时不能据此判断零飞线。只有完整读取显示 0 条，才表示 EDA 此次完整读取没有返回 ratline；这仍不证明铜几何连续性、制造或电路功能。

已捕获飞线还可按 Net 汇总并筛选，也可按 Net、飞线 ID 或端点 ID 搜索。截断读取的汇总只代表已捕获记录；筛选不会再次读取 EDA，JSON 导出仍保留全部已捕获明细。

面板同时展示器件锁定状态、原理图 Net 清单和 Pin-Net 声明、PCB 网络与禁布/约束区域 API 原值。Pin-Net 只在工程 UUID、器件 Unique ID 和 Pin 编号精确匹配官方 JLCEDA 网表时显示为已观测；普通 EDA 错误、歧义或缺少来源均保留为未知。约束区域的 RuleType 和 Polygon source 不被解释成已生效约束或已验证几何。

在“器件与连接对象”中可按位号、器件名或已显示的 Pin、Pad、Net 文本筛选条目，清空搜索恢复完整清单。原理图 Net 行会列出 Net 名称完全相同的已观测逻辑 Pin；未知 Net、空 Net 与重复 Net 名不会归类，搜索也可匹配这些 Pin 的位号、编号、ID 或名称。面板摘要分别显示本次捕获的非空 Net、空/无连接 Net、未知 Net、显式 NC 和 API Pin 数，未知不并入空 Net；这些计数不声称覆盖完整工程。此列表仅展示已捕获 Pin—Net 事实，不表示逻辑 Pin→物理 Pad 映射。PCB 的 Net 清单按已观测网络名精确列出物理 Pad，显示唯一确认的器件位号、Pad 编号、独立 ID 及 API 原始 X/Y、旋转、Layer 值；重复编号保留，未知字段或归属明确标注。每个 Pad 还可展开查看独立 ID 对应的 API 原始 shape/hole JSON；未知字段保持 `UNKNOWN:<reason>`，null 保留为 null，不推断单位、几何类型或制造含义。Net 搜索框也可按 Pad 的位号、编号、ID 或已显示原始值筛选，匹配的物理 Pad 会保留其 Net 行。唯一匹配的已观测 PCB Net 可从清单行在用户点击后调用嘉立创官方 Beta API 高亮/取消高亮，或通过 `selectNet` 请求在 EDA 中选择该 Net；操作前会重新核对当前工程与 PCB 文档。选择请求后读取当前选中 primitive ID，只有至少一个 ID 与本次已捕获的该 Net 图元匹配时才报告已读回确认；否则标为未确认或未知。Net 捕获可能不完整，因此不能据此证明整个 Net 均已选中、铜几何连通或 DRC 通过。选择可能替换或影响当前选择，真实插件宿主行为尚未验证。高亮仅为画布辅助，不修改 PCB 数据。Pad 原始坐标的单位与参考框架尚未验证。具有唯一器件归属的 Pad 可定位到预览中的器件中心，不代表 EDA 中选中了 Pad。这里显示的是已捕获成员，不推导 Pin→Pad 或验证铜连通。

PCB 清单可点击 **导出捕获的 Pad—Net CSV** 下载表格文件。导出覆盖本次捕获的全部 Pad，不随 Net 搜索筛选变化；文件包含工程/Board 身份、捕获时间、Pad 与 Net 覆盖状态、实例 Pad 原始 X/Y/旋转、原生 Pad 类型、原始孔偏移/角度、金属化状态及 shape/hole JSON，并以 `UNKNOWN:<reason>` 保留未观测字段。锁定状态仅在官方 Getter 返回布尔值时显示“已锁定/未锁定”，否则保留 unknown；CSV schema `/3` 的 `primitive_lock` 列导出同一事实。CSV 会把以公式符号开头的文本前置单引号，避免表格软件把器件字段当作公式执行。CSV 是当前插件 API 捕获的只读数据，可能不完整，不证明逻辑 Pin→Pad 映射、网络连通或制造检查通过；孔偏移单位和坐标框架、shape/hole 的几何类型和制造含义仍未知。真实 Pro 宿主中的锁定字段读取和插件运行尚未验证。

PCB-IR V1 会将可安全序列化的 Pad 原始 shape JSON 与字段证据一起保留；复杂对象或超过边界的内容维持 `unknown`。当前仍不从原始数组推导形状类别、尺寸单位或 Pad 坐标。

PCB Net 清单可导出为 **PCB Net 清单 CSV**（schema `/2`），包含本次捕获的网络名、API 原始长度 JSON、工程身份和 Net 捕获状态；长度数字与字符串类型分别保留，导出不受筛选影响。未知字段保留 `UNKNOWN:<reason>`，公式起始名称会转义；长度单位未验证，Net 名称或长度不代表实际铜连通。

“PCB 铜图元明细”可点击 **导出已捕获铜图元 CSV**，下载本次快照中的全部走线、圆弧、过孔、板框和覆铜边框字段，并附工程身份及各类捕获覆盖状态。导出不受搜索筛选或列表显示上限影响，不重新读取 EDA；几何 source 以 JSON 保留，未知字段使用 `UNKNOWN:<reason>`，坐标与宽度单位仍未知，不能据此推断板框闭合、铜连通、DRC 或制造结果。

PCB-IR V1 另将单独捕获的已生成覆铜填充记录映射为独立 `copper_region` 图元，保留填充 ID、父覆铜 ID、层和原始 fill 字段及来源证据；它与可编辑的覆铜边界分开保存。填充几何、坐标单位/框架和 Net/铜连通性仍为 unknown，图元 coverage 仍是 partial；该记录不证明铜连通或制造结果。

铜图元明细行可对唯一捕获 ID 的走线、圆弧、过孔、板框或覆铜边框请求 EDA Beta API 选中，并读取当前 selected primitive ID 确认。该操作只改变画布选集，可能影响现有选中对象；捕获完整性、几何、连通和 DRC 状态不会因此改变，真实插件宿主行为尚未验证。

器件清单可点击 **导出当前器件清单 CSV** 下载本次捕获的全部器件行，不受搜索筛选影响；CSV schema `/3` 保留工程身份、捕获时间、覆盖状态、位号/位置、器件类型原值、是否计入 BOM，以及 API 返回的库器件、封装库、制造商、制造商编号、供应商和其它器件属性。缺失项标为 `UNKNOWN:<reason>`。这些字段来自当前原理图页或 PCB 文档捕获，尚未做跨工程参数标准化；这不是完整 BOM，不含可信实时价格或库存，也不推断器件兼容性、采购成本或制造成本。

器件数量汇总按当前捕获文档统计；只有器件库和封装库的库 UUID、对象 UUID 均已观测时，才按完整库身份归组并显示数量与位号。缺少或无效身份的器件保留在未分类项中，同时区分本次捕获行数与 API 报告总数。可导出的汇总 CSV 只整理这些已观测身份和数量，不是完整 BOM；该汇总自身不含价格、库存，也不推断替代器件兼容性，采购评估请使用下方 BOM 成本方案。

**BOM 成本方案（Beta）**只处理当前原理图页。点击“从当前页 BOM 生成成本草稿”会选择 API 明确标为 `AddIntoBom` 的器件实例；同一器件在多个页的完整采购 BOM 尚未汇总。可按立创 C 编号或关键词从嘉立创器件库发现候选，但搜索结果不提供价格、库存或兼容认证。候选品牌由用户按明确来源录入，优先品牌列表只在成本或供应指标相同的候选之间打破平局，不覆盖电气、封装、温度、功耗、制造五项硬约束。需要逐项补充来源、币种、采购数量阶梯和更新时间的价格事实，并由用户核实上述五项兼容条件；替代候选只有五项均明确为 true 才可进入优化方案，unknown 不通过。同一候选可逐项记录多个数量起订阶梯，算法按本次实际采购量选择已达到的最高阶梯；没有适用阶梯时成本保持 `unknown`。价格及来源由用户提供，系统不验证报价真实性。结果分别给出原始、经济和稳定供应方案，逐项显示品牌事实及品牌平局理由；可选预算只评估总价，总价未知或币种不一致时显示 `unknown`，不估算汇率。成本方案 CSV schema `/3` 在方案行导出品牌列，并保留方案汇总预算状态与原因、币种和金额。成本草稿 CSV schema `/1` 支持导入和导出；回导保留价格来源、采购阶梯与 unknown，解析错误不会覆盖现有草稿。回导的事实仍由用户提供，兼容性只有经核实的布尔值才可能通过硬约束。所有结果仅供决策参考，不会自动替换或修改原理图器件。

PCB 器件条目会显示通过精确库身份读取的封装 Pad 定义。点击 **预览封装局部 Pad** 可查看局部 mil 坐标的尺寸示意，并点击或用键盘选择独立 Pad；`RECT` 显示矩形尺寸，其它形状只显示虚线尺寸框，未知几何列出跳过原因。画面按 X 向右、Y 向下使用原始旋转值，CAD 角度约定尚未验证；选择 Pad 时可查看已捕获的孔参数和图层 ID 原值，未知项保留原因；孔形状、孔位置/方向和板层轮廓不绘制，也不据此判定完整几何。也可按需请求嘉立创 Beta 官方封装渲染图，以查看 Pad 以外的封装图元；图片只用于视觉参考，不提供独立几何校验。下方的实例—封装 Pad 编号对照与 CSV 按唯一器件身份和精确 Pad 编号列出唯一、缺失、歧义和 unknown；覆盖不完整或编号字段未知时，不会把无法确认的 Pad 判为缺失或唯一匹配。只有唯一编号匹配时才比较实例与封装库的金属化布尔值及可确认的孔属性：圆孔比较类别和直径，槽孔比较类别、宽度和长度；方孔（库类型 `RECT`，实例类型 `RECT`/`SQUARE`）及圆角矩形孔只比较类别，尺寸保留为 unknown。双方明确无孔时标为无孔、尺寸不适用；其它未观测或不支持的字段保留为 unknown。孔的位置与方向不比较。这些对照不证明完整几何一致、Pin→Pad 电气绑定或制造检查通过；真实插件宿主运行仍待验证。

连续成功读取同一 PCB 时，插件按唯一器件 primitive ID 对照位号、API 原始 X/Y/旋转、层、镜像和锁定字段，并列出捕获中的变化、出现或未再出现的器件。unknown 字段不会推断为变化，重复/缺少 ID 的行无法配对；首次读取建立当前面板会话内的比较基线。差异行可在插件位置示意中定位，或对仍在当前捕获中唯一存在的器件调用 Beta API 选入 EDA 当前选集；选择可能影响既有选中对象，真实宿主行为尚未验证。该摘要只比较两份插件捕获，不证明变化由 PCB-Agent 执行、工程对象真实增删、保存成功或独立会话重开。

完成同一 PCB 的连续捕获后，可导出器件捕获差异 CSV（schema `/1`），包含两端工程/文档 UUID、比较摘要、逐字段变化、跳过字段和捕获时间；导出会防护公式起始内容。它记录的是捕获差异，不是 EDA 写入或保存回执。

Pin→Pad 候选与未引用 Pad 列表的搜索可匹配当前捕获的 Pad 原始 X/Y；坐标框架与几何锚点尚未验证，搜索结果不证明空间关系，也不建立 Pin→Pad 电气绑定。Pad 明细可按唯一 primitive ID 请求 EDA 选择该 Pad；这是官方 Beta API，调用前会复核当前工程和 PCB 文档，选择可能影响当前选中状态，请求后会读取选中 ID 并区分已确认、未确认和无法读取，真实插件宿主效果仍待验证。对于唯一匹配的已观测 Net，也可调用官方 Beta API 在画布高亮或取消该 Net；按钮只影响画布显示，不修改 PCB 数据，也不证明铜连通或 DRC 通过，真实插件宿主调用尚未验证。Net 清单行还提供“在 EDA 中选择该 Net”与“取消选择该 Net”（Beta）：选择后只有读回至少命中一个本次捕获图元才确认；取消选择后只有本次捕获的该 Net 图元 ID 全部不在选中集中，才确认该捕获范围内已取消选择。捕获可能不完整，因此不能证明整个 Net 已完全选中或取消选择，也不证明铜几何连通。操作前会复核当前工程、PCB 文档和捕获目标，真实插件宿主行为尚未验证。

当前焦点为原理图页时，还可导出 **逻辑 Pin—Net CSV**，包含 Pin 位号、名称、显式 NC 状态与经当前 API 网表唯一匹配得到的 Net；未能唯一匹配的 Pin 保留 `UNKNOWN:<reason>`。该文件只描述逻辑 Pin 与 Net，不推断物理 Pad 或 Pin—Pad 关系，也不代表 PCB 连通或电气验证通过。

PCB 图层区显示 API 原始 Layer ID、名称、类型与状态；缺失 ID 明确显示未知，不推断 ID 的含义。可点击 **导出已捕获图层 CSV** 下载本次快照中的全部图层字段、工程身份和采集时间；缺失字段保留为 `UNKNOWN:<reason>`，公式起始内容会转义，不触发新的 EDA 读取。图层区还会尝试读取 Beta `getStackup()` API，并原样展示物理层顺序、材料、厚度和介电字段；缺字段或接口失败均显示为未知。这些捕获现已映射到 PCB-IR V1 的独立 `physical_stackup` 字段，并保留原始行序、字段证据和 `physical_stackup` coverage。该模型切片通过软件定向测试和扩展包构建，但尚无真实宿主 API 调用；原生层 ID 仍与普通板层分开保存，因为两者的 ID 命名空间尚未实测确认。这不是已确认的板厂叠层、阻抗、DRC 或制造结论。

这些 DRC、网络、区域、叠层与飞线工具只读取当前活动文档；当前插件尚无可信机制将 IFrame 绑定到隔离工程路径，因此没有器件移动、走线、过孔或保存修改功能。真实安装和真实 Pro 4.1.126 运行仍是 G1 未完成门槛。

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

`pcb-agent validate-ir` 可离线校验 PCB-IR V1 文件，无需启动 EDA、插件面板或内核窗口：

```powershell
.\.venv\Scripts\pcb-agent.exe validate-ir `
  --input examples/pcb-ir-valid.json `
  --receipt local/cases/pcb-ir-valid.json
```

`pcb-ir-valid.json` 完全由合成测试数据生成，工程身份和证据引用都是虚构声明。有效模型返回 `valid`、退出码 0；语义错误返回 `invalid`、退出码 1；读取或解码错误返回 `unknown`、退出码 2。控制台及新建的 `local/` 回执包含诊断，回执绑定输入字节 SHA-256，并明确未访问 EDA、未写设计、未认证工程身份。该校验不证明证据来源、电气、DRC、制造或功能通过。

`pcb-agent export-kicad-ir` 可把原始 KiCad PCB 字节转换为经过 PCB-IR V1 模型校验的 partial JSON。转换直接解析原始文件并对同一字节生成 SHA-256；unknown 与 partial 状态会保留：

```powershell
.\.venv\Scripts\pcb-agent.exe export-kicad-ir `
  --input "D:\boards\controller.kicad_pcb" `
  --output local\controller-pcb-ir.json `
  --receipt local\controller-pcb-ir-receipt.json
```

JSON 与回执均为 `local/` 下的新文件，已存在时拒绝覆盖。回执记录输入/输出哈希、导出对象数量和 `partial` 范围。此转换不读取原理图、不验证网络电气连通、DRC、制造或 EDA 工程身份，也不访问 EDA；便携版命令和界面入口见[预览包快速开始](docs/preview-quickstart.md)。

`pcb-agent compare` 对一个离线捕获进行受限读取、哈希记录、身份预检和声明比较。可用 `--capture-manifest` 绑定输入来源文件的路径、大小、SHA-256 和可选 JSON pointer；`pcb-agent-g0-capture/2` 显式增加 Device 文件证据路线，验证器重读原始库观察、文件动作与归档并重算关联。manifest 只证明这些字节之间的对应关系，调用者填写的“来源”标签不证明文件由 EDA 实时产生；离线比较也不自行认证保存或独立重开。`--expected-replay` 用于对比一个已经登记的历史结果回执。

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

.\.venv\Scripts\pcb-agent.exe capabilities `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/research/cli-capabilities.json

.\.venv\Scripts\pcb-agent.exe observe inspect_environment `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/runtime/observe-environment.json
```

`capabilities` 只查询安装端 CLI 文档中固定的 API 能力目录，并将 `design_writes=0` 写入回执；文档声明不证明 API 在具体工程中调用成功，也不证明插件已安装。其它文档查询同样只说明安装端能够返回对应参考条目。必须继续检查 API 的业务返回、异步终态、工程文件和独立会话读回，才能判断实际设计操作是否成功。当前用户界面会话和 CLI 新建 headless 会话在运行模式上有差异；运行细节和能力状态见 [CLI/API 研究](docs/research/lceda-cli-research.md) 与[能力矩阵](docs/api-capability-matrix.md)。

`observe` 只能调用仓库内哈希固定的只读动作 `inspect_environment` 或 `inspect_project`，控制台结果会去除工程 UUID、会话路径和其他私有身份，并始终标记 `design_writes=0`。当前没有选中工程时会返回 `status=unavailable`，这是真实业务结果，不会被解释成读取成功。

无需手动复制 session ID，也可在本地启动器 GUI 中完成工程只读采集和分析：打开 **EDA 插件内核连接** 页的 **嘉立创 EDA CLI 只读诊断** 区，若 `lceda-pro.exe` 不在 PATH，先点 **选择 EDA 程序** 并选取本机 EDA 程序，再点 **只读采集并分析当前工程**。程序只处理唯一用户会话，且要求恰有一个 Board 和一个关联原理图页；多用户会话不会自动选择。成功后自动切到 **离线工程分析** 页，显示 PCB-IR 校验、清单和可用预览，并启用报告 JSON / 清单 CSV 导出。采集打开关联文档时可能切换 EDA 焦点，但不修改设计。该 GUI 路径仍调用本机 CLI 固定只读动作，不证明原生插件宿主运行或 IFrame 与工程可信绑定。

在唯一完整 Board 已经打开时，`capture-project` 会沿用同一组固定只读动作，读取 PCB、原理图、Pin、Pad、Net 和库声明，并输出脱敏的实际计数、身份比较和来源链摘要：

```powershell
.\.venv\Scripts\python.exe -m pcb_agent capture-project `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:/嘉立创EDA/lceda-pro/lceda-pro.exe" `
  --receipt local/cli-capture/result.json `
  --ir-output local/cli-capture/project-ir.json
```

该命令按当前工程实际数量运行，不套用 G0 固定工程门槛；可选 `--ir-output` 将捕获声明转换并校验为 PCB-IR，供启动器直接打开。已有六字段 `comparison-input.json` 也可由“离线工程分析”或 `analyze` 读取。独立 Pad、重复编号、网络与显式 NC 会保留，未知几何、原生文档身份和 Pin→Pad 绑定不会猜测补齐。输出属于 CLI 只读声明捕获，不能替代原生插件宿主读取、保存重开或写入验收。模型和原始证据仅保存在 `local/`，按私有 CAD 管理。

Windows 便携包通过 `Start-PCB-Agent.cmd` 将 `analyze`、清单/几何 CSV、`export-kicad-bundle`、`bom-cost`、`manufacturing-cost`、`placement-plan`、`placement-candidates`、`schematic-placement-candidates`、`routing-plan`、`routing-candidates`、`routing-ir-plan`、`autodesign`、`autodesign-ir`、`validate-ir`、`geometry` 和只读 EDA 诊断命令转交给控制台版 `PCB-Agent-CLI.exe`；原生预览界面由独立的 `PCB-Agent.exe` 启动。设计计划命令只返回确定性候选并写本地回执，不写 EDA。请先在便携包目录打开终端，并保持嘉立创 EDA Pro 正在运行。`observe inspect_project` 读取现有会话的当前工程摘要：

```powershell
.\Start-PCB-Agent.cmd observe inspect_project `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/runtime/observe-project.json
```

若当前会话有一个完整且唯一关联的 Board，可捕获只读声明并转换为 PCB-IR：

```powershell
.\Start-PCB-Agent.cmd capture-project `
  --session "<当前 CLI 会话 ID>" `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --receipt local/cli-capture/result.json `
  --ir-output local/cli-capture/project-ir.json
```

两个命令都调用安装客户端 CLI 中固定的只读动作，结果与回执写在便携包 `local/` 下；`capture-project` 打开关联文档时可能改变 EDA 焦点，但不修改设计数据。工程摘要和 PCB-IR 含私有工程信息，请勿公开提交。它们是 CLI 只读读取与转换，不代表原生插件宿主运行、IFrame 工程身份绑定或保存重开验收。`doctor`、`help`、`sessions`、`capabilities`、`doc` 和 `compare` 仍可在源码 Python CLI 环境使用；此便携入口只额外开放上述两项真实工程读取命令。

真实工程操作经内部 `FixedRuntime` 的固定动作、精确目标、副本登记、任务会话和持久化围栏执行；当前 G0 成功仅适用于本次核验的目标与参数，不承诺任意工程兼容。不要将私有工程、网表、真实 UUID、会话标识、账号信息或原始回执放入 tracked 文件；现场证据保存在 Git 忽略的 `local/`。

## 真实 G0 采集与旧格式兼容

在已确认的目标会话中，使用 `tools/run_g0_regression.py --device-file-index` 显式选择 `/2` 文件索引路线。该开关属于真实采集runner，公共 `pcb-agent compare` 通过 `--capture-manifest` 读取已生成的 `/2` 证据。运行前须准备 ignored `local/` 下的私有目标JSON，包含当前工程的 `project_uuid`、`board_name`、`pcb_uuid`、`schematic_uuid`、`page_uuid`；值来自精确工程身份观察，不能按名称猜测。输出目录必须尚不存在且其父目录已在 `local/` 下，目标/输出不得通过链接跳出工作区。以下PowerShell命令在仓库根目录执行，私有值由本地输入提供：

```powershell
$g0Session = Read-Host "已确认目标的EDA会话ID"
$g0Target = Read-Host "local下私有目标JSON路径"
$g0Output = Read-Host "local下尚不存在的证据目录路径"
.\.venv\Scripts\python.exe tools/run_g0_regression.py `
  --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" `
  --session $g0Session --target $g0Target --output $g0Output `
  --prefix capture --device-file-index
```

runner会切换精确文档焦点并重新读取声明、实例和库文件，不修改设计几何，也不执行保存或重开。比较通过时退出0并输出计数和摘要；比较失败退出1，输入或执行异常退出2。它自身的 `native_save_verified` 与 `independent_reopen_verified` 保持false，保存及独立重开仍须另外联合核验。上述完整业务路线已在本次授权目标实测通过，命令参数另经本地 `--help` 核对；公开仓库不包含可用于任意板子的私有目标样例。

不传 `--device-file-index` 保留旧 `pcb-agent-g0-capture/1` getter路线，离线比较继续兼容 `/1`；不会自动回退、静默升级或改写旧结果哈希。本目标旧Device getter的8组、24次Error仍然失败，显式 `/2` 只通过独立文件索引证明精确关联，owner与通用Pin→Pad仍为unknown，`.elibu`保持opaque。新旧路线的证据范围见[架构合同](docs/architecture.md)和[G0验收](docs/g0-acceptance-report.md)。

## 验证和发布状态

本地基础检查：

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

GitHub Actions 在 Windows 和 Ubuntu 上运行 Python 单元测试、六份 Node 合同测试（含 Device 文件读取）、编译检查、wheel 内固定动作哈希核验、三个文档案例及工作树/历史发布扫描。仅修改 `AGENTS.md`、根目录 `README.md` 或 `docs/**/*.md` 的 push/PR 会跳过这套完整检查；代码、测试、Schema、构建/依赖配置和工作流变更仍会触发，手动 `workflow_dispatch` 始终运行。CI 只验证软件合同和仓库内容，不会启动嘉立创 EDA，也不能给真实板子签核。

当前 Pro 4.1.126 的精确云目标已导出为 6,482,920 字节归档并分块导入登记原生副本。新的 `pcb-agent-g0-capture/2` 真实采集和完整比较为 PASS；联合核验重新计算来源链、14/84/96/19/8 与实例身份，复核原始 save、旧任务会话关闭、新独立会话打开、readiness 以及当前 19 文件清单/大小/SHA，确认保存、独立重开与磁盘完整性。采集 runner 自身的 save/reopen 标志保持 false，只有联合验收回执确认这两项为 true。

Device 文件路线核验 8 个精确组合，分别保留 3 个默认 Footprint 与 5 个原理图显式覆盖。此前 getter 的 24 次 Error、旧完整比较 FAIL 和早期导入路径失败原样保留；文件路线通过不表示 getter 恢复。库 owner 与通用 Pin→Pad 映射仍为 unknown，`.elibu` 保持 opaque。实时 Source 与原生磁盘记录不等价仍如实报告；当前 G0 验证的是声明一致和全部原生文件未变，不宣称两种序列化表示等价。

G0 最终 push CI 为 [run 47910697464](https://github.com/hajimi1214/PCB-Agent/actions/runs/47910697464)，精确绑定冻结提交 `3bdd1a2c8aa445b3c98b0c797270206236ff2a06`，Windows Python 172/172、Ubuntu Python 169 通过并合理跳过 3 个 Windows 专属用例；两平台 Node 各 235/235，构建、隔离 wheel 安装、动作哈希、三个文档案例和公开/历史扫描均成功。较早的 `f55fa9e` workflow_dispatch run `47902305146` 也成功，但不能替代最终冻结提交的运行结果。本地预检和首提交历史故障见 [G0 验收报告](docs/g0-acceptance-report.md)。

此前同 SHA 的 run `47900777368` 是 GitHub Actions 启动失败（`jobs=[]`），不是测试失败；原 run rerun 返回 HTTP 403 且没有 attempt 2。GitHub Actions 事故从 `2026-12-07T19:29:21Z` 创建，`19:32:19Z` 更新为队列/执行延迟调查，相关历史保留在本地回执。

最终真实采集回执 SHA-256 为 `702c2c6913a161d7e694053ca4df76c0ee27daeaa91e443d9481e8dc5d4119ac`，联合 G0 验收回执 SHA-256 为 `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`。工程验收 PASS、软件预检和远端交付状态分别报告；历史批次结果与具体限制见 [G0 验收报告](docs/g0-acceptance-report.md)。

## 来源、许可证和赛事

本项目来源于 [hajimi1214/PCB](https://github.com/hajimi1214/PCB)，源审查基准提交为 `3f7712a78d2478a82b8379d508c33fb77213727b`。原仓库、工作树和 Git 历史保留；新仓库采用逐文件筛选迁移，没有复制旧 Git 对象图。每个已迁入源资产的来源、SHA-256、转换和许可状态登记在[迁移清单](docs/migration-manifest.json)；审查分类见[旧项目代码审查](docs/legacy-code-audit.md)和[迁移报告](docs/migration-report.md)。

原项目所有者未为自有代码选择开源许可证；新仓库也没有自行添加许可证。所有者已授权这次迁移，但该授权不等于一般性的公开再分发许可。第三方代码、CAD 工程、文档和数据仍需分别核对各自的许可证。仓库公开可见不等于已取得开源许可。

项目负责人在 G1 目标中确认已报名工具生态赛道。2026-12-08 已读取[赛事 FAQ](https://oshwhub.com/article/article_lmhssouw)、[选题灵感库](https://oshwhub.com/article/article_lmecuseu)、[四层板 AI 设计教程](https://oshwhub.com/article/article_lbarnkya)、[六层板 pix-esp32-p4 项目页](https://oshwhub.com/li-chuang-kai-fa-ban/project_tboybngb)、[活动主页](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)与[项目许可协议](https://oshwhub.com/page/license-agreement)。FAQ 表示工具生态赛道在无大模型时也应可用；赛事材料要求公开 GitHub 源码、中文 README、目标验收表、连续真实开发记录、至少 3 个可运行测试案例和演示视频。README 与将来的视频发布说明使用活动主页“统一参赛话题”栏列出的正式话题：**#嘉立创EDA AI生态热身赛**。

官方 CLI 四层徽章教程及 `easyeda/using-easyeda-cli-to-design-pcb-with-ai` 提供公开参考流程；固定 Git tree 未发现 LICENSE。一次共享代理的部分克隆查询可能按需缓存了教程仓库 blob，未打开、解码、复用或提交 CAD；对象库已按可能含未授权 CAD 的隔离证据冻结，不能再读取或发布。六层项目页面显示 MIT，同时附有仅限学习交流与研究、不可商业使用的平台知识产权声明；只可按私有非商业研究边界考虑，禁止重新分发。两者将作为“已知公开基线”记录，不会进入陌生工程盲测样本。具体来源、获取范围、技术差异、评测分级与未解决许可事项见[赛事补充研究](docs/research/competition-update-2026-12-08.md)。这些补充不替代也不降低 [G1 原 12 项核心门槛](docs/g1-acceptance-report.md)，不代表 G1 已通过；项目自有许可证仍未由负责人选择，因此当前不能完成赛事公开开源交付。

## 文档

- [架构](docs/architecture.md)：工程核心、Agent、EDA adapter 和独立验证边界。
- [路线图](docs/roadmap.md)：G0 里程碑和未完成事项。
- [迁移报告](docs/migration-report.md)：来源、许可证、模块取舍与迁移状态。
- [能力矩阵](docs/api-capability-matrix.md)：Pro 4.1.126 文档声明、实测和 unknown 的区分。
- [G0 验收](docs/g0-acceptance-report.md)：证据级别、当前判定和阻塞项。
- [G1 计划](docs/g1-plan.md)：按依赖拆分的当前阶段研发路线。
- [G1 架构](docs/g1-architecture.md)：插件、工程核心、协议、模型与几何模块边界。
- [G1 验收台账](docs/g1-acceptance-report.md)：12 项强制门槛的当前状态与证据索引。
- [赛事补充研究](docs/research/competition-update-2026-12-08.md)：官方规则、CLI/通用 Agent 对比、基线许可、分级评测与防数据泄漏要求。
- [研究目录](docs/research/)：嘉立创 API/CLI、算法和赛事来源及限制。
