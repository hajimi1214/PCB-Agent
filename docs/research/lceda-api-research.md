# 嘉立创 EDA 扩展 API 与文件格式研究

主来源：[嘉立创 EDA 扩展 API 指南](https://prodocs.lceda.cn/cn/api/guide/)、[官方 API 参考](https://prodocs.lceda.cn/cn/api/reference/pro-api.html)、[Pro CLI AI 指南](https://prodocs.lceda.cn/docs/cli-for-ai.md)、[Pro 文件格式](https://prodocs.lceda.cn/cn/format/index/)。

## 查询规则

本机 Pro 4.1.126/CLI `4.1.126.e878aa07` 为本批观察版本。每个 `doc api` 与 `doc format` JSON 单独检查布尔顶层 `ok`，再检查 `value` 类型；原始响应只写在忽略的 `local/research/`。API 文档、运行时类型、method existence、一次实际 invocation 和工程业务通过分开记录。

## 首批 API 面

本机 API 文档已查询 PCB_Document、PCB_PrimitiveComponent、PCB_PrimitivePad、PCB_ManufactureData、SCH_Document、SCH_SourceDocument、SCH_SourcePin、LIB_Device 与 SYS_FileManager。以下重点方法签名已取得：

- `PCB_Document`：`save`、`importChanges`、`getRatlines`、`startAutoRouting`/`getAutoJobStatus`/`cancelAutoJob`、`begin/commit/rollbackCommandGroup`。
- `PCB_PrimitiveComponent`：`getAll`、`get`、`modify`；`PCB_PrimitivePad.getAll`。
- `PCB_ManufactureData`：`getNetlistFile`、`getGerberFile`、`getPickAndPlaceFile`。
- `SCH_Document.waitForAllDocsConsistent`；`SCH_SourceDocument.getPersistState/waitForPersistReady`。
- `SCH_SourcePin.getGeometry`、`LIB_Device.get`、`SYS_FileManager.importProjectByProjectFile`。

这些结果是 4.1.126 查询文档证据；上表中任何设计方法均未在新仓库运行。

## 首批格式观察

`TSchAttr` 说明 `Device`/`Symbol`/`Footprint` 的 value 是关联工程文档的 header UUID，`DeviceName`/`SymbolName`/`FootprintName` 是 JSON 值对象；`parentId` 的解释取决于宿主类型。`TSchPin` 的图页 Pin 运行时派生，符号模板 Pin 属性通过 Pin primitive 身份关联。`TMSchComponent.attrs` 保存 JSON 字符串类属性。`TMDevice.source` 和工程库选择器不是同一身份域。

坐标、Y 轴、单位、angle convention、Pin/Pad id、重复物理焊盘、ticket/client/tombstone 都需逐类解析。完整工程格式语义未研究完，不直接用手写 EPRJ3 作为第一条工作流。

## 官方 SDK、网关和插件

当前先采用已安装 Pro 客户端内置 CLI；它覆盖运行时签名查询和现有编辑器会话。扩展 SDK 及官方 HTTP/WebSocket gateway 适合需要可安装扩展或兼容浏览器场景，但其运行时、engine constraint、许可证和与4.1.126兼容性需要分别查证。新仓库本轮没有安装或发布扩展，也没有将第三方源码纳入包。
