// Import exactly one hash-bound isolated archive to a fresh local native project.
// __PINNED_ARCHIVE_B64__ is a JSON string constant staged by FixedRuntime.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
const fail=(status,reason,extra={})=>({ok:false,status,reason,project_may_exist:false,import_dispatched:false,retry_allowed:false,...extra});
const normalize=value=>String(value??"").replace(/\\/g,"/");
if(!["/local/g0/source-project.epro2","/local/g0/exported-cloud-g0.epro2"].some(suffix=>normalize(a.source_path).endsWith(suffix))||
   !normalize(a.project_directory).endsWith("/local/g0/native-project")||
   normalize(a.source_path).includes("..")||normalize(a.project_directory).includes("..")||
   !/^[0-9a-f]{64}$/.test(a.expected_source_sha256??"")||
   !Number.isSafeInteger(a.expected_source_size)||a.expected_source_size<=0||a.expected_source_size>100*1024*1024)
  return fail("rejected","Fresh isolated local target and exact archive size/SHA-256 are required");
for(const [group,method] of [["sys_Environment","isClient"],["sys_Environment","isJLCEDAProEdition"],
  ["sys_Environment","isOnlineMode"],["sys_Environment","isHalfOfflineMode"],["sys_Environment","isOfflineMode"],
  ["sys_Environment","getEditorCurrentVersion"],["dmt_Project","getCurrentProjectInfo"],
  ["dmt_Project","openProject"],["dmt_Project","waitForReady"],["dmt_Board","getAllBoardsInfo"],
  ["sys_FileManager","importProjectByProjectFile"]])
  if(typeof api?.[group]?.[method]!=="function")return fail("unsupported",`${group}.${method} is absent`);
const localModeConfirmed=()=>{
  const environment=api.sys_Environment;
  const client=environment.isClient(),pro=environment.isJLCEDAProEdition(),online=environment.isOnlineMode();
  const half=environment.isHalfOfflineMode(),offline=environment.isOfflineMode();
  return client===true&&pro===true&&online===false&&
    ((half===true&&offline===false)||(half===false&&offline===true));
};
let imported,digest=null,dispatched=false;
try{
  if(!localModeConfirmed())
    return fail("unsupported","Local-only import requires confirmed Pro desktop half-offline or offline mode");
  if((await api.dmt_Project.getCurrentProjectInfo())?.uuid)
    return fail("target_mismatch","Archive import requires an explicitly owned blank session");
  if(typeof __PINNED_ARCHIVE_B64__!=="string"||typeof File!=="function"||typeof globalThis.atob!=="function")
    return fail("unsupported","Native File/Base64 construction is unavailable");
  const binary=globalThis.atob(__PINNED_ARCHIVE_B64__);
  if(binary.length!==a.expected_source_size)return fail("rejected","Decoded archive size mismatch");
  const bytes=Uint8Array.from(binary,character=>character.charCodeAt(0));
  const hash=await globalThis.crypto.subtle.digest("SHA-256",bytes);
  digest=Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,"0")).join("");
  if(digest!==a.expected_source_sha256)return fail("target_mismatch","Decoded archive SHA-256 mismatch");
  const file=new File([bytes],"source-project.epro2",{type:"application/zip"});
  if((await api.dmt_Project.getCurrentProjectInfo())?.uuid)
    return fail("target_mismatch","Blank project changed before native import");
  if(!localModeConfirmed())return fail("rejected","Local mode changed before native import");
  dispatched=true;
  imported=await api.sys_FileManager.importProjectByProjectFile(file,"JLCEDA Pro",
    {associateFootprint:true,associate3DModel:false},
    {operation:"Offline Client Local Path",folderPath:normalize(a.project_directory),fileFormat:"eprj3"});
  if(!imported?.uuid)throw new Error("Official import returned no exact project identity");
  if(!localModeConfirmed())throw new Error("Runtime mode changed during native import");
  const opened=await api.dmt_Project.openProject(imported.uuid)===true;
  const ready=opened&&await api.dmt_Project.waitForReady(imported.uuid,30000)===true;
  const project=ready?await api.dmt_Project.getCurrentProjectInfo():null;
  const boards=ready?await api.dmt_Board.getAllBoardsInfo():null;
  if(!ready||project?.uuid!==imported.uuid||!Array.isArray(boards)||!boards.length||boards.length>64||
     boards.some(board=>board?.parentProjectUuid!==project.uuid||!board?.pcb?.uuid||!board?.schematic?.uuid))
    throw new Error("Imported local project identity/tree was not fully verified");
  if(!localModeConfirmed())throw new Error("Runtime mode changed during native import");
  return {ok:true,status:"local_project_imported",local_only:true,cloud_upload:false,
    editor_version:api.sys_Environment.getEditorCurrentVersion(),project_uuid:project.uuid,
    source_sha256:digest,source_size:bytes.length,project_directory:normalize(a.project_directory),
    import_dispatched:true,retry_allowed:false,file_construction:"hash-bound native File",
    boards:boards.map(board=>({board_name:board.name,pcb_uuid:board.pcb.uuid,
      schematic_uuid:board.schematic.uuid,page_count:board.schematic.page?.length??null}))};
}catch(error){
  return fail(dispatched?"outcome_unknown":"rejected","Native archive import completion was not verified",{
    project_may_exist:dispatched,import_dispatched:dispatched,project_uuid:imported?.uuid??null,
    source_sha256:digest,error_name:error?.name??null});
}
