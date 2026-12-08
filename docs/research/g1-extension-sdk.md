# 嘉立创 EDA 扩展 SDK 与 CLI Skill 研究

研究日期：2026-12-08

目标客户端：嘉立创 EDA 专业版 4.1.126；CLI/Bridge `4.1.126.e878aa07`。既有只读探测结果为 `connected=true`、`versionMatch=true`、`HALF_OFFLINE`。SDK 固定提交为 `53b8e442452a064418e84ed0abf91f789e3160e2`，只读克隆位于被忽略的 `research/g1-native-extension/snapshots/easyeda-api-sdk/`；CLI Skill 主分支在研究日的 SHA 为 `becfd43ab17d6456d0d42347324ac88e72c54651`。本研究核对了上述固定源码、官方开发/用户指南，以及当前安装版的窄范围 `doc api` 输出；没有安装或运行扩展，也没有对 EDA 工程执行写操作。

## 结论

结论：官方 SDK 可构建并导入原生扩展，4.1.126 安装版帮助声明了扩展 RPC、IFrame 和需权限的 WebSocket 接口；G1 架构选择的 `SYS_WebSocket` 可作为 Python Core IPC 候选，但扩展生命周期、权限放行、IPC 握手、断连恢复和 IFrame 桥接仍须通过真实扩展运行验证，CLI Skill 则只负责驱动桌面客户端 CLI，不是扩展运行时或生产 IPC。

## 依据

### 官方声明与适用版本

