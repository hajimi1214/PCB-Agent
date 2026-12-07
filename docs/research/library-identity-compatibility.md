# 器件库查询选择器与归属身份兼容核查

核查日期：2026-12-07。执行范围是旧回执、新回执、安装端已保存文档和固定源代码的只读分析；本核查没有调用 EDA，也没有改变工程、比较输入或绑定回执。

当前结论：第二里程碑显式Device文件索引路线已完成真实G0联合验收 **PASS**，详情见末节。以下按批次保留getter故障、诊断和早期失败；getter本身仍失败，owner与通用Pin→Pad仍unknown。

## 问题现象

Pro 4.1.126 的一次真实采集中，8 组 Device/Footprint 查询记录均标记未解析，最终影响14个实例。完整比较返回 `fail`，原因都是 `Exact Device or Footprint library item did not resolve`。同批声明比较得到14个PCB器件、84个原理图逻辑Pin、96个物理Pad和8个显式NC；缺失/额外器件、缺失/额外Pad、网络差异、无法解释的NC及原生物理Pad网表差异均为0。

此处 `fail` 必须保留。API执行成功、UUID命中与完整绑定验收通过是三个不同事实。

## 根因分析

证据链如下：

1. 新版调用方从原理图活体绑定提取 `device_library_uuid`、`symbol_library_uuid`、`footprint_library_uuid`，随后把这些字段传入[固定查询动作](../../src/pcb_agent/adapters/lceda/actions/verify_component_library_bindings.js)。动作的 `matchesItem` 将任一十六进制库标识同时视为返回条目的**必需归属库**，要求 `item.uuid` 和 `item.libraryUuid` 都相等。
2. 已保存的新查询尝试中，Device、Symbol、Footprint分别都在8组中命中过精确目标UUID；归属相等则都是0组。Device命中的返回条目没有 `libraryUuid`，Symbol/Footprint通过工程库查询入口命中时返回的所属库与原理图所带来源库不同。动作因此将命中结果拒绝，并继续尝试其他库；最终的 `*_found=false` 并不表示“没有任何精确UUID命中”。
3. 旧 Pro 4.1.100 成功回执有相同的8组Device/Footprint UUID，8组均解析成功。旧8组Device返回的所属库原本就全部缺失；旧Footprint所属库逐组等于新版通过工程库入口命中时的所属库。旧回执的动作脚本哈希与审查提交中的脚本哈希不同，且旧动作脚本正文未保留。因此旧结果能证明该版本曾对相同UUID对返回成功，却不能证明它按哪条owner/selector逻辑成功；“4.1.126改变了owner行为”仍未证实。
4. 本次PCB活体14个Device实例、14个Footprint实例的命名空间都等于当前目标工程身份。原理图14个对应Device的来源库均不等于当前工程身份。两组字段具有不同来源，不能把前者或工程库选择器直接解释成后者的归属认证。
5. 固定源代码中的旧G0捕获流程从PCB活体模型提取库命名空间，并拒绝同一UUID对的命名空间冲突；其工程创建验证器则仅接受精确 `device_uuid` / `footprint_uuid` 两字段。这些代码说明源版本中各入口的合同，但因旧实际运行动作哈希不同，不能当作历史运行实际执行了这些代码的证据。不同入口的合同也不应被合并成一项通用owner保证。

因此，已复现的直接原因是本次调用方把原理图上的**来源库命名空间**当成强制返回归属，并与查询选择器及返回条目所属库混用。它足以解释当前14条异常。旧版显示相同UUID曾解析成功，但缺失的旧动作正文和不同的动作哈希意味着历史成功的精确机制未知。这不是电路数据缺失的证据；是否存在额外版本差异仍未证实。厂商内部为何返回上述值仍未查明；本核查不能补出未知语义。

安装端 **Pro 4.1.126 / CLI 4.1.126.e878aa07** 文档的边界也支持保留这种区分：

