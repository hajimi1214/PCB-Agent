// Verify a saved schematic-derived Board in an independently opened native EDA session.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
let nativeSaveDispatched=false,nativeSaveReturned=null;
const fail=(status,reason,extra={})=>({ok:false,status:nativeSaveDispatched?"outcome_unknown":status,
  failure_status:status,reason,native_save_dispatched:nativeSaveDispatched,native_save_returned:nativeSaveReturned,
  retry_allowed:!nativeSaveDispatched,...extra});
const required=["expected_project_uuid","expected_document_uuid","pcb_uuid","source_board_name","source_pcb_uuid",
  "source_schematic_uuid","layout_board_name","layout_schematic_uuid"];
if(required.some(key=>typeof a[key]!=="string"||!a[key])||a.expected_document_uuid!==a.pcb_uuid)
  return fail("rejected","Exact project, source Board/PCB/schematic and layout Board/PCB/schematic identities are required");
const expectedLayerIds=a.expected_enabled_signal_layer_ids;
if(expectedLayerIds!==undefined&&(!Array.isArray(expectedLayerIds)||expectedLayerIds.length<2||expectedLayerIds.length>8||
    expectedLayerIds.some(id=>!Number.isInteger(id)||id<0||id>1000000)||
    new Set(expectedLayerIds).size!==expectedLayerIds.length))
  return fail("rejected","Expected enabled SIGNAL layer IDs must be a unique bounded integer array");
for(const [group,method] of [["dmt_Project","getCurrentProjectInfo"],["dmt_Board","getAllBoardsInfo"],
  ["dmt_SelectControl","getCurrentDocumentInfo"],["dmt_EditorControl","openDocument"],
  ["dmt_EditorControl","activateDocument"],["dmt_EditorControl","waitForDocumentReady"],
  ["pcb_PrimitiveLine","getAll"],["pcb_PrimitiveVia","getAll"],["pcb_PrimitivePolyline","getAll"],
  ["pcb_PrimitiveComponent","getAll"],["pcb_Layer","getAllLayers"],
  ["pcb_Document","save"],["pcb_PrimitiveComponent","modify"],["sys_FileManager","getDocumentSource"],
  ["sys_Environment","isClient"],["sys_Environment","isJLCEDAProEdition"],
  ["sys_Environment","isOnlineMode"],["sys_Environment","isHalfOfflineMode"],["sys_Environment","isOfflineMode"]])
  if(typeof api?.[group]?.[method]!=="function")return fail("unsupported",`${group}.${method} is absent`);
if(typeof globalThis.crypto?.subtle?.digest!=="function"||
    typeof __SCHEMATIC_IMPORT_VALIDATION__?.stablePcbSourceSignature!=="function")
  return fail("unsupported","Exact PCB source comparison and SHA-256 are required");
const localModeConfirmed=()=>{
  const online=api.sys_Environment.isOnlineMode(),half=api.sys_Environment.isHalfOfflineMode(),
    offline=api.sys_Environment.isOfflineMode();
  return api.sys_Environment.isClient()===true&&api.sys_Environment.isJLCEDAProEdition()===true&&online===false&&
    ((half===true&&offline===false)||(half===false&&offline===true));
};
const treeSignature=boards=>{
  if(!Array.isArray(boards)||boards.length>64||boards.some(board=>!board||typeof board.name!=="string"||
      board.parentProjectUuid!==a.expected_project_uuid||
      board.schematic?.page!==undefined&&!Array.isArray(board.schematic.page)))
    throw new Error("Project Board identity inventory is invalid");
  return JSON.stringify(boards.map(board=>({name:board.name,project_uuid:board.parentProjectUuid,
    pcb_uuid:board.pcb?.uuid??null,schematic_uuid:board.schematic?.uuid??null,
    pages:(board.schematic?.page??[]).map(page=>({uuid:page?.uuid??null,name:page?.name??null}))
      .sort((left,right)=>JSON.stringify(left).localeCompare(JSON.stringify(right)))}))
    .sort((left,right)=>JSON.stringify(left).localeCompare(JSON.stringify(right))));
};
const readSource=async()=>__SCHEMATIC_IMPORT_VALIDATION__.stablePcbSourceSignature(
  await api.sys_FileManager.getDocumentSource(),a.pcb_uuid);
const hash=async text=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",
  new TextEncoder().encode(text))),byte=>byte.toString(16).padStart(2,"0")).join("");
