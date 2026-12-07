// Save only the exact focused PCB; disk persistence and independent reopen are separate checks.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
let stage="validate_arguments",nativeSaveDispatched=false,nativeSaveReturned=null;
const volatileHeadFields=["client","updateTime","version"];
const fail=(status,reason,extra={})=>({ok:false,status:nativeSaveDispatched?"outcome_unknown":status,
  failure_status:status,stage,reason,native_save_dispatched:nativeSaveDispatched,
  native_save_returned:nativeSaveReturned,retry_allowed:!nativeSaveDispatched,
  geometry_mutation_requested:false,disk_persistence_confirmed:false,...extra});
const validUuid=value=>typeof value==="string"&&/^[0-9a-f]{8,64}$/i.test(value);
const required=["expected_project_uuid","expected_document_uuid","pcb_uuid"];
if(required.some(key=>!validUuid(a[key]))||Object.keys(a).some(key=>!required.includes(key))||
    a.expected_document_uuid!==a.pcb_uuid)
  return fail("rejected","Exact project and focused PCB identities are required");
for(const [group,method] of [["sys_Environment","isClient"],["sys_Environment","isJLCEDAProEdition"],
  ["sys_Environment","isOnlineMode"],["sys_Environment","isHalfOfflineMode"],["sys_Environment","isOfflineMode"],
  ["dmt_Project","getCurrentProjectInfo"],["dmt_SelectControl","getCurrentDocumentInfo"],
  ["dmt_Board","getAllBoardsInfo"],["sys_FileManager","getDocumentSource"],["pcb_Document","save"]])
  if(typeof api?.[group]?.[method]!=="function")return fail("unsupported",`${group}.${method} is absent`);
if(typeof globalThis.crypto?.subtle?.digest!=="function")return fail("unsupported","SHA-256 is unavailable");
const hash=async bytes=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes)),
  byte=>byte.toString(16).padStart(2,"0")).join("");
