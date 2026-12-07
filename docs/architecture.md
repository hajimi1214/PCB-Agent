# 架构

## 设计原则

1. **电气事实归结构化工程数据。** 原理图、工程 netlist 和每个物理 Pad/net 记录是连接基线；图片和模型生成文字不覆盖该事实。
2. **核心模型不依赖 EDA 产品。** 单位、坐标框架、文档身份、符号引脚、物理 Pad、网络和规则条件统一在内部模型表示；嘉立创的 UUID、Pro 属性和文件日志格式只放在 adapter。
3. **结果带证据状态。** 字段可标记 observed、derived、candidate、unknown、conflict 或 unsupported。缺失证据不会被默认成通过。
4. **写入受限且可恢复。** 只允许固定操作、精确目标、已记录前后状态和隔离副本。未知/超时结果先读回恢复，不盲目重放。
5. **不同检查分别报告。** 网表一致、引脚/焊盘绑定、铜几何、DRC、制造和功能结果不是一个总分。

## 模块边界

```mermaid
flowchart LR
    U[用户与 Agent Runtime] --> W[任务 / 计划 / 审批]
    W --> C[PCB 核心模型与电路理解]
    C --> R[约束与证据注册]
    R --> P[布局 / 布线求解接口]
    C --> A[EDA 适配层]
    R --> A
    P --> A
    A --> E[嘉立创 Pro / 后续 KiCad]
    E --> V[独立工程校验器]
    V --> L[版本化本地证据]
    V --> W
```

| 层 | 负责 | 不负责 |
|---|---|---|
| 任务与 Agent Runtime | 用户目标解析、问题拆解、候选解释、向用户请求缺失输入 | 确定性几何、最终电气真值 |
| PCB 核心 | 项目、文档、器件、Pin、Pad、Net、图元、规则和来源模型 | 嘉立创私有数据结构 |
| 电路理解 | 多页原理图连接图、电源/时钟/接口结构和功能关系 | 未经证据支持的 Pin→Pad 映射 |
| 约束系统 | hard/soft、适用范围、来源、单位、版本、unknown 原因 | 通过软分数抵消硬违规 |
| 求解接口 | 产生布局/布线候选、可行性与目标分量 | 直接写入 EDA 或冒称候选已验收 |
| EDA adapter | 版本能力、文档/工程读取、命令转换、受限 action、save/readback | 作为系统通用数据模型或唯一 verifier |
| 独立 verifier | 重读结果并核对来源、身份、电气多重集、几何、规则与输出 | 改写事实以得到 pass |
| 经验库 | 记录特定来源、条件、通过与失败案例 | 替代厂商规则或制造约束 |

## 目前的代码边界

- `src/pcb_agent/core/model.py`：从原项目迁移的单位、项目、Board、原生记录、网络、Pad、Pin、证据和状态数据类型；以迁移清单的源码 SHA 绑定。
- `src/pcb_agent/adapters/lceda/connectivity.py`：从原比较器抽取的 Pro 原生声明比较逻辑。它不负责解析任意库包，也不证明铜几何连通。
- `src/pcb_agent/adapters/lceda/cli.py`：新实现的只读客户端，允许 `doctor`、`session list`、`doc api`、`doc format`；不得执行 `invoke` 或任何写命令。
- `src/pcb_agent/__main__.py`：本地只读 CLI 和离线比较入口；证据只写到被忽略的 `local/`。

这些模块不是完整 EDA 适配器、布局器或布线器。G0 尚需原生 project/document 读取、实例绑定、native netlist/物理 Pad 捕获、保存、独立会话重开及按目标工程重做整体验收。

## 数据合同

- 长度使用有量纲的 `Quantity`；单位换算在输入与 EDA 边界执行。
- 每个 `Coordinate2D` 必须包含明确 `frame_id`；来自不同框架的值不得直接比较。
- `PinPadBinding` 记录来源与状态；相同编号只能作为 vendor rule candidate，除非实际源/实例绑定和物理 Pad-net 读回完成。
- 多个相同逻辑编号的物理 Pad 保留不同物理对象 ID，不做 set/dict 折叠。
- 证据记录工具、版本、目标标识、输入哈希、输出哈希、调用时间、业务结果和限制。私人原件及精确回执只留本地。