| 查询合同 | 已明确内容 | 未明确内容 |
|---|---|---|
| `LIB_Device.get` | `deviceUuid`必填、`libraryUuid`可选，返回`ILIB_DeviceItem` | 输入库参数与返回所属库字段的等价关系 |
| `ILIB_DeviceItem` | `libraryUuid`定义为“所属库 UUID”且在文档中必填 | 当前命中条目缺失该字段的原因 |
| `ILIB_DeviceAssociationItemIndex` | 关联项`libraryUuid`定义为“元素所属库 UUID” | 与工程选择器、来源库的可替换性 |
| `LIB_LibrariesList.getProjectLibraryUuid` | 返回工程库标识；未开工程时返回`undefined` | 查询入口必须等于返回条目的所属库 |
| `TMDevice.source` | 工程库条目保存“来源条目UUID\|来源工程UUID”，第二段用于查找源条目 | 该来源信息自动认证当前活体条目的owner |

上述10份安装文档的保存字节和清单哈希全部重新核对。它们是文档证据，不是本核查新增的API执行结果。

## 修复方案

最小处理是修复调用合同与证据模型，保留严格失败路径，不改网表、实例绑定或比较结果：

- 单独记录 `source_library_uuid`、`lookup_selector`、`returned_owner_library_uuid` 与 `owner_identity_status`。返回所属库缺失或与来源不同，明确标记`unknown`或`mismatch`，禁止因为UUID相等便改成owner已认证。
- 当前目标的全部PCB实例都处于目标工程命名空间，可据此在另一次只读采集中显式使用工程库查询选择器，并对精确Device/Symbol/Footprint UUID和目标工程身份进行核验。记录查询依据及原理图来源库，不能悄悄把来源库字段删掉或改成工程库来覆盖本次严格失败回执。
- 工程范围的精确UUID解析可用于历史G0声明合同的回归；它不认证跨库归属、任意Device库Pin→Pad映射或厂商内部来源迁移。若使用方要求精确owner，此条件仍然失败，必须取得明确厂商合同或进一步隔离试验后处理。
- 如果同一目标UUID对出现冲突的实例命名空间、条目UUID不匹配、工程范围不明确或SCH/PCB身份不一致，应继续阻断。不能增加按名字匹配、任选首个结果或跨工程回退来提高通过率。

从架构上应避免用一个`library_uuid`字段兼任三个角色。统一IR可保留来源身份；EDA适配器负责查询选择器；验证器输出实际返回owner与其认证状态，三者分别可追溯。该建议属于合同修正，通用owner认证仍未实现。

## 回归验证步骤

本机只读复现脚本位于被忽略的 `local/library-identity-debug/reproduce.py`。它重算源回执与文档哈希、运行当前离线比较器，并断言：

1. 旧新8组Device/Footprint UUID集合完全相等；旧解析成功，新严格owner模式失败。
2. 新Device/Symbol/Footprint各有8组精确UUID命中，owner相等各为0组；旧Footprint owner与新工程入口命中值逐项相等。
3. 当前14个PCB Device和Footprint实例命名空间均等于目标工程；14个原理图Device来源库均不同。
4. 离线比较仍返回14个库解析异常，其他列出的器件、Pin/Pad网络和NC差异为0；不制造反事实PASS。

真实回归应在固定目标上新增工程选择器捕获并保存独立回执，同时保留本次失败；对未找到UUID、冲突命名空间、错误owner和错误目标工程继续执行拒绝用例。真实原生保存、独立会话重开和完整G0门槛仍由主执行链完成，本核查没有满足这些门槛。

复现输入为新捕获的六类artifact、旧G0比较和库绑定回执，以及10份安装文档快照；执行时会重新核验旧/新artifact哈希、文档哈希和两版动作脚本哈希。摘要保存在被忽略的 `local/library-identity-debug/reproduction-v2.json`；完整私有身份和工程清单仅留在忽略目录。

## 原生导入后的第二次故障：Device getter 与内嵌文档

### 问题现象

