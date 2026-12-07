// Preserve the exact UTF-8 source of one already-focused, exact Board document.
// This action supplies diagnostic bytes; it does not equate live and disk sources.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
const fail=(status,reason_code,extra={})=>({ok:false,status,reason_code,read_only:true,...extra});
const has=(group,method)=>typeof api?.[group]?.[method]==="function";
const fields=["expected_project_uuid","expected_document_uuid","pcb_uuid","schematic_uuid","page_uuid"];
const validUuid=value=>typeof value==="string"&&/^[0-9a-f]{8,64}$/i.test(value);
if(Object.keys(a).length!==fields.length||fields.some(field=>!validUuid(a[field]))||
   ![a.pcb_uuid,a.page_uuid].includes(a.expected_document_uuid)||a.pcb_uuid===a.page_uuid)
  return fail("rejected","source_capture_exact_target_required");
for(const [group,method] of [["dmt_Project","getCurrentProjectInfo"],
  ["dmt_SelectControl","getCurrentDocumentInfo"],["dmt_Board","getAllBoardsInfo"],
  ["sys_FileManager","getDocumentSource"],["sys_Environment","getEditorCurrentVersion"]])
  if(!has(group,method))return fail("unsupported","source_capture_api_absent",{api:`${group}.${method}`});
if(typeof globalThis.crypto?.subtle?.digest!=="function"||typeof globalThis.btoa!=="function")
  return fail("unsupported","source_capture_byte_transport_absent");
const maximumBytes=900*1024;
const encoder=new TextEncoder();
const digest=async bytes=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes)),
  byte=>byte.toString(16).padStart(2,"0")).join("");
const encode=bytes=>{
  let binary="";
  for(let offset=0;offset<bytes.length;offset+=0x8000)
    binary+=String.fromCharCode(...bytes.subarray(offset,Math.min(offset+0x8000,bytes.length)));
  return globalThis.btoa(binary);
};
const target=async()=>{
  const project=await api.dmt_Project.getCurrentProjectInfo();
  const focused=await api.dmt_SelectControl.getCurrentDocumentInfo();
  const expectedType=a.expected_document_uuid===a.pcb_uuid?3:1;
  if(project?.uuid!==a.expected_project_uuid||focused?.uuid!==a.expected_document_uuid||
     focused?.parentProjectUuid!==project.uuid||focused?.documentType!==expectedType)
    return {error:"source_capture_focus_mismatch"};
  const boards=await api.dmt_Board.getAllBoardsInfo();
  if(!Array.isArray(boards)||boards.length>64)return {error:"source_capture_board_inventory_invalid"};
  const matches=boards.filter(board=>board?.parentProjectUuid===project.uuid&&
    board?.pcb?.uuid===a.pcb_uuid&&board?.schematic?.uuid===a.schematic_uuid);
  if(matches.length!==1||!Array.isArray(matches[0].schematic.page)||
     matches[0].schematic.page.filter(page=>page?.uuid===a.page_uuid).length!==1)
    return {error:"source_capture_board_association_mismatch"};
  const version=api.sys_Environment.getEditorCurrentVersion();
  if(typeof version!=="string"||!version)return {error:"source_capture_editor_version_absent"};
  return {board_name:matches[0].name??null,editor_version:version};
};
const parse=raw=>{
  if(typeof raw!=="string")return {error:"source_capture_source_absent"};
  // A UTF-8 encoding cannot use fewer bytes than its UTF-16 code-unit count.
  if(raw.length>maximumBytes)return {error:"source_capture_source_limit"};
  const bytes=encoder.encode(raw);
  if(bytes.length>maximumBytes)return {error:"source_capture_source_limit"};
  const newline=raw.indexOf("\n");
  const prefix=raw.slice(0,newline<0?raw.length:newline);
  const head=prefix.replace(/\r$/,"");
  const split=head.indexOf("||");
  if(split<0)return {error:"source_capture_dochead_invalid"};
  let shell,body;
  try{
    shell=JSON.parse(head.slice(0,split));
    body=JSON.parse(head.slice(split+2).replace(/\|$/,""));
  }catch(_){return {error:"source_capture_dochead_invalid"};}
  if(shell?.type!=="DOCHEAD"||body?.uuid!==a.expected_document_uuid)
    return {error:"source_capture_dochead_target_mismatch"};
  // Match the existing netlist/live capture hash exactly. Raw bytes are retained
  // independently, so these historical exclusions are never a disk-equivalence proof.
  delete body.client;delete body.updateTime;delete body.version;
  const suffix=newline<0?"":raw.slice(newline);
  const stable=`${JSON.stringify(shell)}||${JSON.stringify(body)}|${suffix}`;
  return {raw,bytes,prefix,suffix,stable};
};
try{
  const initial=await target();
  if(initial.error)return fail("target_mismatch",initial.error);
  const before=parse(await api.sys_FileManager.getDocumentSource());
  if(before.error)return fail("unsupported",before.error);
  const after=parse(await api.sys_FileManager.getDocumentSource());
  if(after.error)return fail("unsupported",after.error);
  const final=await target();
  if(final.error)return fail("target_mismatch",final.error);
  if(initial.board_name!==final.board_name||initial.editor_version!==final.editor_version)
    return fail("target_mismatch","source_capture_target_changed");
  const beforeHash=await digest(before.bytes),afterHash=await digest(after.bytes);
  const summary={raw_before_bytes:before.bytes.length,raw_before_sha256:beforeHash,
    raw_after_bytes:after.bytes.length,raw_after_sha256:afterHash};
  if(before.stable!==after.stable||before.suffix!==after.suffix)
    return fail("target_mismatch","source_capture_stable_source_changed",summary);
  const rawEqual=before.raw===after.raw;
  const afterPrefix=rawEqual?new Uint8Array():encoder.encode(after.prefix);
  const transferBytes=before.bytes.length+afterPrefix.length;
  if(transferBytes>maximumBytes)
    return fail("unsupported","source_capture_transfer_limit",{...summary,transfer_decoded_bytes:transferBytes});
  const afterRecord={bytes:after.bytes.length,sha256:afterHash,
    representation:rawEqual?"same_as_source_before":"replace_source_before_dochead_prefix"};
  if(!rawEqual)afterRecord.dochead_prefix={bytes:afterPrefix.length,bytes_base64:encode(afterPrefix)};
  return {ok:true,status:"observed",read_only:true,project_uuid:a.expected_project_uuid,
    document_uuid:a.expected_document_uuid,pcb_uuid:a.pcb_uuid,schematic_uuid:a.schematic_uuid,
    page_uuid:a.page_uuid,board_name:initial.board_name,editor_version:initial.editor_version,
    source_document_sha256:await digest(encoder.encode(before.stable)),
    stable_source_algorithm:"existing-dochead-client-updateTime-version-exclusion/1",
    raw_bytes_equal:rawEqual,transfer_decoded_bytes:transferBytes,
    source_before:{bytes:before.bytes.length,sha256:beforeHash,bytes_base64:encode(before.bytes)},
    source_after:afterRecord,
    limitation:"Private source diagnostic only. Reconstruct source_after by replacing the source_before bytes before its first LF with dochead_prefix when present. Raw differences remain visible; the stable hash does not establish disk/source equivalence or Device resolution."};
}catch(error){
  return fail("unavailable","source_capture_read_failed",{error_name:error?.name??null});
}
