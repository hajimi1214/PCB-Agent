# PCB 算法与开源实现研究摘要

研究边界：**PCB 的实际板框、器件/焊盘、层、网络、装配和制造条件，与芯片物理设计的 standard cell placement / global routing 不同。** DREAMPlace 等芯片布局优化器可以提供稀疏优化与 GPU 数值计算经验，但其 cell/pin/row density 数据模型不等于 PCB courtyard、pad、过孔和工艺限制；不能把它直接接入板级设计。

## 方法适用范围

| 方法 | 合适问题 | 迁移条件与限制 |
|---|---|---|
| Constraint-based / legalization | 板框、禁布、器件 clearance、连接器和机械约束 | 必须以真实几何和单位表达；hard fail 不可被软分覆盖 |
| Force-directed / graph clustering | 早期功能分区、连通性聚团 | 只生成初始意图；长连线和密度不足以证明可布线 |
| Simulated annealing | 离散旋转/位置候选和多目标权衡 | 需硬门、固定 seed 复现、合法化与独立检查；单板结果不构成泛化 |
| B*-tree / sequence pair | 专用无重叠矩形放置问题 | PCB 非矩形封装、多层 Pad、keepout 和禁区需要扩展表示 |
| A* / Lee maze | 2D/多层网格细节路由 | 格点、扩展代价、铜 clearance 和换层过孔成本必须校准实际 EDA |
| PathFinder / negotiated congestion | 多网络迭代避拥塞路由 | 多轮冲突反馈不是电气正确性；要留布线和 via 预算 |
| Genetic / multiobjective Pareto | 多布局候选组合及不同 tradeoff | 必须用真实约束与独立 verifier；种群多样性不能代替可行率 |

## 工具与论文证据状态

旧项目已整理 KiCad/FreeRouting、CADET、PCBWorld、PCBRouteAgent、RAC、OmniLayout/OmniRouting、Whole-Route、AutoDMP、DREAMPlace 与 PCBSchemaGen 线索。这里先迁移自己的总结，不复制论文 PDF、第三方工程或本地原文快照。旧资料对每种来源的读入深度不同：有的读全文，有的只查摘要/题录；应查阅来源清单后才引用具体指标。

- **KiCad**：可从开源 PCB EDA 比较板结构、规则和 CLI，但要按固定版本与许可证审查；source file success 不等于 JLCEDA Pro roundtrip。
- **FreeRouting**：DSN/SES 是常见边界；导入/回写网络、层、过孔、约束和区域必须做完整 roundtrip 验证。
- **CADET / Whole-Route / PCBWorld**：公开研究展示特定组件布局/路由协同或有约束的总线任务；测试对象与得分协议有限，不能宣称普适 MCU 四层板能力。
- **AutoDMP / DREAMPlace**：核心研究面向 VLSI 芯片放置；适合借鉴解析优化与并行数值，不能当作 PCB 机械/网络/DFM 解法。
- **Lee / A* / negotiated congestion**：算法教材和 FPGA/VLSI 文献能建立候选搜索基础；算法名称不等同于在 Pro 上的 DRC/布线验证。

## 研发方法

所有规划器应在同一冻结问题、已知 geometry、净表和规则包上比较。分别报告 hard-feasible rate、SCH-to-physical PAD_NET 差异、DRC/ratline、via、长度/拥塞目标与运行资源。留失败案例与独立 holdout。AI 负责抽取和解释具名约束；确定性求解器产生候选；EDA native engine 和独立校验器检查候选。G0 完成前本仓库不实现或宣称自主布局/布线。
