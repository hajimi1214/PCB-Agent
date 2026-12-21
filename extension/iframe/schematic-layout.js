const fail = (code, message, extra = {}) => Object.assign(Object.create(null), { code, message, ...extra });

function has(api, group, method) {
  return typeof api?.[group]?.[method] === 'function';
}

async function sha256(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function schematicBaseline(api, projectUuid, expectedComponentCount, expectedPinCount) {
  const file = await api.sch_ManufactureData.getNetlistFile(undefined, 'JLCEDA');
  if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size) || file.size < 1 || file.size > 80 * 1024 * 1024) {
    throw fail('layout_schematic_netlist_unavailable', '原理图原生网表不可读或超出本地限制。');
  }
  const bytes = await file.arrayBuffer();
  const netlist = JSON.parse(new TextDecoder().decode(bytes));
  if (netlist?.projectId !== projectUuid || !netlist.components || typeof netlist.components !== 'object' || Array.isArray(netlist.components)) {
    throw fail('layout_schematic_netlist_mismatch', '原理图网表项目身份不匹配。');
  }
  const components = [];
  let pinCount = 0;
  for (const [key, component] of Object.entries(netlist.components)) {
    const props = component?.props;
    const pinMap = component?.pinInfoMap;
    if (!props || typeof props !== 'object' || !pinMap || typeof pinMap !== 'object' || Array.isArray(pinMap)) {
      throw fail('layout_schematic_netlist_invalid', '原理图网表器件或引脚映射格式无效。');
    }
    const pins = Object.entries(pinMap).map(([pinKey, pin]) => {
      if (!pin || typeof pin !== 'object') throw fail('layout_schematic_pin_invalid', '原理图网表引脚记录无效。');
      const number = typeof pin.number === 'string' && pin.number ? pin.number : String(pinKey);
      return [number, typeof pin.name === 'string' ? pin.name : null, typeof pin.net === 'string' && pin.net ? pin.net : null,
        typeof pin.pinClass === 'string' ? pin.pinClass : null,
        typeof pin.pinDifferentialPairClass === 'string' ? pin.pinDifferentialPairClass : null];
    });
    pins.sort((left, right) => compareText(JSON.stringify(left), JSON.stringify(right)));
    pinCount += pins.length;
    const conversion = String(props['Convert to PCB'] ?? '').trim().toLowerCase();
    const designator = typeof props.Designator === 'string' && props.Designator ? props.Designator : key;
    if (!['yes', 'true', '1'].includes(conversion) || typeof props.Footprint !== 'string' || !props.Footprint) {
      throw fail('layout_schematic_component_not_board_ready', `器件 ${designator} 没有明确的 PCB 转换和封装事实。`);
    }
    components.push([key, props.Designator, props['Unique ID'], props.Device, props.Footprint, props['Convert to PCB'], pins]);
  }
  components.sort((left, right) => compareText(JSON.stringify(left), JSON.stringify(right)));
  if (components.length !== expectedComponentCount || pinCount !== expectedPinCount) {
    throw fail('layout_schematic_inventory_changed', '原理图器件或引脚数量在创建前发生变化。');
  }
  const signature = await sha256(JSON.stringify({ project_uuid: projectUuid, components }));
  return { componentCount: components.length, pinCount, connectivitySignatureSha256: signature, nativeNetlistSha256: await sha256(bytes) };
}

function boardForPage(boards, projectUuid, pageUuid) {
  const matches = (Array.isArray(boards) ? boards : []).filter(board => {
    if (board?.parentProjectUuid !== projectUuid || board?.pcb?.uuid === undefined || board?.schematic?.uuid === undefined) return false;
    return Array.isArray(board.schematic.page) && board.schematic.page.some(page => page?.uuid === pageUuid);
  });
  return matches.length === 1 ? matches[0] : null;
}

