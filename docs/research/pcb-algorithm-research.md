# PCB 自动布局布线、开源 EDA 与 AI 研究

研究批次：2026-12-07。本页只依据一手文档、官方仓库和有版本的作者论文；不把作者指标当本项目复现。来源URL、读取深度、固定版本、SHA和许可见 [source-index.json](source-index.json)。本批未安装或执行 KiCad、Freerouting、DeepPCB、AutoDMP、DREAMPlace；没有上传私有PCB或调用商用路由服务。

## 结论

当前最有工程价值的路线是**约束化计划 + 确定性候选生成 + 原生EDA执行 + 独立验证**。嘉立创已有的保存、图元、路由作业、DRC与制造导出应优先复用。PCB布局/布线算法解决局部优化问题，任何单一HPWL、A*、模拟退火或模型评分都不能替代完整电气、几何和制造验收。AutoDMP与DREAMPlace面向IC物理设计，适合借鉴优化思想，直接移植到PCB的成本很高。

## 工具、版本、许可与集成成本

|技术|研究到的事实与成熟度|许可与部署成本|本项目适用范围与缺口|
|---|---|---|---|
|[KiCad](https://www.kicad.org/)、[CLI 10.0](https://docs.kicad.org/10.0/en/cli/cli.html)|成熟开源PCB EDA；官方CLI提供PCB DRC、SCH ERC/网表和Gerber/钻孔/坐标/STEP等导出。开发者文档推荐IPC API，旧SWIG pcbnew Python接口进入弃用路径|官方仓库COPYING/LICENSE为GPL-3.0；单文件可能GPL-3.0-or-later，符号/封装/文档的许可另核验。外部进程集成中等；嵌入/链接与再分发需逐依赖许可审查|首个未来adapter可依赖CLI与IPC，保留native geometry/DRC；当前未装机或验证JLCEDA roundtrip|
|[Freerouting](https://github.com/freerouting/freerouting)|成熟外部PCB自动布线器，README明确DSN输入、SES输出，CLI/GUI/HTTP/MCP、离线模式；本批固定master commit `ed809d24661f2b340ae17234f7ffc349ca7e6227`，README提及2.5.0，Java运行建议25|仓库LICENSE为GPL-3.0，托管API条款与本地引擎分开；本地Java+DSN/SES适配成本中等，云端另需服务授权/数据政策|可作候选router及对照，但必须比较导入/导出网络、层、via、规则、区域及原生DRC；当前没有Pro DSN/SES往返证据|
|[DeepPCB商业服务](https://deeppcb.com/)|InstaDeep的学习型路由引擎；官网当前主张接收已放置PCB，保护人工关键网，检查叠层/差分/网类并路由其余；列EasyEDA Pro/STD、KiCad/Altium等格式路径|本批未找到开放引擎源码许可；按商业服务/企业集成评估。官网提公开云、私有云、本地企业部署与Custom API/MCP，但接口合同、数据使用边界和复现权限仍需核实|可研究第三方路由对照；没有上传本项目、没有测量其DRC/成功率。采购/API/数据策略成本高且未知，不作为G0依赖|
|[AutoDMP](https://github.com/NVlabs/AutoDMP)|NVIDIA的DREAMPlace-based macro+standard-cell placement，结合多目标Bayesian参数优化；2023 ISPD。README指定DREAMPlace commit `b8f87eec1f4ddab3ad50bbd43cc5f4ccb0072892`，其他版本未测试；GPU测试为DGX A100 compute8.0|固定AutoDMP commit `866a1cb286a0c037ddf27feeeea1e12b68c9161c`；LICENSE为Apache-2.0，含PORTIONS BSD notices，不能简化为无第三方义务。需C++/CUDA/PyTorch、调参资源和IC基准|借鉴MOBO、placement参数搜索与资源预算；不能直接表达PCB courtyards、孔位、双面器件、pin-to-pad/制造规则。迁移成本高，不纳入G0运行依赖|
|[DREAMPlace](https://github.com/limbo018/DREAMPlace)|VLSI global/legal/detailed placement；CPU与可选GPU；官方README提供4.1相关BB step/two-stage macro flow，并含2026 timing研究线索|固定master commit `4adf954dfce83712c4cbee541b5208ca315fda11`；顶层BSD-3-Clause，子模块/数据另审；编译依赖PyTorch、Boost、CMake、C++ ABI和可选CUDA，环境成本高|借鉴可微线长/密度与GPU算子；cell row/density/legalization模型不等于PCB几何/装配和回流约束；不得把论文芯片加速比当PCB收益|
|[PCBWorld](https://github.com/LGAI-Research/PCBWorld)、[论文v4](https://arxiv.org/abs/2607.05915v4)|作者将KiCad PNS/DRC封装成headless逐动作环境，论文含679个开放板；旧已读README为PCBWorld1.2.2/KiCad9.0.8/Python3.12+|环境README称BSD-3、KiCad引擎GPLv3，各板独立授权；本批复核旧全文摘要/哈希，未安装|可借鉴engine-grounded benchmark和状态反馈；与KiCad10文档不是同一运行版本，不直接驱动Pro|
|[KiCad-Autoplace](https://github.com/DTU-EKB/KiCad-Autoplace)|独立插件，旧审查固定commit `12bb5556fc5c1db287285425aea49a1d79dc8ffa`：多seed、courtyard overlap优先、crossings/HPWL分数秩、FreeRouting finalist复排|MIT已由旧LICENSE/README哈希记录核验；不是KiCad上游内置能力。适配与基准成本中等|可借鉴硬门在前、并发完成顺序无关、真实路由复排；未重跑作者相关性/节省指标，不能证明Pro兼容|

GPL许可义务取决于具体分发/链接/衍生方式，进程边界不是自动豁免；本页只记录项目声明，不作法律裁定。任何复用都需保留原LICENSE/NOTICE并单独检查子模块、基准板和数据许可。

### DeepPCB同名消歧与性能证据

商业 [DeepPCB](https://deeppcb.com/) 与 [tangsanli5201/DeepPCB](https://github.com/tangsanli5201/DeepPCB) 不是同一用途。后者README是1500对PCB图像、6类缺陷标注的数据集（缺陷检测），不提供PCB自动布局或布线引擎。不能用图像检测仓库的开源状态证明商业路由引擎开放。

商业官网列6层SAMD51和4层USB-C PD等展示，并明确“critical nets were routed by hand first”；“minutes instead of days”、路由百分比、时间/人工作时估计均为厂商展示，不是本项目独立测试。官网当前强调敏感DDR/RF/紧阻抗线路由工程师保留、团队负责制造签核，不能解释为通用全自动整板验收。公开价格页本批可读：1小时$30、10小时$280、30小时$800（USD、税另计），试用30分钟/1板/最多4层/150airwire/100组件；付费公开档到8层/1200airwire/1000组件。只是抓取时报价，企业部署/API/MCP合同与结算语义未确认，不是已授权消费。官方Help进一步写EasyEDA Pro接受`.epro`，`.epro2 coming soon`，因此首页“EasyEDA Pro支持”不能推断本项目epro2可直接往返。

官方[PCBWorld benchmark报告](https://deeppcb.com/benchmark/pcbworld-bench-deeppcb-results/)称D3-A为92/99、D3-B为24/30 attempts；D3-B是10板各3次，并非30个独立板。作者明确几乎全是双层，不能说明密集多层能力；引擎时间与其他论文预算并不一致，不能直接按表格排速度。官方[Policies](https://deeppcb.com/privacy/)说明网站材料归InstaDeep/许可人，并描述PCB-Assistant prompts/history/board context可送往第三方LLM（Google/Anthropic等）；该网站条款不是所有企业合同，数据边界需单独签核。本项目没有上传数据或调用服务。

## 算法适用问题与工程边界

|方法|能够解决的子问题|PCB工程化条件|证据与局限|
|---|---|---|---|
|Lee / wavefront / maze|有限离散空间可达性和最短路径搜索|线宽+clearance膨胀、层/via状态、禁布、拓扑和非负成本；栅格越细资源越大|[Lee1961 DOI](https://doi.org/10.1109/tec.1961.5219222)；旧登记仅书目，未读取该论文全文、不引用实验数值|
|A*|用启发式降低路径扩展|启发式为真实成本下界才有相应最优性条件；多层过孔、斜角、net-class需要一致代价|[Hart等1968 DOI](https://doi.org/10.1109/tssc.1968.300136)；书目核验，算法适用性为一般工程分析|
|Negotiated congestion / rip-up-reroute|多网络争用资源的迭代协调|当前/历史拥塞惩罚、重布顺序、容量、via/层代价；最终仍由原生几何DRC|[PathFinder1995 DOI](https://doi.org/10.1109/fpga.1995.242049)来自FPGA，旧仅书目，不能当PCB产品性能证据|
|Simulated annealing|器件离散旋转/位置的多目标搜索|先拒硬违规再优化软分、明确seed与时间预算；合法化和独立几何检查|适合几十至数百器件候选，但规模和质量须测；无本项目当前G0自主布局结论|
|B*-tree / sequence pair|矩形无重叠及相对布局表示|PCB非矩形包络、双面、孔/keepout、接口朝向与多pad需扩展|2024多约束PCB论文仅摘要，不能据其数值选型|
|Force-directed / graph clustering|功能块聚团、早期全局placement初态|连通图/电源树与具名anchor/分区约束；之后必须合法化和route反馈|HPWL/密度是代理，无法保证窄通道、回流、去耦完整回路或制造|
|Pareto / MOBO /多目标搜索|参数/候选之间的真实取舍|固定问题、规则、预算、可行率和全部目标；硬条件不可由权重抵消|AutoDMP可供参数搜索方法参考；PCB需要自己的成本/几何模型|
|Constraint programming / SMT / CP-SAT|具名相对关系、连接器/机械、组约束和局部精确计划|未知约束阻断、单位一致、来源签核、独立solver/verifier|约束表达比框架堆叠更先；求解器不能补齐缺失工程输入|

A*/Lee一次连通路径不是多端网络布线解；按Steiner树近似或端点连接拆分后的局部路径仍可能引起全局拥塞。差分对、等长、回流、阻抗和电源载流属于额外工程条件，不能靠网络名或代理分“猜”出。

## 国内外近期PCB/Agent研究

本节复核了旧项目有版本来源登记、研究正文中的结果/局限摘要与原件哈希；本批未重新阅读全部论文原文。原文不提交到新仓库。下列数字均标为**作者报告**，并保留板类、规则和版本边界。

- [CADET v1](https://arxiv.org/abs/2611.16913v1)：从原生KiCad action demonstrations训练BC+PPO，作者构建10万双层合成实例。在141块D3-B测试板上作者报告CADET@1 clean-pass67.2%、FreeRouting@1为65.6%、RouteDemos-PPO为38.0%；论文同时说明评估是双层、最多100pad，FreeRouting routability更高/过孔更少。可借鉴可执行示范和独立oracle，不能预测本项目四层MCU成功率；仓库README许可BSD-3但数据逐板许可未全审。
- [PCBRouteAgent v2](https://arxiv.org/abs/2611.08175v2)：LLM全局计划+KiCad PNS局部执行+有界恢复。评估分128块D2合成、99块D3-A、D3-B/D3-C各10板；作者大板clean-pass下降，展示“55连接全通但USB D+/D-分别布线”的失败。说明基本连通/DRC不能替代接口专项条件；代码README称BSD-3，外部模型/板库仍需额外依赖与费用。
- [Whole-Route v1](https://arxiv.org/abs/2610.35601v1)：针对BGA-to-BGA DDR总线，用CP决定crossing/layer变化、LP实现几何、规则审计反馈cuts/拥塞。作者两个真实DDR3设计+合成总线，明确尚未长度匹配、端点估计局部、板数少；这是专项解法，非通用router。论文称开源但旧研究没有独立取得全部代码/许可证。
- [OmniLayout v3](https://arxiv.org/abs/2607.03261v3)与[OmniRouting v1](https://arxiv.org/abs/2608.04434v1)：作者语料1681个EAGLE设计，原理图耦合关系/几何/可布线性评估。解析/渲染/checker属于作者自建管线；原生Pro兼容、数据实际发布和逐板权利未复核，不把加载率、专家相似度和clean-pass混成一个指标。
- [RAC v1](https://arxiv.org/abs/2610.20935v1)：模型提交具名关系和意图，realizer给几何，独立verifier反馈；作者98个任务/6seed的90.9% mean clean-pass受其realizer/verifier覆盖约束。架构模式可参考，数值不外推。
- [PCBSchemaGen v2](https://arxiv.org/abs/2602.00510v2)：原理图生成、datasheet schema、pin-level verifier与有限修复；227 real-IC任务/22领域，作者81.3% Pass@1是结构谓词范围，不包括布局、SI/EMC/热或硬件功能。
- [Component-Centric Placement v1](https://arxiv.org/abs/2602.23540v1)：九块内部板、固定主器件、离散附近被动器件，比较SA/DQN/actor-critic。适合局部去耦问题启发，不支持通用多功能块MCU泛化结论。

2024多约束placement、2026现代placement、ACO/D3QN/SER-NET/ST-GAT旧来源仅题录/摘要；本阶段不引用其性能数字或声称已复现。这些研究论文的模型、数据、引擎和版本不同，不能横向拼一个“最佳AI PCB算法”排行。

## 统一评测与架构建议

输入冻结：精确原理图/PCB Pad-Net真值、完整封装/机械几何、板框/孔/keepout、层叠与制造规则、接口和器件约束、EDA/router版本、seed和预算。盲测优化器不得看到人类参考布局、走线或人工最终答案。

先报告hard-feasible rate与unknown，再报告实际route completion、完整ratline、fresh DRC、差分/时序/电源/装配专项检查、长度/过孔/层切换、运行时间/峰值内存/模型成本和人工干预。使用holdout板和失败案例，不用平均线长掩盖未完成网络，不用放宽规则提高成功率。

模型负责电路理解、具名约束抽取、任务拆解、策略选择和失败解释；确定性核心负责单位/几何、合法化、候选搜索、规则评估与比较；EDA adapter负责原生执行和保存；独立verifier负责重开后的对象/Pin/Pad/Net与几何/规则证据。学习系统只能从已签核经验提软建议，不得覆盖电气、机械和制造硬条件。

G0仅迁移基础模型/声明比较与执行/验证骨架；本页没有把算法研究标成布局布线实现。任何G1实现仍需在G0全部核心验收通过后另行启动。

## 置信度

工具的用途、顶层许可、官方CLI/源码合同：**高**，由官方README/许可证/固定commit交叉核验。作者论文指标与范围：**中**，有版本化全文与结果段但本仓库未复现。当前Pro互操作、商业服务性能及四层板收益：**低**，没有本机往返和独立工程测试；下一步是冻结公开可授权样本、执行原生roundtrip与同预算基准。