2026-12-07，历史真实工程导出并导入为本地原生 `.eprj3` 后，新的真实采集通过目标身份检查并取得SCH/PCB声明和活体数据，但在库验证阶段以 `g0_exact_library_item_not_resolved` 停止。这次8组Device各尝试工程选择器、默认参数和系统库，合计24次均抛出 `Error`，错误码均为空，没有返回条目。Symbol和所选Footprint则分别8/8在首次工程选择器查询时命中精确UUID。

这与前述“UUID已命中但owner检查拒绝”是两个不同故障。新的Device getter失败不能用选择器语义修正直接解释，亦不能删除该失败回执。

### 根因分析

本次完成的是静态证据收窄，尚未查明Device getter内部抛错的原因。

1. 原生工程共有19个文件，包含1个索引、11个原理图源、3个PCB源、3个配置和1个格式说明。索引没有单独的Device列表，这不表示库文档不存在。按`DOCHEAD`边界解析原理图和PCB源后，可找到内嵌的`SYMBOL`、`FOOTPRINT`、`DEVICE`文档。
2. 通过本次真实采集的目标PCB UUID和目标图页UUID定位到唯一PCB文件、唯一SCH文件；两个目标源文件都含8/8请求Device的精确`DEVICE`文档。各Device只有`DOCHEAD`和一条`META`，没有删除记录或重复文档头。因而“所请求Device全部未被导入到原生文件”不符合本次证据。
3. 这些Device的`META`根键都是`title`、`source`、`tags`、`images`、`attributes`。`source`均为字符串，可按`|`拆成两个非空段，且第一段与本地Device文档UUID不同。它不是JSON映射对象。本机`TMDevice`文档定义这两段为来源条目UUID与来源工程UUID；不能把它当作当前Device、封装关联或Pin→Pad表。
4. `META.attributes.Symbol`和`Footprint`都是字符串，均精确引用同一目标源中的对应类型文档。8/8 Symbol与本次请求相同。8/8 Device默认Footprint与旧成功回执的主封装精确相等；其中3/8等于本次所选封装，另外5/8不同。旧成功回执本来也只有3/8的`requested_footprint_is_device_bound=true`，其余由原理图显式选择封装覆盖。因此这5组默认关联差异不是本次导入新增的差异。
5. Device根及属性表未出现`association`、`footprintUuid`、`symbolUuid`、`pinsMap`字段。这里仅陈述指定字段在本次结构中缺失，不推断所有版本、所有嵌套结构或所有Device都没有映射。已保存的官方CLI指南明确说明Device内嵌段本来只含`DOCHEAD`和`META`，可从编辑器保存的文件中原样提取；本机`LIB_Device`方法清单没有`getDocumentSource`。不能据此发明该方法。
6. 当前无参`sys_FileManager.getDocumentSource()`的已迁移动作用首个文档头核实焦点PCB身份，而磁盘完整PCB文件的首段是内嵌Symbol。这说明画布文档源与完整磁盘多文档文件不能直接视为同一载荷。是否能用明确Device UUID取得内嵌Device源，需先核实当前版本方法合同，再保存新的真实调用回执。

已排除的解释是“原生文件没有这8个Device本体”。仍待区分的解释包括Device库查询在当前运行模式的限制、导入后库索引/查询路径不同或初始化状态；本次没有进行用于区分它们的真实API实验，不能将任何一个标为根因。源元数据的可读性也不证明通用库Pin→Pad映射已解码。

### 修复方案

Source路径是可研究的替代能力，需要保持证据合同清晰：

