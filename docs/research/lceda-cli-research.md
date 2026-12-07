# 嘉立创 EDA Pro CLI 研究

参考：[官方面向 AI 的 CLI 指南](https://prodocs.lceda.cn/docs/cli-for-ai.md)、[扩展 CLI 人类指南](https://prodocs.lceda.cn/cn/api/guide/cli.html) 和本机 `lceda-pro --help`、`doc api`、`doc format`。

## 官方指南摘要

- CLI 内置于 Windows Pro 客户端；浏览器版本没有该 session/bridge 能力。一个编辑器窗口对应一个 session，`open` 可创建 session，后续命令绑定 session ID。
- CLI 的顶层封套有 `ok`；仅有 `ok=true` 不代表设计操作业务成功。读取 `invoke` 时另检查 `value` 和真实目标状态。
- 官方推荐本地 `.eprj3`，但本地文件和正在运行的客户端双向同步；不得在客户端打开时同时直接改工程文件。
- `SCH_SourceDocument`、`SCH_SourcePrimitiveComponent`、`SCH_SourcePrimitiveWire` 等 API 用于原理图源数据工作流。写入后 Source 持久化、画布一致、项目树加载与页面就绪是不同屏障。
- 文档提示如与安装版本不一致，以当前 `--help`、`doc api` 和 `doc format` 为准。

## 本机 4.1.126 观察

`doctor` 返回连接和版本通道确认；`session list` 读到两个活动 session，未创建、关闭或切换。安装版的 13 类/格式和19个关键方法查询外层 `ok=true`。已保存的查询包括 PCB 文档保存、导入变更、ratline、native routing job、命令组、Component/Pad readback、netlist/制造导出、Schematic topology、Source persistence、Device lookup 和本地工程导入的接口文本。回执路径、时间与每份摘要哈希见 ignored `local/research/cli-4.1.126/query-manifest.json`、`method-query-manifest.json`。

实际执行 `lceda-pro --help` 得到进程退出码0及3717字节 stdout，但不是JSON封套。指南通用描述与运行现象不同，因此能力登记为 `unsupported_or_unknown`；原始流只保留在 ignored local。

## 未验证

`doc api` 对方法签名查询不执行方法。当前未在新仓库连接一个目标工程调用 import/save/DRC/route/order，不根据类型声明声称它们实际可用。下一步应先建立与私有来源绑定的隔离工程运行证据，检查每个动作的业务结果及重开读回。无项目 Source-Pcb 接口、登录/云账号服务、制造下单权限、关键信息云端传输等仍为 unknown。