const hashText=text=>hash(new TextEncoder().encode(text));
const reject=(code,message)=>{const error=new Error(message);error.code=code;throw error;};
const maskVolatileHeadValues=text=>{
  const skipSpace=start=>{while(/\s/.test(text[start]??""))start++;return start;};
  const stringEnd=start=>{
    if(text[start]!=="\"")throw new Error("DOCHEAD property name is not a JSON string");
    for(let index=start+1;index<text.length;index++){
      if(text[index]==="\\"){index++;continue;}
      if(text[index]==="\"")return index+1;
    }
    throw new Error("Unterminated DOCHEAD string");
  };
  if(text[skipSpace(0)]!=="{")throw new Error("DOCHEAD body is not an object");
  const seen=new Set(),values={},pieces=[];
  let index=skipSpace(skipSpace(0)+1),copied=0;
  while(index<text.length&&text[index]!=="}"){
    const keyEnd=stringEnd(index),key=JSON.parse(text.slice(index,keyEnd));
    if(seen.has(key))throw new Error("Duplicate DOCHEAD field cannot be safely normalized");
    seen.add(key);index=skipSpace(keyEnd);
    if(text[index]!==":")throw new Error("Invalid DOCHEAD property separator");
    const start=skipSpace(index+1);
    let cursor=start,depth=0;
    for(;cursor<text.length;cursor++){
      const token=text[cursor];
      if(token==="\""){cursor=stringEnd(cursor)-1;continue;}
      if(token==="{"||token==="[")depth++;
      else if(token==="}"||token==="]"){if(depth===0)break;depth--;}
      else if(token===","&&depth===0)break;
    }
    let end=cursor;
    while(end>start&&/\s/.test(text[end-1]))end--;
    if(volatileHeadFields.includes(key)){
      const value=JSON.parse(text.slice(start,end));
      if(value!==null&&typeof value==="object")
        throw new Error("Complex volatile DOCHEAD value cannot be safely normalized");
      values[key]=JSON.stringify(value);
      pieces.push(text.slice(copied,start),"null");copied=end;
    }
    index=skipSpace(cursor);
    if(text[index]===",")index=skipSpace(index+1);
    else if(text[index]!=="}")throw new Error("Invalid DOCHEAD value boundary");
  }
  if(text[index]!=="}"||skipSpace(index+1)!==text.length)
    throw new Error("Incomplete DOCHEAD normalization");
  pieces.push(text.slice(copied));
  return {masked:pieces.join(""),values};
};
const readIdentity=async()=>{
  const project=await api.dmt_Project.getCurrentProjectInfo();
  const focused=await api.dmt_SelectControl.getCurrentDocumentInfo();
  if(project?.uuid!==a.expected_project_uuid||focused?.uuid!==a.pcb_uuid||
      focused?.parentProjectUuid!==project.uuid||focused?.documentType!==3)
    reject("target_mismatch","The exact PCB is no longer focused in the expected project");
  const boards=await api.dmt_Board.getAllBoardsInfo();
  if(!Array.isArray(boards)||boards.length>64||boards.some(board=>
      !board||typeof board.name!=="string"))
    reject("unsupported","Board inventory is invalid or exceeds 64 entries");
  if(boards.some(board=>board.parentProjectUuid!==project.uuid))
    reject("target_mismatch","Board inventory contains another project");
  const matches=boards.filter(board=>board.pcb?.uuid===a.pcb_uuid);
  if(matches.length!==1||!validUuid(matches[0].schematic?.uuid))
    reject("target_mismatch","The PCB must uniquely belong to a Board with a schematic");
  // Compare declared tree identities too; a different Board association must not pass as a save.
  const tree=boards.map(board=>({name:board.name,project_uuid:board.parentProjectUuid,
    pcb_uuid:board.pcb?.uuid??null,schematic_uuid:board.schematic?.uuid??null,
    pages:(board.schematic?.page||[]).map(page=>({uuid:page?.uuid??null,name:page?.name??null}))}))
    .sort((left,right)=>JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return {project_uuid:project.uuid,document_uuid:focused.uuid,board_name:matches[0].name,
    schematic_uuid:matches[0].schematic.uuid,tree};
};
const readSource=async()=>{
  const source=await api.sys_FileManager.getDocumentSource();
  if(typeof source!=="string"||!source)throw new Error("PCB source is absent");
  const bytes=new TextEncoder().encode(source);
  if(bytes.length>32*1024*1024)throw new Error("PCB source exceeds 32 MiB");
  const newline=source.indexOf("\n"),rawHead=source.slice(0,newline<0?source.length:newline);
  const head=rawHead.replace(/\r$/,"");
  const split=head.indexOf("||");
  if(split<0||!head.endsWith("|"))throw new Error("PCB DOCHEAD delimiter is missing");
  const shell=JSON.parse(head.slice(0,split)),headBody=head.slice(split+2,-1),body=JSON.parse(headBody);
  if(!shell||Array.isArray(shell)||typeof shell!=="object"||shell.type!=="DOCHEAD"||
      !body||Array.isArray(body)||typeof body!=="object"||body.uuid!==a.pcb_uuid)
    throw new Error("PCB DOCHEAD does not identify the exact focused PCB");
  const stableHead={...body};
  for(const key of volatileHeadFields)delete stableHead[key];
  // Only scalar value tokens in this explicit DOCHEAD list may differ. Keeping
  // every other raw header byte prevents normalization from hiding other edits.
  const normalized=maskVolatileHeadValues(headBody),fieldHashes={};
  for(const [key,value] of Object.entries(normalized.values))fieldHashes[key]=await hashText(value);
  const recordBody=newline<0?"":source.slice(newline);
  return {raw_sha256:await hash(bytes),raw_size:bytes.length,
    raw_head_sha256:await hashText(rawHead),
    stable_head_sha256:await hashText(`${JSON.stringify(shell)}||${JSON.stringify(stableHead)}|`),
    masked_raw_head_sha256:await hashText(head.slice(0,split+2)+normalized.masked+"|"+(rawHead.endsWith("\r")?"\r":"")),
    volatile_dochead_field_sha256:fieldHashes,
    record_body_sha256:await hashText(recordBody),record_body_size:new TextEncoder().encode(recordBody).length};
};
const compareSources=(before,after)=>{
  const exact=before.raw_sha256===after.raw_sha256&&before.raw_size===after.raw_size,
    stableHead=before.stable_head_sha256===after.stable_head_sha256,
    maskedHead=before.masked_raw_head_sha256===after.masked_raw_head_sha256,
    recordBody=before.record_body_sha256===after.record_body_sha256&&before.record_body_size===after.record_body_size,
    changedFields=volatileHeadFields.filter(key=>before.volatile_dochead_field_sha256[key]!==after.volatile_dochead_field_sha256[key]),
    volatileOnly=!exact&&stableHead&&maskedHead&&recordBody&&changedFields.length>0;
  return {before,after,exact_raw_match:exact,stable_head_match:stableHead,masked_raw_head_match:maskedHead,
    record_body_match:recordBody,dochead_volatile_only_changes:volatileOnly,
    changed_volatile_dochead_fields:changedFields,allowed_volatile_dochead_fields:volatileHeadFields,
    design_source_match:exact||volatileOnly,source_text_returned:false};
};
const localModeConfirmed=()=>{
  const online=api.sys_Environment.isOnlineMode(),halfOffline=api.sys_Environment.isHalfOfflineMode(),
    offline=api.sys_Environment.isOfflineMode();
  return api.sys_Environment.isClient()===true&&api.sys_Environment.isJLCEDAProEdition()===true&&online===false&&
    ((halfOffline===true&&offline===false)||(halfOffline===false&&offline===true));
};
try{
  stage="validate_local_environment";
  if(!localModeConfirmed())
    return fail("rejected","Saving requires an explicitly local JLCEDA Pro client session");
  let editorVersion=null;
  if(typeof api.sys_Environment.getEditorCurrentVersion==="function"){
    try{editorVersion=api.sys_Environment.getEditorCurrentVersion();}catch(_){editorVersion=null;}
  }
  stage="verify_target_before_save";
  const before=await readIdentity();
  stage="read_source_before_save";
  const sourceBefore=await readSource();
  stage="recheck_target_before_save";
  if(JSON.stringify(await readIdentity())!==JSON.stringify(before))
    return fail("target_mismatch","Project, focused PCB or Board tree changed before save");
  if(!localModeConfirmed())
    return fail("rejected","EDA session local mode changed before save dispatch");
  stage="save_pcb_document";
  // Once dispatched, even false/throw cannot prove that no native write occurred.
  nativeSaveDispatched=true;
  const saved=await api.pcb_Document.save();
  nativeSaveReturned=typeof saved==="boolean"?saved:null;
  if(saved!==true)return fail("save_not_confirmed","PCB_Document.save did not return true");
  stage="verify_target_after_save";
  if(JSON.stringify(await readIdentity())!==JSON.stringify(before))
    return fail("target_mismatch","Project, focused PCB or Board tree changed while saving");
  if(!localModeConfirmed())
    return fail("mode_changed","EDA session is no longer explicitly in local mode",{source_unchanged:null});
  stage="read_source_after_save";
  const sourceAfter=await readSource(),sourceCheck=compareSources(sourceBefore,sourceAfter);
  stage="recheck_target_after_source";
  if(JSON.stringify(await readIdentity())!==JSON.stringify(before))
    return fail("target_mismatch","Project, focused PCB or Board tree changed during source readback",{source_check:sourceCheck});
  if(!sourceCheck.design_source_match)return fail("source_changed","PCB source changed outside the exact DOCHEAD value allowance",{source_check:sourceCheck});
  return {ok:true,status:"pcb_save_returned_true",stage:"completed",project_uuid:before.project_uuid,
    pcb_uuid:before.document_uuid,board_name:before.board_name,schematic_uuid:before.schematic_uuid,
    native_save_dispatched:true,native_save_returned:true,retry_allowed:false,
    read_only_design:false,geometry_mutation_requested:false,design_geometry_mutated:false,
    source_unchanged:true,raw_source_unchanged:sourceCheck.exact_raw_match,
    dochead_volatile_only_changes:sourceCheck.dochead_volatile_only_changes,source_check:sourceCheck,
    editor_version:editorVersion,
    persistence:{pcb_save_chain_confirmed:true,disk_persistence_confirmed:false,
      schematic_source_barrier:{status:"not_requested",reason:"This action performs no schematic Source writes"},
      independent_reopen_required:true},
    limitations:["The PCB save return value confirms only that the editor save chain reported no error.",
      "Disk files, schematic persistence and independent-session data integrity require separate verification."]};
}catch(error){return fail(error?.code??"unavailable",String(error?.message??error));}
