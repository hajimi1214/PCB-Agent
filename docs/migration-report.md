# 迁移报告

迁移开始时间：2026-12-07（本仓库创建后第一轮）。

## 来源与历史

- 来源：[`hajimi1214/PCB`](https://github.com/hajimi1214/PCB)，原路径 `D:\Github项目\PCB`。
- 已取证源提交：`3f7712a78d2478a82b8379d508c33fb77213727b`，分支 `codex/g1-pad-frame-hardening`。
- 迁移方式：安全扫描后从精确源提交提取经过审查的三个代码/测试文件；工程模型原样迁移，比对器仅提取九个比较函数，测试只替换模块 import。每项源/目标字节数、SHA、变换和许可见 [`migration-manifest.json`](migration-manifest.json)。
- 历史方式：原仓库没有改写。没有把旧 commit 图复制到新仓库，因为可达历史含本地 CAD/第三方工程及运行资料、一个非 noreply 作者邮箱和凭据样式文本。迁移仓库以真实新提交记录安全筛选和具体迁移时间，不伪造旧日期；原始 Git bundle 仅在被忽略的 `local/` 留存以便核对。
- 许可证：原项目没有 `LICENSE`，`THIRD_PARTY.md` 也说明自有代码未选许可证。当前代码迁移只由同一项目负责人明确要求执行；新仓库未擅自声明代码许可，也未将第三方 CAD、SDK 或文档正文复制进来。

## 公开发布前检查

新增的 `tools/audit_publication.py` 扫描 Git refs 可达对象（含删除文件历史）及工作树；只保存规则名、文件相对路径、行号、对象/字节哈希，不将匹配的敏感值写入报告或终端。

扫描旧仓库所有本地 refs 发现：

- 多处 `local/` CAD 与运行记录，以及二进制源档案/截图，不适合重新迁入新公开仓库。
- 有凭据样式的测试 URL/字符串命中规则。可见的当前用例位于客户端验证测试里，形态是 `127.0.0.1`、`site.invalid` 和显式 `leak` 测试字样；历史版本仍不复制。
- 作者/提交者元数据含一个非 GitHub noreply 邮箱。完整旧历史不复制，报告不记录邮箱值。
- 另有公开第三方 CAD 内容本身带作者/版权信息；尽管输入案例原文标为公开，仍受各自权利约束，故不迁移原工程文件。

源提交、分支及 dirty 工作树都检查过；完整清单和摘要仅位于 ignored `local/publication-screening-*/`。公开发布前对新目标再扫一次，人工复核所有命中。

本仓库第一批目标文件有 0 个筛查命中。`local/`、EDA 工程/文档/封装数据库、秘密文件、原始网页 snapshots 均在目标 `.gitignore` 中。启发式扫描不能证明没有任何秘密，逐次提交前仍须复查 diff 和扫描回执。

## 已迁移与未迁移

已迁移：单位及证据状态数据结构、PCB/原理图声明比较器函数和同一比较器的合成测试。新建了只读 Pro CLI 层，保护 `ok` 检查和有限 command allowlist。

未迁移：EPRJ/EPRU/ELIB 私有工程与离线样例，旧账户运行回执、API token 或个人路径，历史项目完整 snapshots，自动布局/G1 实验实现与失败证据，任何原始第三方 PCB 设计。旧报告中的真实 G0 4.1.100 验收只作为来源事实摘要保留，不计作新仓库的 Pro4.1.126 回归。

迁移比较器继续保留它的窄范围：声明级组件/Pin/Net 与全部实时 Pad/net 比较；它不证明铜图形连通、DRC、制造、功能或通用库 pin/pad 绑定。

## 当前验收

`pcb-agent doctor` 在 Pro 4.1.126 返回 `connected/versionMatch/resultChannel = true`，并有完整 ignored 回执。当前 `session list` 返回两个会话，均未由迁移工具关闭。安装版本下 13 项 API/format 类查询和 19 项 API 方法查询顶层 `ok=true`；原始 JSON 仅保存本地。另有一个错误大小写类名查询正确记录为 unknown，不把查询失败伪报成功。

将旧项目 G0 运行 `279202533dba40eebc6d4f3d3d9a8bbd` 的本地原始数据作为离线回放输入：逐份核对 source receipt、原生 SCH/PCB 网表、实时 PCB 模型、实时 SCH Pin 和绑定清单哈希，再用迁移后的比较器重算；选定结果字段与旧比较器回执相同。结果为14组件、84逻辑 Pin、96物理 Pad、19个非空 Net、8个显式 NC，状态 pass；摘要仅写入 ignored `local/replay/legacy-g0/summary.json`。这是 Pro 4.1.100 已捕获数据的离线算法一致性，不是 Pro 4.1.126 新运行、保存或独立重开验收。

三个合成比较案例输出分别为 pass、fail（错误 Pad 网络）、fail（缺少显式 NC），共21项定向单元检查通过。脱敏结果在[里程碑验证记录](verification/m0-migration-foundation.json)。这些结果验证迁移逻辑，不将旧版实测冒充新仓库的真实 EDA G0。

截至本报告日期，G0 迁移验收状态为 **未完成**。尚未在 Pro 4.1.126 重采真实 SCH/PCB/实时 Pad，也未完成迁移工程 save 和独立新会话 reopen。目标板测试证据通过前不能宣布 PASS，也不能进入 G1。
