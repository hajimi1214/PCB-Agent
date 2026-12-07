// Read one exact Device file through the observed project-library entry only.
// File retrieval does not resolve its DEVICE record or exercise lib_Device.get.
const a=typeof __CLI__==="object"&&__CLI__!==null?__CLI__.args:null;
const api=typeof eda==="undefined"?null:eda;
const limit=512*1024;
let stage="arguments",fileReadDispatched=false;
const evidence=()=>({read_only:true,design_geometry_mutated:false,device_api_get_not_tested:true,
  device_file_identity_parsed:false,owner_authenticated:false,file_read_dispatched:fileReadDispatched});
const fail=(status,reason,extra={})=>({ok:false,status,stage,reason,...evidence(),...extra});
const uuid=value=>typeof value==="string"&&/^[0-9a-f]{8,64}$/i.test(value);
const fields=["expected_project_uuid","expected_document_uuid","pcb_uuid","device_uuid"];
if(!a||typeof a!=="object"||Array.isArray(a)||Object.keys(a).length!==fields.length||
   fields.some(key=>!uuid(a[key]))||Object.keys(a).some(key=>!fields.includes(key))||
   a.expected_document_uuid!==a.pcb_uuid)
  return fail("rejected","exact_project_pcb_and_device_required");
stage="capabilities";
for(const [group,method] of [["dmt_Project","getCurrentProjectInfo"],
  ["dmt_SelectControl","getCurrentDocumentInfo"],["dmt_Board","getAllBoardsInfo"],
  ["pcb_PrimitiveComponent","getAll"],["lib_LibrariesList","getProjectLibraryUuid"],
  ["sys_FileManager","getDeviceFileByDeviceUuid"]])
  if(typeof api?.[group]?.[method]!=="function")return fail("unsupported","required_read_api_absent",{api:group+"."+method});
if(typeof globalThis.Blob!=="function"||typeof globalThis.btoa!=="function"||
   typeof globalThis.crypto?.subtle?.digest!=="function")
  return fail("unsupported","blob_base64_or_sha256_unavailable");
const focusMatches=value=>value?.uuid===a.pcb_uuid&&value?.parentProjectUuid===a.expected_project_uuid&&value?.documentType===3;
const itemUuid=value=>typeof value==="string"?value:
  typeof value?.uuid==="string"?value.uuid:typeof value?.uuid?.uuid==="string"?value.uuid.uuid:null;
