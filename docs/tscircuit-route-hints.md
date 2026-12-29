# tscircuit 路由提示包

PCB-Agent 可从本地 JSON 文件接收由 tscircuit Circuit JSON 的 pcb_trace_hint 记录转换成的 PCB-Agent 适配包，将其作为可选软 waypoint 输入现有 A* 路由。原生 Circuit JSON 导出不是此适配包：调用方须补充当前 Board/capture 绑定、坐标单位/变换及 pcb_port→PCB-IR Pad crosswalk。当前仅支持“仅路由当前完整原生飞线”模式；route 点只接受 x/y（允许省略或显式 via=false），不支持过孔、指定层、线宽或 subcircuit。结构、身份和映射有效但 waypoint 路由不可行时，回退 PCB-Agent 默认路径；结构或绑定无效时整项任务会被拒绝。候选仍须通过独立网格验证。

文件根对象采用以下精简适配合同（内容需符合 JSON 语法）：

    {
      "schema": "tscircuit-pcb-trace-hint-bundle/1",
      "board_id": "当前 Board 的原生 ID",
      "pcb_capture_sha256": "当前 PCB 捕获 SHA-256",
      "coordinate_unit": "mm",
      "coordinate_transform": {
        "board_frame_id": "PCB-IR Board frame ID",
        "matrix": [1, 0, 0, 1],
        "offset_mm": { "x": 0, "y": 0 }
      },
      "hints": [{
        "type": "pcb_trace_hint",
        "pcb_trace_hint_id": "hint-1",
        "pcb_component_id": "外部 PCB component ID",
        "pcb_port_id": "外部 PCB port ID",
        "route": [{ "x": 5, "y": 3 }]
      }],
      "port_crosswalk": [{
        "pcb_component_id": "外部 PCB component ID",
        "pcb_port_id": "外部 PCB port ID",
        "ir_component_id": "当前 PCB-IR component_id",
        "ir_pad_id": "当前 PCB-IR physical pad_id"
      }]
    }

board_id、pcb_capture_sha256 与 board_frame_id 必须对应当前焦点捕获。输入坐标先按 coordinate_unit 换算为毫米，再按行主序 matrix [a,b,c,d] 应用 x′=a*x+b*y+offset_x、y′=c*x+d*y+offset_y；offset_mm 的两个分量也是毫米，矩阵不得重复包含单位缩放。适配包单位接受 m、mm、mil、um、inch。上游 Circuit JSON 的 RouteHintPoint x/y 使用 Distance；在固定 revision 中 Distance 是米，distance 解析器也转成 SI 米。处理上游原生数值坐标时应设 coordinate_unit 为 m，或先明确换算再包装成毫米；不能把原生数值默认按 mm 解释。面板会将有限坐标规范为十进制字符串并计算 bundle SHA，再与同一任务的捕获绑定。调用方给出的 hash 只用于完整性绑定，不是第三方来源签名。

每个 pcb_component_id/pcb_port_id 必须唯一 crosswalk 到一个当前 PCB-IR 实体器件和物理 Pad；该 Pad 必须属于同一个带捕获证据的 Net 与选定 ratline pair。一个 pair 仅接收一个提示。坐标越界、重复、落在端点、Net 不符或 ID 不唯一会拒绝整项路由任务；不会猜测交叉映射，也不会放宽已捕获的线宽、间距、障碍或过孔规则。

来源及许可：tscircuit/circuit-json 的 PcbTraceHint 与 RouteHintPoint 定义见 https://github.com/tscircuit/circuit-json/blob/3b0d5398e41f62da924ef58f581734ec869e9bb6/src/pcb/pcb_trace_hint.ts 和 https://github.com/tscircuit/circuit-json/blob/3b0d5398e41f62da924ef58f581734ec869e9bb6/src/pcb/properties/route_hint_point.ts；Distance/distance 单位定义见 https://github.com/tscircuit/circuit-json/blob/3b0d5398e41f62da924ef58f581734ec869e9bb6/src/units/index.ts。对应仓库 LICENSE 为 ISC。PCB-Agent 仅适配字段语义，没有复制其源码或依赖。检查 revision 为 3b0d5398e41f62da924ef58f581734ec869e9bb6；检查到的源码 SHA-256 分别为 112f401e1cd89bea9a7ce757f0e4b54c99263c925f6f9c53e147e599cd2f49f2 与 cc75a83ffd4f327c6f5fbd364a7a5b9337482cfd5d6476e87c6d443c9d72d22b，LICENSE SHA-256 为 9cbe5df212405131aa3926e3d9ded188512439a9b6ceaa68874cf77016e17ce8。

此适配不认证 tscircuit 工程来源，不执行原生 EDA 写入，不代表原生 DRC、全网铜连通、保存重开或制造验收。当前功能只有离线/软件合同证据。