| 结论 | 来源与关键内容 | 版本/状态 |
| --- | --- | --- |
| SDK 构建依赖与许可证 | [官方 SDK 固定提交](https://github.com/easyeda/easyeda-api-sdk/tree/53b8e442452a064418e84ed0abf91f789e3160e2)的 `package.json` 声明 SDK 1.6.31、Node `>=20.17.0`、`npm run build` 和 `@jlceda/pro-api-types ^0.4.29`；SDK `README.md` 声明 Apache-2.0，并说明生成 `.eext`。 | 适用于固定提交 `53b8e442452a064418e84ed0abf91f789e3160e2`。Node 版本是构建工具链要求，不能据此推断扩展运行时为 Node。 |
| 类型包需单独锁定 | [npm registry](https://registry.npmjs.org/@jlceda%2fpro-api-types)于访问时将 `@jlceda/pro-api-types` 的 `latest` 标为 0.4.30；SDK 固定提交声明的依赖范围为 `^0.4.29`。 | Registry 查询日期为 2026-12-08。范围和最新版本不等于锁文件实际解析版本，集成时应固定 lockfile 与 npm 完整性摘要。类型包元数据为 Apache-2.0。 |
| 扩展入口与菜单绑定 | SDK [`extension.json`](https://github.com/easyeda/easyeda-api-sdk/blob/53b8e442452a064418e84ed0abf91f789e3160e2/extension.json)通过 `entry`、`activationEvents`、`headerMenus` 与 `registerFn` 配置入口和菜单回调；[`src/index.ts`](https://github.com/easyeda/easyeda-api-sdk/blob/53b8e442452a064418e84ed0abf91f789e3160e2/src/index.ts)展示 `activate(status?: 'onStartupFinished', arg?: string)` 导出。 | 仅为 SDK 1.6.31 模板与示例；模板 `engines.eda: ^3.2.0` 不能证明客户端 4.1.126 的兼容门槛，函数导出也不能单独证明该客户端实际调用了它。 |
| 正式包与开发热更新隔离 | SDK [`build/packaged.ts`](https://github.com/easyeda/easyeda-api-sdk/blob/53b8e442452a064418e84ed0abf91f789e3160e2/build/packaged.ts)将包写到 `build/dist/<name>_v<version>.eext`；[`build/dev.ts`](https://github.com/easyeda/easyeda-api-sdk/blob/53b8e442452a064418e84ed0abf91f789e3160e2/build/dev.ts)建立 `localhost:59394` WebSocket，推送重新打包的 `.eext` 文件。 | 固定 SDK 提交源码。59394 是 SDK 热更新开发通道，不能复用为生产 IPC。 |
| 安装、权限与发布 | [官方 AI 初始化指南](https://prodocs.easyeda.com/docs/how-to-start-for-ai.md)和[扩展使用指南](https://prodocs.easyeda.com/en/api/user-guide/using-extension.html)说明通过 **Advanced → Extension Manager → Import** 导入；在 **Installed** 中选择扩展管理启用与权限。Marketplace 发布还需账户和审核步骤。 | 用户指南含专业版界面流程；官方扩展文档中未找到 CLI 安装、更新或卸载接口。安装、权限 UI、升级和 Marketplace 发布均未在本机验证。 |
| CLI Skill 的职责 | [官方 easyeda-cli-skill 固定提交](https://github.com/easyeda/easyeda-cli-skill/tree/becfd43ab17d6456d0d42347324ac88e72c54651)指导 Agent 使用桌面客户端内置 CLI，先检测版本，再以 `--help`、`doc api`、`doc format` 发现当前能力；README 要求 CLI 客户端至少 4.1.70，推荐 4.1.118+，并注明浏览器版不支持 CLI。 | 主分支 SHA 于 2026-12-08 通过 `git ls-remote` 读取；Skill 仓库 Apache-2.0。它提醒自身文档可能落后，应以安装端输出为准。 |

### 当前安装端查询

### 本机 SDK 打包函数实测

目标插件 bundle 先由项目脚本生成，随后在隔离于 `local/` 的临时 SDK 1.6.31 staging tree 中运行固定提交 `53b8e442452a064418e84ed0abf91f789e3160e2` 自带的 `build/packaged.ts`。所用源输入为 `extension/extension.json`、`extension/iframe/*` 与项目生成的 `extension/dist/index.js`；临时 `.edaignore` 排除 SDK 源码、工具链、测试与元数据。SDK packager 返回成功，生成 28,424-byte `.eext`，SHA-256 `b490c1f1edb87bb398e01af540ff567fcbb7150a5d83849e5e9ee7bf3fbfa8bb`，ZIP 中恰有预期的 9 项资源，Manifest UUID 与项目源文件相同，且 9 项成员的字节均与 staging 输入一致。完整本机回执位于忽略目录 `local/g1-sdk-build-test/`。

初次 SDK packager 实测覆盖固定 bundle；后续在隔离目录按官方 SDK 锁文件完成完整 `npm ci --offline` 与 `npm run build`，由官方 SDK esbuild 0.24.2 重新编译冻结项目提交 `dff484579f5c4966e5a47f810f4180d2efae67d8` 的源码，并由官方 packager 生成 28,427-byte `.eext`。忽略目录 `local/g1-sdk-build-retry-20261208-r1-evidence/project-sdk-artifact-verification.json` 记录 9 项包成员与输入字节核对，回执 SHA-256 `993130f5b6a21ead95f1cfb945e2888d1eb56e478a2132366e72ca70a3171470`；产物 SHA-256 `4b0cba1b6f4ace8cbb77a3b0de7eb12416119bad53e6fbdf239506b5c28f1600`。该成功包不包含本次新增的 `iframe/edit.js`，也没有由 Pro 导入器安装；本次 10 项资源包构建另通过项目脚本验证。不能将完整 SDK 构建写成真实客户端兼容或插件运行通过。

4.1.126 安装端窄范围 `doc api` 查询的顶层 `ok` 均为 `true`。这证明安装端帮助包含这些签名，不代表扩展包已经加载或对应调用已在真实运行时成功。

| 能力 | 安装端声明 | 结论与未验证项 |
| --- | --- | --- |
| IFrame | `SYS_IFrame.openIFrame(htmlFileName, width?, height?, id?, props?)`：异步，返回 `boolean`，标记 beta；仅扩展包可用。 | 可作为插件界面入口；该类帮助没有消息收发方法，不能据此认定 IFrame 和扩展主上下文可直接通信。 |
| 扩展内 RPC | `SYS_MessageBus.rpcCall(topic, message?, timeout?)` 与 `rpcService(topic, callbackFn)`。 | 属于扩展内 topic/RPC 接口；尚未验证真实扩展中的服务注册、超时、异常和重启行为。没有证据证明它能直接连接 Python Core。 |
| 扩展到本机 WebSocket | `SYS_WebSocket.register(id, serviceUri, receiveMessageCallFn?, connectedCallFn?, protocols?)`、`send(id, data, extensionUuid?)`、`close(id, code?, reason?, extensionUuid?)`。`protocols` 为可选字符串或字符串数组；`send` 数据类型为 `string | Blob | BufferSource`。安装端帮助未提供可依赖的 register 返回字段，连接状态通过回调判断。 | 官方接口文档要求用户授予 **External Interactions** 权限，否则操作会抛错；活跃连接复用同一 ID 时，新注册参数不会替换旧连接；未注册 ID 的 send/close 会报错。真实授权、连接、断连与重连仍未测。 |
| WebSocket 身份认证 | `protocols` 是可选字符串或字符串数组；接口没有自定义 HTTP headers 参数，官方文档没有保证子协议值可作为身份认证。 | 与 [G1 架构的数据通道合同](../g1-architecture.md)一致：必须有应用层版本握手、认证、目标身份校验、消息 schema、期限与失败关闭行为；不能把 WebSocket `protocols` 当成已验证 token 机制。 |
| 本机服务进程 | 在安装端帮助中检索 `process`、`launch`、`permission`、`external interaction`，没有发现扩展启动本地进程的公开 API。 | 这是针对当前帮助的检索结果，不证明私有或未来接口绝不存在。不能假设扩展可用 `child_process`、Node `fs`、任意磁盘访问或主线程浏览器能力。按 G1 架构由单独用户态 launcher 管理 Python 服务生命周期。 |

### 4.1.126 隔离会话的写 API 可见性探测（2026-12-08）

在一个没有当前工程的 half-offline CLI 会话中，固定只读环境/API 枚举列出 `pcb_PrimitiveComponent.modify/get`、`pcb_PrimitiveLine.create/get`、`pcb_PrimitiveVia.create/get`、`pcb_PrimitivePolyline.create/get/getAll` 与 `pcb_Document.save`；固定观察动作 exit code 为 0，同期 Bridge 健康端口不可用。另通过安装端 `doc api` 逐项查询得到：`PCB_PrimitiveLine.create` 为 public，参数含 `net`、`layer`、起终点和可选线宽；`PCB_PrimitivePour.create` 与 `modify` 的安装端文档结果均为 `ok=true`，但标记 beta。固定环境枚举只列出了 `pcb_PrimitivePour.getAll`，未列 create/modify，因此覆铜写方法仍没有运行时可调用证据。查询记录保存在忽略目录 `local/g1-runtime/api-signatures/`；文档签名和方法枚举均不能替代真实调用、写后读回或持久化。

器件移动参考 [`PCB_PrimitiveComponent.modify`](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivecomponent.modify.html)：本机 4.1.126 帮助快照声明 `x`、`y`、`rotation` 字段并标记 `beta`，文档要求修改后重新 `get()` 读回；这不是实际调用结果。覆铜边界参考 [`PCB_PrimitivePour.create`](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivepour.create.html) / [`modify`](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivepour.modify.html)：本机 `doc api` 分别返回 `ok=true` 且 `visibility=beta`，create 需要已有网络名、铜层和 `IPCB_Polygon`。直接填充参考 [`PCB_PrimitiveFill.create`](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivefill.create.html) / [`modify`](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_primitivefill.modify.html)，目前只确认官方页面声明为 BETA，尚未从本机帮助证实。`rebuildCopperRegions` 官方参考标注 ADD since EDA v5，不外推到当前 4.1.126。[`PCB_Document.save`](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_document.save.html) 文档声明返回 `Promise<boolean>`，`true` 也不能替代文件或服务端持久化核验。任何写入门槛仍须在登记隔离副本里进行唯一尝试、重新查询对象、验证保存结果并用独立会话重开。

官方 [IFrame 指南](https://prodocs.easyeda.com/en/api/guide/inline-frame.html)及 [`SYS_IFrame` 参考](https://prodocs.easyeda.com/en/api/reference/pro-api.sys_iframe.html)描述 iframe 打开接口；[`SYS_MessageBus`](https://prodocs.easyeda.com/en/api/reference/pro-api.sys_messagebus.html)和[`SYS_WebSocket`](https://prodocs.easyeda.com/en/api/reference/pro-api.sys_websocket.html)分别描述 RPC 与套接字 API。官方参考目前没有定义 IFrame 与扩展主上下文的消息契约。另一份 [easyeda-api-skill 固定提交](https://github.com/easyeda/easyeda-api-skill/tree/36158848849402b99e5dca41e9e951bb163654f2)指导 IFrame 访问 `eda` 并用 `SYS_Storage.getExtensionUserConfig(key)` / `setExtensionUserConfig(key, value)` 共享数据；安装端帮助能查询 Storage 方法签名，但没有证明 iframe 桥接行为。由于本机扩展未安装测试，该说法暂列为待验证；官方 API 参考和本地 `doc api` 签名是当前契约依据。

### CLI 与插件运行时的边界

官方 CLI Skill 通过桌面客户端桥接 `invoke` 调用编辑器 API，并使用 `doctor`、`mode query`、`session list` 和逐步查询 `doc api`/`doc format`。当前安装端版本与 bridge 匹配且已连接，运行模式为 `HALF_OFFLINE`。这些结果支持 CLI 作为研发和 Agent 控制面；它们不证明扩展已安装，也不证明扩展可启动 Python 服务、连接 IFrame 或调用同一组权限受限 API。

对现有 G1 设计的落点是：按[架构合同](../g1-architecture.md)，继续以官方 `SYS_WebSocket` 作为 Extension → Python Kernel Service 的候选传输，使用应用层握手完成认证和版本协商；以独立用户态 launcher 管理内核进程。SDK 的 59394 仅做开发热更新。每个方法都必须在 4.1.126 真正加载扩展后测试权限拒绝/放行、URI/ID、数据类型、超时、连接复用、断连/重连和错误回执；在完成之前，能力矩阵应保持“文档/安装端帮助通过，真实扩展运行未验证”。

项目许可证仍未由负责人选择。SDK、CLI Skill 与 `pro-api-types` 的 Apache-2.0 只适用于各自项目，SDK 模板 `extension.json` 预填的许可证不是 PCB-Agent 的授权决定；商标使用也需遵守 SDK README 的说明。

## 置信度

**中高。** 固定 SDK 提交、官方文档和本机 4.1.126 帮助对构建路径、扩展接口签名及 CLI 边界相互印证，文档层结论置信度高。扩展安装、激活、权限和 IPC 的真实调用尚未执行，相关产品能力只能记为未验证。完成真实最小扩展安装与端到端握手后，再更新 [API 能力矩阵](../api-capability-matrix.md) 和 G1 验收台账。


### 当前十项资源的完整 SDK 构建

2026-12-08 冻结项目提交 `f1615dada88b6f94a293fefb1f7ae8734ff187c5`，在独立 staging 使用官方 SDK 1.6.31 固定提交及锁定依赖执行完整 `npm run build`，退出码 0。十项资源包为 34,291 bytes，SHA-256 `1fd32834d5e2b1d6c0d0940218d5edbe499fd74dfb312e66fc6b2b87403e7328`，成员逐项匹配冻结源码或官方编译产物。验证回执 SHA-256 为 `4fcfa5054bae41a163bbf6899115a1edfa61e01980575da0b339dafa7114d54e`；原件保存在忽略目录。此包包含编辑执行器，但尚未安装或验证真实宿主行为；不包含冻结提交之后的持久化改造。