const digest=async bytes=>{
  const result=new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes));
  if(result.byteLength!==32)throw new TypeError("Invalid SHA-256 result");
  return Array.from(result,byte=>byte.toString(16).padStart(2,"0")).join("");
};
async function context(suffix){
  stage="project_"+suffix;
  if((await api.dmt_Project.getCurrentProjectInfo())?.uuid!==a.expected_project_uuid)
    return fail("target_mismatch","current_project_changed");
  stage="focus_"+suffix;
  if(!focusMatches(await api.dmt_SelectControl.getCurrentDocumentInfo()))
    return fail("target_mismatch","focused_pcb_identity_changed");
  stage="boards_"+suffix;
  const boards=await api.dmt_Board.getAllBoardsInfo();
  if(!Array.isArray(boards)||boards.length>64)return fail("unsupported","board_inventory_invalid_or_over_limit");
  const matches=boards.filter(board=>board?.parentProjectUuid===a.expected_project_uuid&&board?.pcb?.uuid===a.pcb_uuid);
  if(matches.length!==1||!uuid(matches[0].schematic?.uuid))
    return fail("target_mismatch","pcb_board_association_not_unique");
  const board={uuid:matches[0].uuid??null,name:matches[0].name??null,schematic_uuid:matches[0].schematic.uuid};
  if((board.uuid!==null&&!uuid(board.uuid))||
     (board.name!==null&&(typeof board.name!=="string"||board.name.length>256)))
    return fail("unsupported","board_identity_invalid");
  stage="components_"+suffix;
  const components=await api.pcb_PrimitiveComponent.getAll();
  if(!Array.isArray(components)||components.length>1000)return fail("unsupported","component_inventory_invalid_or_over_limit");
  const bindings=[],ids=new Set();
  let matchesDevice=0;
  for(const component of components){
    // getState_Component is the installed, previously observed getter. There is
    // no fallback to a guessed getState_Device or a system-library lookup.
    if(typeof component?.getState_Component!=="function"||typeof component?.getState_PrimitiveId!=="function")
      return fail("unsupported","component_identity_getter_absent");
    const id=component.getState_PrimitiveId(),device=itemUuid(component.getState_Component());
    if(typeof id!=="string"||!id||id.length>256||ids.has(id)||!uuid(device))
      return fail("incomplete","component_device_binding_invalid_or_duplicate");
    ids.add(id);bindings.push([id,device]);
    if(device===a.device_uuid)matchesDevice++;
  }
  if(!matchesDevice)return fail("target_mismatch","requested_device_not_in_focused_pcb");
  bindings.sort((left,right)=>left[0]<right[0]?-1:left[0]>right[0]?1:0);
  stage="project_library_"+suffix;
  const library=await api.lib_LibrariesList.getProjectLibraryUuid();
  // An observed selector such as "project" is not necessarily a UUID. Use the
  // returned entry verbatim, but never infer one when it is missing.
  if(typeof library!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(library))
    return fail("unavailable","project_library_entry_unavailable");
  stage="context_confirm_"+suffix;
  if((await api.dmt_Project.getCurrentProjectInfo())?.uuid!==a.expected_project_uuid||
     !focusMatches(await api.dmt_SelectControl.getCurrentDocumentInfo()))
    return fail("target_mismatch","project_or_focus_changed_during_context_read");
  return {ok:true,board,library,bindings:JSON.stringify(bindings),matches_device:matchesDevice,component_count:components.length};
}
try{
  const before=await context("before");
  if(!before.ok)return before;
  stage="device_file_read";fileReadDispatched=true;
  const file=await api.sys_FileManager.getDeviceFileByDeviceUuid(a.device_uuid,before.library,"elibz2");
  stage="device_file_validate";
  if(file===undefined||file===null)return fail("unavailable","device_file_absent");
  if(!(file instanceof globalThis.Blob)||typeof file.arrayBuffer!=="function")
    return fail("unsupported","device_file_is_not_blob");
  if(!Number.isSafeInteger(file.size)||file.size<=0||file.size>limit)
    return fail("rejected","device_file_empty_or_over_512_kib");
  const name=file.name===undefined?null:file.name,type=file.type;
  if((name!==null&&(typeof name!=="string"||name.length>256||/[\x00-\x1f\x7f]/.test(name)))||
     typeof type!=="string"||type.length>128||/[\x00-\x1f\x7f]/.test(type))
    return fail("unsupported","device_file_attributes_invalid");
  stage="device_file_bytes";
  const buffer=await file.arrayBuffer();
  if(!(buffer instanceof ArrayBuffer)||buffer.byteLength!==file.size||buffer.byteLength>limit)
    return fail("incomplete","device_file_byte_length_changed");
  const bytes=new Uint8Array(buffer);
  stage="device_file_hash";
  const sha256=await digest(bytes),bindingHash=await digest(new TextEncoder().encode(before.bindings));
  stage="device_file_encode";
  let binary="";
  for(let offset=0;offset<bytes.length;offset+=0x8000)
    binary+=String.fromCharCode(...bytes.subarray(offset,offset+0x8000));
  const encoded=globalThis.btoa(binary);
  const after=await context("after");
  if(!after.ok)return after;
  stage="context_compare";
  if(JSON.stringify(before.board)!==JSON.stringify(after.board)||before.library!==after.library||before.bindings!==after.bindings)
    return fail("target_mismatch","board_components_or_project_library_changed");
  stage="complete";
  return {ok:true,status:"device_file_observed",stage,...evidence(),project_uuid:a.expected_project_uuid,
    pcb_uuid:a.pcb_uuid,device_uuid:a.device_uuid,board_name:before.board.name,schematic_uuid:before.board.schematic_uuid,
    project_library_uuid:before.library,requested_file_type:"elibz2",matching_component_count:before.matches_device,
    component_count:before.component_count,component_device_bindings_sha256:bindingHash,
    device_file:{name,type,file_type:"elibz2",bytes:bytes.length,sha256,bytes_base64:encoded},
    limitation:"Exact requested Device file bytes only; the file's DEVICE identity, library ownership and lib_Device.get behavior are not verified."};
}catch(error){
  const label=value=>typeof value==="string"&&/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(value)?value:null;
  const code=typeof error?.code==="number"&&Number.isSafeInteger(error.code)?error.code:label(error?.code);
  return fail("unavailable","read_api_failed",{error:{name:label(error?.name),code}});
}