- 保留`device_api_resolution=failed`、24次错误与原固定动作哈希。另记`embedded_device_document_resolution`及其实际证据，不把Source读成功改记成`LIB_Device.get`成功。
- 优先核实已安装版本的文档读取参数。固定读取动作必须在前后核对项目、PCB、SCH/图页与目标UUID集合，保存真实返回的源字节、大小、SHA-256和版本；磁盘路线还需绑定原生保存屏障、文件清单以及独立重开后的文件内容。只有静态文件存在，尚不足以证明真实Source读取路线通过。
- 独立解析器按文档头UUID和文档类型选取精确Device/Symbol/Footprint，保持`source`两段语义、默认封装与实例所选封装分离。对本次历史5组覆盖，继续要求原理图显式选择、PCB原生网表和活体实例精确一致，再逐物理Pad比较网络；不把默认封装强行改成所选封装，不使用名称、首个结果或猜测字段关联。
- Generic Device Pin→Pad映射继续为`unknown`。已有G0声明比较按每个实际物理Pad核验Pin号/网络，这一结果不能改称任意库映射已获认证。任何硬门槛的缺失均继续阻断，不能通过Source路线省略原生保存、独立会话重开或完整性验收。

从架构上，能力状态应分别表达“库getter解析”“内嵌源文档解析”“实例覆盖验证”“实际Pin/Pad声明比较”。适配器可选择已经实测的官方读取能力；验证器验证证据满足的合同。不同能力不应借用同一成功标志掩盖接口失败。

### 回归验证步骤

被忽略的`local/library-identity-debug/native_source_diagnostic.py`完成了本次只读复现，并以排他创建方式保存`native-source-diagnostic-v1.json`。回执SHA-256为`0d23f05b6871de6423cac652a33d54bd5cb905628b0442da21ecef4a1ef8b214`，包含源文件清单、大小/哈希、目标文档选择依据、旧库绑定回执校验及5份已保存文档的哈希。标准输出只含计数和回执哈希。

脚本断言：8组Device均失败且24次错误均为`Error`/空错误码；8组Symbol和Footprint均首次精确命中；固定PCB和SCH各包含8个精确Device；每个Device的结构与`source`类型符合上述观察；Symbol精确一致；8个默认封装全部等于旧主封装，3个默认选择与5个历史覆盖保持原样。脚本不调用EDA，也不将静态解析结果写入真实比较输入。

后续真实回归需新增独立Source能力回执，再验证相同目标、同一8组精确身份、14器件/84逻辑Pin/96物理Pad/19网络/8显式NC及原生保存、独立重开。错误UUID、缺Device段、重复文档、所选封装无显式来源、目标漂移和字节哈希不符应分别拒绝。当前静态核查没有完成这些真实门槛，G0状态不因本报告改变。

## 官方 Device 文件读取合同、实测与保存后复验

### 安装端合同

后续只读研究在 Pro 4.1.126 / CLI `4.1.126.e878aa07` 上新增5次 `doc api` 查询，顶层 `ok` 均为 true，该研究子任务没有执行 `invoke` 或改变设计。汇总位于 ignored `local/research/device-source-path-20261207/summary.json`，SHA-256 为 `31a27412b203230c3e9afe2cfa1fb290ee861b723e5e84a93e05bf464d7c852f`。研究当时收窄出以下精确身份文件 API，随后主执行链进行了单独实测：

```typescript
getDeviceFileByDeviceUuid(
  deviceUuid: string | Array<string>,
  libraryUuid?: string,
  fileType?: "elibz" | "elibz2"
): Promise<File | undefined>
```

