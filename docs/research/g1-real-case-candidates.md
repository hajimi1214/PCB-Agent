# G1 新增真实工程案例候选

状态：**只读来源筛选；两个候选都未导入或由 PCB-Agent 实际读取，不能计入 G1 验收门槛 10。** 本记录根据 GitHub Contents API 对固定 commit 的目录项元数据、候选 README、许可证和 BOM 查询建立。CAD 文件本体没有下载、解码、转换或交给 EDA。

## 候选 A：74th ESP32-S3-WROOM-1 开发板

- 仓库：[74th/esp32-dev-boards](https://github.com/74th/esp32-dev-boards)
- 固定 commit：[`3ebaa91177bfecc0c8f40ec1124f9d84ab0b988b`](https://github.com/74th/esp32-dev-boards/tree/3ebaa91177bfecc0c8f40ec1124f9d84ab0b988b)
- 配对设计：

  | 文件 | 固定 commit 下的 GitHub API 字节数 | Git blob SHA-1 |
  |---|---:|---|
  | [`ESP32-S3-WROOM-1/ESP32-S3-WROOM-1.kicad_sch`](https://github.com/74th/esp32-dev-boards/blob/3ebaa91177bfecc0c8f40ec1124f9d84ab0b988b/ESP32-S3-WROOM-1/ESP32-S3-WROOM-1.kicad_sch) | 116,776 | `c01e171a0cf8ab4537b154ef70ee2f4f0c339544` |
  | [`ESP32-S3-WROOM-1/ESP32-S3-WROOM-1.kicad_pcb`](https://github.com/74th/esp32-dev-boards/blob/3ebaa91177bfecc0c8f40ec1124f9d84ab0b988b/ESP32-S3-WROOM-1/ESP32-S3-WROOM-1.kicad_pcb) | 829,029 | `74ccaa4a34eb83e1609c1a0d790b79c4434ce76a` |

- 来源与许可：仓库根目录 `LICENSE` 声明 MIT；同一固定提交的根 README 也标注 MIT。该 ESP32-S3 子目录 README 明确说明基于 ESP32-S3-WROOM-1，含 USB Type-C、ESP-Prog 兼容 box header 和 ESP32-S3-DevKitC 兼容排针；BOM 描述包括 USB-C 插座、0805 电阻/电容与 LED、SOT-223 AMS1117-3.3、SOD-123W 肖特基二极管、模块封装和按键。子目录还列有 `sym-lib-table` 与 `fp-lib-table`，并在仓库 README 声明外部资源包括 Espressif KiCad libraries；库解析、版本和分发许可仍需另行核验。
- README 额外表述：维护者请求不要售卖板子/模块套件。此请求记录为来源作者的 README 表述；本记录不把它写成 MIT 正文的新增条款，也不对其法律效力作判断。复用时保留原始许可证和来源说明，并让负责人决定是否接受此类带有额外作者请求的案例。
- 适用范围：面向单板 MCU 开发板，适合检查模组封装、细间距/排针连接、USB-C、基础稳压与分立器件、重复阻容封装以及原理图和 PCB 配对读取。相对小型且设计对象较常见，可作为 G1 新案例中的 MCU/连接器类输入。

## 候选 B：ARENA Robotics MiniPic 主控制板

- 仓库：[ARENARobotics/MiniPic](https://github.com/ARENARobotics/MiniPic)
- 固定 commit：[`0951729bfcc8b1fd8a10142ee335664d24b0143a`](https://github.com/ARENARobotics/MiniPic/tree/0951729bfcc8b1fd8a10142ee335664d24b0143a)
- 配对设计：

  | 文件 | 固定 commit 下的 GitHub API 字节数 | Git blob SHA-1 |
  |---|---:|---|
  | [`electronics/main/Vacuum%20Tweezers.kicad_sch`](https://github.com/ARENARobotics/MiniPic/blob/0951729bfcc8b1fd8a10142ee335664d24b0143a/electronics/main/Vacuum%20Tweezers.kicad_sch) | 160,952 | `dfe441e39cf260a3793a2505fb002703eefcf399` |
  | [`electronics/main/Vacuum%20Tweezers.kicad_pcb`](https://github.com/ARENARobotics/MiniPic/blob/0951729bfcc8b1fd8a10142ee335664d24b0143a/electronics/main/Vacuum%20Tweezers.kicad_pcb) | 397,789 | `558b6b498d7988f6efbdc4fb0bfd83242a43422a` |

- 来源与许可：根 README 明确将 `/electronics` 与 `/cad` 下硬件和 CAD 文件标为 CERN-OHL-S-v2，并把 `/docs` 文档与媒体另标 CC BY-NC-ND 4.0。固定提交的根 `LICENSE.md` 提供 CERN-OHL-S 正文。README 说明 MiniPic 是带脚踏控制的真空镊子，功能包括真空泵、solenoid valve、状态 LED 与 MX 可换机械开关；根目录 `BOM.csv` 列出主 PCB、脚踏板、solenoid valve、vacuum pump、电源开关、keyswitch/插座等项目。
- 许可与品牌边界：若修改并向公众分发受覆盖的硬件源文件或产品，CERN-OHL-S 条款包含保留 notices、标注修改、提供完整源文件或源位置及相应再许可要求；具体义务以被固定版本的许可证全文为准。README 将 MiniPic 与 ARENA Robotics 名称列作商标，并说明保留权利。不得把 README 中的装配说明、照片或媒体当作可修改素材：其文档/媒体另有 CC BY-NC-ND 许可。此候选的硬件 CAD 许可不自动覆盖根目录其它类别文件。
- 适用范围：相较于 MCU 开发板，主板服务于电机/真空泵、solenoid、电源控制和机电接口，并且仓库同时提供脚踏板、LED、前后面板等独立 KiCad 设计目录；适合考察多 PCB 工程发现、连接器/开关/电源器件及与候选 A 不同的外围封装组合。是否能作为一个单一导入工程读取，或需分别导入每个板的 SCH/PCB 配对，目前未知。

## GitHub API 取证记录

- 候选 A 使用 `get_file_contents` 读取固定 commit 下 `ESP32-S3-WROOM-1/` 目录，返回 SCH/PCB 文件名、相对路径、`size` 和 Git blob SHA-1；同一固定 commit 下读取了根 `LICENSE`、根 `README.md` 和子目录 `README.md`。子目录 README API 内容记录其 BOM/功能事实和销售请求。ESP32-S3 README 的 API blob SHA-1 为 `b5185d18ef18759d85806f6534b5a7e6791c09be`。
- 候选 B 使用 `get_file_contents` 读取固定 commit 下 `electronics/main/` 目录，返回配对 SCH/PCB 文件名、相对路径、`size` 和 Git blob SHA-1；同一固定 commit 下读取根 `README.md`、根 `LICENSE.md` 及 `BOM.csv`。根 README API blob SHA-1 为 `919563755666867a68ec0fadcbfe8be17be5ddd9`，`LICENSE.md` API blob SHA-1 为 `e7da4a0e82f0b5e5e62caf5eac1b72ea1f959766`，`BOM.csv` API blob SHA-1 为 `606529eb23aa06b62220ce151857555a35c2f386`。
- 上表 byte count 是 GitHub API 对该 commit 文件返回的文件字节数；列出的文件 SHA 是 Git blob SHA-1，**不是**本地 SHA-256，也不证明本地获取后的文件字节已经独立校验。

## 为什么仍只是候选

当前证据只证明来源仓库在两个固定 commit 中存在这些配对文件、路径、字节数和许可证/README 元数据。尚无本地下载件的 SHA-256、KiCad 版本及文件完整性校验、辅助库解析、归档转换结果、嘉立创 EDA 实际导入/打开、插件端工程对象读取、PCB-IR coverage、数据统计或独立复读记录。也没有证明这些文件能转换成 JLCEDA 原生工程且不丢失对象，或两个案例之间的差异确实体现在运行时读数中。

要通过 G1 门槛 10，后续必须在登记的隔离位置获取并哈希固定版本源文件，记录并满足各自许可证/notice 义务，真实导入到目标 EDA，使用正式插件路径读取 SCH/PCB 与器件、Pin、Pad、Net 覆盖情况，保存目标及采集回执，并独立复核文件/对象身份。任一库、数据或导入字段不可读都必须作为 unknown 报告；此候选说明不替代那些运行证据。
