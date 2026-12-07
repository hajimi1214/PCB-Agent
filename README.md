# PCB-Agent

PCB-Agent 是一个面向嘉立创 EDA 专业版的证据驱动硬件工程项目。核心工程模型保持厂商无关；EDA 适配层负责解释原生数据和受限执行；独立校验器比较原理图、PCB、物理焊盘与网络事实。

本仓库于 2026-12-07 建立。现在处于 **G0 迁移与架构重建** 阶段。已迁入工程事实模型和原理图/PCB 声明比较器，新增只读官方 CLI 适配器及三份可运行的合成比较案例。嘉立创 EDA Pro 4.1.126 的 `doctor`、会话列表和 32 份 API/格式文档查询已在本机实际执行。旧项目的 Pro 4.1.100 G0 原始捕获经迁移后的比较器离线重放，选定结果字段与历史比较相同；当前仓库尚未在 4.1.126 新客户端重采真实工程，不能据此宣称迁移验收完成。

本项目源自 [hajimi1214/PCB](https://github.com/hajimi1214/PCB)。源仓库和历史完整保留。由于其公开历史包含本地 CAD/运行文件、非 GitHub noreply 的提交邮箱及凭据样式文本，本仓库只迁入逐文件审查过的安全快照，不复制旧 Git 对象图。每个迁入文件在 [迁移清单](docs/migration-manifest.json) 中记录源提交、源/目标 SHA-256、变更与许可状态。自动化测试和发布扫描已进入 GitHub Actions。

原项目未选择开源许可证，本仓库也没有自行声明代码许可证。公开可见不等于获得代码或第三方设计的再分发授权。

赛事公开页要求公开源码、中文 README、目标验收表、至少三个可复现测试案例，并要求仓库保留真实持续的开发记录及标签 `#嘉立创EDA AI生态热身赛`。该页同时声明作品须在赛事期间新立项，已有项目不接受直接参赛。PCB-Agent 是从已有 PCB 项目迁移的独立研发工作，**赛事资格未确认**；README 不把迁移历史包装成全新技术起点。

## 安装

需要 Python 3.11 或更新版本，以及 Windows 上已安装的嘉立创 EDA 专业版客户端。安装不需要账号令牌或 Python 第三方运行依赖。

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
```

真实 EDA 证据必须写入 Git 忽略目录 `local/`，不提交工程文件、网表、UUID 清单、账号信息、会话凭据或原始官方网页快照。

## 运行

只读检查当前客户端连接、版本和结果通道：

```powershell
.\.venv\Scripts\pcb-agent.exe doctor --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" --receipt local/runtime/doctor.json
```

查询安装版本的 API 文档；每份原始 JSON 回执保存到 `local/`：

```powershell
.\.venv\Scripts\pcb-agent.exe doc api --class-name PCB_Document --method-name getRatlines --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" --receipt local/research/get-ratlines.json
.\.venv\Scripts\pcb-agent.exe doc format --class-name TSchAttr --executable "D:\嘉立创EDA\lceda-pro\lceda-pro.exe" --receipt local/research/schematic-attributes.json
```

文档查询只表示 CLI 顶层 `ok` 和参考条目可读，不表示方法在某个工程执行通过。设计 API 调用还必须检查 `value` 的业务结果及实际工程读回。

## 可复现案例

三个独立输入位于 [`examples/`](examples/)。全部使用合成元件、Pin、Pad 和网络；不包含私人 CAD 或真实 EDA 回执。

```powershell
# 案例 1：重复编号的多个物理 Pad 与同一网络一致，预期 pass / 退出码 0
.\.venv\Scripts\pcb-agent.exe compare --input examples/valid-duplicate-pads.json --receipt local/cases/valid.json

# 案例 2：一个物理 Pad 的网络错误，预期 fail / 退出码 1
.\.venv\Scripts\pcb-agent.exe compare --input examples/wrong-pad-net.json --receipt local/cases/wrong-net.json

# 案例 3：浮空 Pin 没有显式 NC，预期 fail / 退出码 1
.\.venv\Scripts\pcb-agent.exe compare --input examples/missing-explicit-nc.json --receipt local/cases/no-nc.json
```

也可运行针对单元测试：

```powershell
.\.venv\Scripts\python.exe -m unittest tests.test_cli tests.test_connectivity -v
```

这些案例检查声明级数据逻辑，不能代替真实工程、DRC、物理连通、制造或功能验收。

## 目标验收表

| G0 项目 | 验收门槛 | 当前状态 |
|---|---|---|
| 项目/工程身份 | 精确工程、Board、SCH、PCB、文档和版本回执 | 4.1.126 只读 CLI 可运行；迁移目标工程身份未绑定 |
| 器件与引脚 | 14 个器件、84 条逻辑 Pin | 旧项目 Pro 4.1.100 有记录；新仓库/4.1.126 未回归 |
| 物理焊盘 | 96 个物理 Pad，重复编号逐个保留 | 合成逻辑覆盖；迁移工程未回归 |
| 网络 | 19 个网络、8 个显式 NC；SCH/PCB/实时 Pad 多重集无差异 | 旧项目历史记录通过；新迁移回归未执行 |
| 保存与独立重开 | 原生 save 返回确认，新的 EDA 会话独立重读对比 | 旧项目历史记录通过；迁移工程/新版本未通过验收 |
| 安全与可追溯 | 不上传秘密、私有 CAD；提交和回执哈希可复核 | 初次安全扫描已完成；后续每个里程碑重扫并推送 |

## 研发记录

每个可核实里程碑都会在新仓库单独提交并推送。日期、测试输出、版本、输入哈希和迁移来源按真实发生时间记录，不重写历史日期。

更完整的范围见 [架构](docs/architecture.md)、[路线图](docs/roadmap.md)、[官方能力矩阵](docs/api-capability-matrix.md)、[迁移报告](docs/migration-report.md)、[G0 报告](docs/g0-acceptance-report.md)、[首个里程碑验证记录](docs/verification/m0-migration-foundation.json) 与 [研究目录](docs/research/)。

#嘉立创EDA AI生态热身赛