这是 `SYS_FileManager` 的文档签名。安装端快照为 `local/research/device-source-path-20261207/SYS_FileManager-getDeviceFileByDeviceUuid.json`，SHA-256 为 `4efa0f09b01daed72373238cd7ccc5009fc05056677126ffd3eb6d9e45fd80cb`；[官方参考](https://prodocs.lceda.cn/cn/api/reference/pro-api.sys_filemanager.getdevicefilebydeviceuuid.html)提供同一方法。文档要求“团队库 > 下载库”权限，无该权限时抛出 `Error`；省略 `libraryUuid` 使用系统库。这个方法的权限合同不能倒推出 `LIB_Device.get` 的24次错误原因，文档查询本身也不证明业务可用；本目标的文件返回另有下述实际回执。

另外三条路径的限制已明确：`getDocumentSource()`没有参数，不能传入 Device UUID；`openLibraryDocument` 的类型仅允许 Symbol `"2"` 和 Footprint `"4"`，没有 Device 类型；`LIB_Device.batchSearchDevices` 明确排除工程库，不能按名称/型号搜索后作为本工程精确 Device 的身份证明。普通 `openDocument` 是当前工程图页控制，也不能将任意 Device UUID 当作图页打开。

固定只读动作 `inspect_device_file` 已实现项目/焦点/Board 前后检查，从当前 PCB 实际组件确认 Device 归属，显式使用工程库查询入口，限制文件大小并记录实际字节数和 SHA，不自动回退系统库。文件动作只认证这次字节传输；仍须按实际归档结构验证元数据和关联，不能预设每个返回文件含有裸 `DEVICE` 源段。它与 `device_api_resolution=failed` 分列，不能改写为 `LIB_Device.get` 成功、owner 已认证或通用 Pin→Pad crosswalk 已知。

### 历史文件读取批次：8/8成功，当时完整语义未验证

首轮因焦点不符在 `focus_before` 拒绝，文件 API 未分派；之后通过固定 `open_project_pcb` 聚焦精确目标，再执行只读文件动作成功，未进行设计写入。首份汇总为 ignored `local/g0-runtime/device-file-probe-20261207-r2/probe-summary.json`，SHA-256 为 `3419652ab865969f033e73dfabf247493c8c3beb7bba7529a819d4c306b73c5d`。文件为6,359字节 ZIP，传输回执明确身份尚未解析、`lib_device_get_succeeded=false`。

独立静态检查首份归档，只有一份 JSON，根含 `devices`、`symbols`、`footprints`、`panelLibs`；其中 `devices` 只有一项，键和条目 `uuid` 均精确等于请求 Device，`attributes.Symbol` 与已捕获的目标 Symbol 精确一致。同档另有一份 `.elibu`，没有 `DEVICE` 段；因此不能把 `.elibu` 直接当作裸 Device 源流并据此声称缺失 Device。精确 Device 身份来自本次检查的 JSON 元数据，完整属性、关联与 Pin→Pad 语义尚未验收。

其余7组精确 Device 文件也已实际返回，汇总在 ignored `local/g0-runtime/remaining-device-files-20261207/read-summary.json`，SHA-256 为 `f5556c973ae0f36b8d3b8880cb4c9f36284e0f5f5e6619d801d8513072b38b0b`；它仍明确身份未完整解析、getter未恢复。至此可报告本目标窄范围文件读取8/8成功。类型化归档解析器与新比较链尚未实现，为下一里程碑；该读取批次没有将首份静态检查推广到其余7份；后续全8份独立诊断另行记录，不能用文件返回覆盖原getter和完整比较的失败。

### 八份官方返回文件的统一登记

2026-12-08补齐统一 inventory：ignored `local/g0-runtime/device-file-eight-0db8394c9a2a493fbe738a98e9a2a5da/inventory.json`，SHA-256 `4e97fd14f55c5ae812e002b98f66098e9f8010e09e688d56780db36e95e65daa`。该清单绑定8个固定动作回执与实际 `.elibz2` 字节，文件大小范围6,287–10,670字节，并记录读取前后19个原生文件manifest不变。

首份归档只有两个entry：`device2.json` 的 `devices` 保存Device元数据，另一个 `.elibu` 保存Symbol/Footprint记录而没有DEVICE DOCHEAD。因此后续解析器需要按归档元数据合同读取Device，不得只扫描 `.elibu` 的DEVICE段后将其误判为缺失。inventory生成时仍标 `file_identity_validation=pending`，owner与generic Pin→Pad map为unknown，原 `LIB_Device.get` 失败保持原样。随后全8份 `device2.json.devices` 的精确UUID/路径/Symbol检查均匹配，symbols/footprints各single精确默认引用、docType2/4路径等于当前工程，3默认/5override保持原样；独立诊断回执 `index-diagnostic.json` SHA-256为 `64d209615c34181b51020be79b1a1d793da3d326317783681ac9f3d5d488eb50`，这属于独立诊断观察，在该诊断时点，版本化生产验证器与新比较路线待集成，G0为CONDITIONAL PASS；第二里程碑的后续PASS见末节。

### 保存后独立会话的早期 getter 复验

主执行链已另外取得原生保存成功、保存前后19个文件哈希相同，以及保存后独立新会话的精确路径、项目 ready、身份和文件清单核验；这些实际操作不属于前述无 `invoke` 的研究子任务。它们补齐了保存/打开链的分项证据，没有改变 Device getter 失败。

该次早期只读捕获在保存后独立会话执行，使用修复矛盾 Pad 观测后的固定动作；读取动作均成功，完整 capture 在 `g0_exact_library_item_not_resolved` 停止。直接保留原失败库结果的诊断比较为 `fail`，身份门槛通过，计数14/84/96/19/8；缺失/额外器件、缺失/额外Pad、网络差异、原生网表与物理Pad网络差异和无法解释的NC均为0，但库绑定异常为14条。8组Device成功数仍为0，合计24次Error；没有删除失败或使用静态文档代填成功。

该次汇总位于 ignored `local/g0-runtime/saved-reopened-g0-capture-20261207/diagnostic-summary.json`，SHA-256 为 `0dcb063bf41ea422458b7ef1ddcb903fb3006b875ed4f6497bbee44d93f686c3`。保存及独立会话的各自证据和适用限制见 [G0 验收报告](../g0-acceptance-report.md)。文件读取8/8成功没有改写该比较结果；在此历史批次，文件索引验证器和新比较链尚未完成，G0未通过。第二里程碑随后补齐的是当前目标的窄索引关联、声明及联合完整性；通用Pin→Pad仍unknown，Source/disk不作全流等价结论，最终状态见下节。

## 第二里程碑：文件索引路线的真实完整回归

生产验证器`device_file_evidence.py`与显式`capture/2`已集成，重新采集发生在已登记的保存后独立会话。验证器从SCH/PCB和live实例推导精确身份、重读原始getter回执和8份新返回归档，验证原始Base64/ZIP字节、工程路径、Symbol及默认Footprint，保留5组有原理图来源的实例封装覆盖。库行移除新增证据后须与原getter行相同；typed proof绑定全部六类输入。

新完整比较为 **PASS**，14器件/84逻辑Pin/96物理Pad/19网络/8显式NC均重算符合，结果SHA-256 `cfa89d7c1e62708e71fe65d34fe899bab7b40453f573ad9d074a6bf8dfddcc5d`。新采集回执SHA-256 `702c2c6913a161d7e694053ca4df76c0ee27daeaa91e443d9481e8dc5d4119ac`；原getter仍为8组失败、24条错误，未改写历史FAIL。

联合回执SHA-256 `0ee977eb13467004e16226ac90558392045ee0ff334b7e6d6e2c00854c43d13e`，绑定原始native save、关闭旧任务会话、创建独立新会话、ready、完整新采集和所有19文件不变；独立审查核对55项引用。原件仅保存在ignored `local/g0-runtime/device-file-final-6462b4bb2ee1458eb5c7f4500a71aa02/`。这补齐当前G0核心条件，没有降低原数量、身份或逐Pad验收标准。

该替代路线是当前目标的工程索引关联证据。owner、通用Device Pin→Pad映射继续unknown，`.elibu`不重放，getter内部Error根因仍未确定。Source/磁盘投影差异保留；磁盘完整性以全部文件字节一致验证。DRC、铜连通、制造、功能和赛事资格另行验收。软件负测覆盖包括外层全部重新计算哈希后的CRC损坏、加密/非约定压缩、跨输入proof挪用和历史`capture/1` PASS/FAIL结果哈希保持；这些软件测试不替代上述真实工程证据。