export async function createSchematicLayoutBoard({ api, isolatedCopy, expectedComponentCount, expectedPinCount, waitMs = 30000 }) {
  if (!isolatedCopy?.project_uuid) throw fail('layout_requires_isolated_copy', '请先导入并登记本地隔离副本。');
  const required = [
    ['dmt_Project', 'getCurrentProjectInfo'], ['dmt_SelectControl', 'getCurrentDocumentInfo'],
    ['dmt_Board', 'getAllBoardsInfo'], ['dmt_Board', 'createBoard'], ['dmt_Schematic', 'copySchematic'],
    ['dmt_Pcb', 'createPcb'], ['dmt_Project', 'waitForReady'], ['dmt_EditorControl', 'openDocument'],
    ['dmt_EditorControl', 'activateDocument'], ['dmt_EditorControl', 'waitForDocumentReady'],
    ['pcb_Document', 'importChanges'], ['pcb_Document', 'save'], ['sch_ManufactureData', 'getNetlistFile'],
  ];
  const missing = required.find(([group, method]) => !has(api, group, method));
  if (missing) throw fail('layout_api_unavailable', `当前 EDA 缺少 ${missing[0]}.${missing[1]}。`);
  const project = await api.dmt_Project.getCurrentProjectInfo();
  const current = await api.dmt_SelectControl.getCurrentDocumentInfo();
  if (project?.uuid !== isolatedCopy.project_uuid) throw fail('layout_target_mismatch', '当前工程不是已登记隔离副本。');
  if (current?.documentType !== 1 || current.parentProjectUuid !== project.uuid) throw fail('layout_requires_schematic_focus', '请先打开隔离副本中的原理图页。');
  const boards = await api.dmt_Board.getAllBoardsInfo();
  const source = boardForPage(boards, project.uuid, current.uuid);
  if (!source) throw fail('layout_source_board_ambiguous', '当前原理图页没有唯一关联的源 Board/PCB。');
  const baseline = await schematicBaseline(api, project.uuid, expectedComponentCount, expectedPinCount);
  const sourceSchematicUuid = source.schematic.uuid;
  const layoutSchematicUuid = await api.dmt_Schematic.copySchematic(sourceSchematicUuid);
  if (typeof layoutSchematicUuid !== 'string' || !layoutSchematicUuid || layoutSchematicUuid === sourceSchematicUuid) {
    const error = fail('layout_copy_outcome_unknown', '原理图副本创建结果不明确；禁止重试。');
    error.retry_allowed = false;
    throw error;
  }
  if (await api.dmt_Project.waitForReady(project.uuid, waitMs) !== true) throw fail('layout_project_not_ready', '原理图副本创建后工程树未就绪。');
  const layoutBoardName = await api.dmt_Board.createBoard(layoutSchematicUuid);
  if (typeof layoutBoardName !== 'string' || !layoutBoardName) throw fail('layout_board_creation_failed', 'EDA 未返回新 Board 名称。');
  if (await api.dmt_Project.waitForReady(project.uuid, waitMs) !== true) throw fail('layout_board_not_ready', '新 Board 创建后工程树未就绪。');
  const pcbUuid = await api.dmt_Pcb.createPcb(layoutBoardName);
  if (typeof pcbUuid !== 'string' || !pcbUuid || pcbUuid === source.pcb.uuid) throw fail('layout_pcb_creation_failed', 'EDA 未返回与源板不同的新 PCB。');
  if (await api.dmt_Project.waitForReady(project.uuid, waitMs) !== true) throw fail('layout_pcb_not_ready', '新 PCB 创建后工程树未就绪。');
  const tab = await api.dmt_EditorControl.openDocument(pcbUuid);
  if (typeof tab !== 'string' || !tab || await api.dmt_EditorControl.activateDocument(tab) !== true ||
      await api.dmt_EditorControl.waitForDocumentReady(tab, waitMs) !== true) throw fail('layout_pcb_open_failed', '新 PCB 无法打开。');
  const focused = await api.dmt_SelectControl.getCurrentDocumentInfo();
  if (focused?.uuid !== pcbUuid || focused.parentProjectUuid !== project.uuid || focused.documentType !== 3) throw fail('layout_pcb_focus_mismatch', '新 PCB 焦点身份不匹配。');
  const imported = await api.pcb_Document.importChanges(layoutSchematicUuid, true);
  if (imported !== true) {
    const error = fail('layout_import_outcome_unknown', '原理图导入结果不明确；禁止重试。');
    error.retry_allowed = false;
    error.project_uuid = project.uuid; error.board_name = layoutBoardName; error.pcb_uuid = pcbUuid;
    throw error;
  }
  if (await api.dmt_Project.waitForReady(project.uuid, waitMs) !== true) throw fail('layout_import_not_ready', '原理图导入后工程树未就绪。');
  const finalBoards = await api.dmt_Board.getAllBoardsInfo();
  const target = (Array.isArray(finalBoards) ? finalBoards : []).find(board => board?.parentProjectUuid === project.uuid &&
    board?.name === layoutBoardName && board?.schematic?.uuid === layoutSchematicUuid && board?.pcb?.uuid === pcbUuid);
  if (!target) throw fail('layout_association_missing', '新 Board/原理图/PCB 关联无法确认。');
  await api.pcb_Document.save();
  return { status: 'layout_board_ready', project_uuid: project.uuid, source_board_name: source.name,
    source_pcb_uuid: source.pcb.uuid, source_schematic_uuid: sourceSchematicUuid, board_name: layoutBoardName,
    pcb_uuid: pcbUuid, schematic_uuid: layoutSchematicUuid, expected_component_count: baseline.componentCount,
    expected_pin_count: baseline.pinCount, connectivity_signature_sha256: baseline.connectivitySignatureSha256,
    native_netlist_sha256: baseline.nativeNetlistSha256, imported: true, saved: true,
    existing_track_count: 0, existing_via_count: 0, existing_outline_count: 0,
    validation_required: true };
}