try{
  if(!localModeConfirmed())return fail("rejected","Reopen save verification requires an explicitly local Pro client session");
  const project=await api.dmt_Project.getCurrentProjectInfo();
  if(project?.uuid!==a.expected_project_uuid)return fail("target_mismatch","Opened project UUID differs from the saved working copy");
  const boards=await api.dmt_Board.getAllBoardsInfo();
  if(!Array.isArray(boards)||boards.length>64)return fail("unsupported","Project Board inventory is invalid or exceeds the limit");
  const source=boards.filter(board=>board?.parentProjectUuid===project.uuid&&board?.name===a.source_board_name&&
    board?.pcb?.uuid===a.source_pcb_uuid&&board?.schematic?.uuid===a.source_schematic_uuid);
  const target=boards.filter(board=>board?.parentProjectUuid===project.uuid&&board?.name===a.layout_board_name&&
    board?.pcb?.uuid===a.pcb_uuid&&board?.schematic?.uuid===a.layout_schematic_uuid);
  if(source.length!==1||target.length!==1||source[0].pcb.uuid===target[0].pcb.uuid||
      source[0].schematic.uuid===target[0].schematic.uuid)
    return fail("target_mismatch","Saved source and imported layout Board identities are not unique and independent");
  const expectedTree=treeSignature(boards);
  const targetUnchanged=async()=>{
    const observedProject=await api.dmt_Project.getCurrentProjectInfo();
    const observedFocus=await api.dmt_SelectControl.getCurrentDocumentInfo();
    const observedBoards=await api.dmt_Board.getAllBoardsInfo();
    return observedProject?.uuid===project.uuid&&observedFocus?.uuid===a.pcb_uuid&&
      observedFocus?.parentProjectUuid===project.uuid&&observedFocus?.documentType===3&&
      treeSignature(observedBoards)===expectedTree&&localModeConfirmed();
  };
  const opened=await api.dmt_EditorControl.openDocument(a.pcb_uuid);
  if(typeof opened!=="string"||!opened||await api.dmt_EditorControl.activateDocument(opened)!==true||
      await api.dmt_EditorControl.waitForDocumentReady(opened,30000)!==true)
    return fail("unavailable","Saved imported PCB could not be reopened and readied");
  const focus=await api.dmt_SelectControl.getCurrentDocumentInfo();
  if(focus?.uuid!==a.pcb_uuid||focus?.parentProjectUuid!==project.uuid||focus?.documentType!==3)
    return fail("target_mismatch","Reopened focus differs from the saved imported PCB UUID");
  const sourceBefore=await readSource();
  const readEnabledSignalLayerIds=async()=>{
    const rows=await api.pcb_Layer.getAllLayers();
    if(!Array.isArray(rows)||rows.length>4096)return {error:"invalid_inventory",value_type:typeof rows,
      is_array:Array.isArray(rows),length:Array.isArray(rows)?rows.length:null};
    const enabled=rows.filter(layer=>layer?.type==="SIGNAL"&&layer.layerStatus!==0);
    const ids=enabled.map(layer=>layer.id);
    if(ids.some(id=>!Number.isInteger(id)||id<0)||new Set(ids).size!==ids.length)return {
      error:"invalid_enabled_signal_ids",enabled_signal_count:enabled.length,
      enabled_signal_rows:enabled.slice(0,16).map(layer=>({id:layer?.id,type:layer?.type,
        layerStatus:layer?.layerStatus,keys:Object.keys(layer??{}).slice(0,16)}))};
    return {ids:ids.sort((left,right)=>left-right),layer_count:rows.length};
  };
  const layerReadBefore=await readEnabledSignalLayerIds();
  if(layerReadBefore?.error)return fail("unsupported","Reopened SIGNAL layer inventory is invalid",
    {layer_inventory_diagnostic:layerReadBefore});
  const enabledLayerIdsBefore=layerReadBefore.ids;
  const layersMatchExpected=expectedLayerIds===undefined||
    JSON.stringify(enabledLayerIdsBefore)===JSON.stringify([...expectedLayerIds].sort((left,right)=>left-right));
  if(!layersMatchExpected)return fail("layer_mismatch","Reopened enabled SIGNAL layers differ from the exact expected layer IDs",
    {enabled_signal_layer_ids:enabledLayerIdsBefore,expected_enabled_signal_layer_ids:expectedLayerIds});
  const lines=await api.pcb_PrimitiveLine.getAll();
  const vias=await api.pcb_PrimitiveVia.getAll();
  const outlines=await api.pcb_PrimitivePolyline.getAll("",11);
  if(!Array.isArray(lines)||!Array.isArray(vias)||!Array.isArray(outlines))
    return fail("unsupported","Reopened PCB geometry readback is invalid");
  const validation=await __SCHEMATIC_IMPORT_VALIDATION__.validateImportedBoard(api,{
    project_uuid:project.uuid,pcb_uuid:a.pcb_uuid,schematic_uuid:a.layout_schematic_uuid},{resolveLibraries:false});
  if(validation.ok!==true)return fail(validation.status??"unsupported","Reopened Board connectivity comparison could not complete",
    {validation,layout_board_name:a.layout_board_name,pcb_uuid:a.pcb_uuid});
  if(validation.comparison_status!=="pass")return fail("comparison_failed","Reopened schematic/PCB/physical-pad comparison failed",
    {validation,layout_board_name:a.layout_board_name,pcb_uuid:a.pcb_uuid});
  if(lines.length||vias.length||outlines.length)return fail("unexpected_geometry","Reopened fresh-layout PCB inherited or contains route/outline geometry",
    {track_count:lines.length,via_count:vias.length,outline_count:outlines.length,validation});
  if(await readSource()!==sourceBefore)
    return fail("source_changed","PCB source changed during reopen validation",{validation});
  if(!await targetUnchanged())
    return fail("target_mismatch","Project, Board or focus changed during reopen validation",{validation});
  nativeSaveDispatched=true;
  const reopenSave=await api.pcb_Document.save();
  nativeSaveReturned=typeof reopenSave==="boolean"?reopenSave:null;
  if(reopenSave!==true)return fail("save_failed","Reopened PCB is readable but the editor did not confirm continued edit/save capability",{validation});
  if(!await targetUnchanged())
    return fail("target_mismatch","Project, Board, focus or local mode changed during native save",{validation});
  const sourceAfter=await readSource();
  if(sourceAfter!==sourceBefore)return fail("source_changed","PCB source changed outside scalar DOCHEAD values while saving",{validation});
  const layerReadAfter=await readEnabledSignalLayerIds();
  if(layerReadAfter?.error||JSON.stringify(layerReadAfter.ids)!==JSON.stringify(enabledLayerIdsBefore))
    return fail("layer_changed_after_save","Reopened SIGNAL layer inventory changed while saving the verified PCB",
      {enabled_signal_layer_ids_before:enabledLayerIdsBefore,enabled_signal_layer_ids_after:layerReadAfter?.ids,
        layer_inventory_diagnostic:layerReadAfter?.error?layerReadAfter:null,validation});
  const sourceBeforeHash=await hash(sourceBefore),sourceAfterHash=await hash(sourceAfter);
  if(!await targetUnchanged())
    return fail("target_mismatch","Project, Board, focus or local mode changed during save readback",{validation});
  return {ok:true,status:"reopen_verified",read_only_design:false,design_geometry_mutated:false,
    native_save_after_readback:true,native_save_dispatched:true,native_save_returned:true,retry_allowed:false,
    source_unchanged:true,source_check:{design_source_match:true,before_sha256:sourceBeforeHash,after_sha256:sourceAfterHash,
      normalization:"Only scalar values of DOCHEAD client/updateTime/version are masked; every other source byte is retained"},
    project_uuid:project.uuid,
    source_board_name:a.source_board_name,source_pcb_uuid:a.source_pcb_uuid,source_schematic_uuid:a.source_schematic_uuid,
    layout_board_name:a.layout_board_name,pcb_uuid:a.pcb_uuid,schematic_uuid:a.layout_schematic_uuid,
    editor_version:typeof api.sys_Environment?.getEditorCurrentVersion==="function"?api.sys_Environment.getEditorCurrentVersion():null,
    comparison_status:validation.comparison_status,counts:validation.counts,
    schematic_connectivity_signature:validation.schematic_connectivity_signature,
    device_footprint_pairs:validation.device_footprint_pairs,
    schematic_to_live_pcb:validation.schematic_to_live_pcb,
    native_pcb_to_live_physical_padnet:validation.native_pcb_to_live_physical_padnet,
    schematic_native_netlist:validation.schematic_native_netlist,pcb_native_netlist:validation.pcb_native_netlist,
    edit_capability:{component_modify_present:true,document_save_after_reopen:reopenSave},
    enabled_signal_layer_ids:layerReadAfter.ids,enabled_signal_layer_count:layerReadAfter.ids.length,
    layer_inventory_count:layerReadAfter.layer_count,
    expected_enabled_signal_layer_ids_matched:layersMatchExpected,
    empty_layout_geometry:{tracks:lines.length,vias:vias.length,outlines:outlines.length},
    limitations:["The reopen check verifies native declared component/pad/net mappings and document edit/save readiness. It does not verify copper geometry connectivity, DRC, manufacturing, or functional behavior."]};
}catch(error){return fail(nativeSaveDispatched?"outcome_unknown":"unavailable",String(error?.message??error));}
