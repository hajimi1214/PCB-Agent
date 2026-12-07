// Import exactly once from the fully verified session-local upload buffer.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
const fail=(status,reason,extra={})=>({ok:false,status,reason,project_may_exist:false,retry_allowed:false,...extra});
const normalize=value=>String(value??"").replace(/\\/g,"/");
const source=normalize(a.source_path),destination=normalize(a.project_directory);
if(typeof a.transfer_id!=="string"||!/^[0-9a-f]{32}$/.test(a.transfer_id)||
   !["/local/g0/source-project.epro2","/local/g0/exported-cloud-g0.epro2"].some(suffix=>source.endsWith(suffix))||
   !destination.endsWith("/local/g0/native-project")||source.includes("..")||destination.includes("..")||
   !/^[0-9a-f]{64}$/.test(a.expected_source_sha256??"")||
   !Number.isSafeInteger(a.expected_source_size)||a.expected_source_size<1||a.expected_source_size>32*1024*1024)
  return fail("rejected","Exact isolated target and upload digest required");
for(const [group,methods] of [["sys_Environment",["isClient","isJLCEDAProEdition","isOnlineMode",
    "isHalfOfflineMode","isOfflineMode","getEditorCurrentVersion"]],
    ["dmt_Project",["getCurrentProjectInfo","openProject","waitForReady"]],
    ["dmt_Board",["getAllBoardsInfo"]],["sys_FileManager",["importProjectByProjectFile"]]])
  for(const method of methods)if(typeof api?.[group]?.[method]!=="function")return fail("unsupported",`${group}.${method} absent`);
if(api.sys_Environment.isClient()!==true||api.sys_Environment.isJLCEDAProEdition()!==true||
   api.sys_Environment.isOnlineMode()!==false||
   !((api.sys_Environment.isHalfOfflineMode()===true&&api.sys_Environment.isOfflineMode()===false)||
     (api.sys_Environment.isHalfOfflineMode()===false&&api.sys_Environment.isOfflineMode()===true)))
  return fail("rejected","Native import requires Pro desktop local mode");
if((await api.dmt_Project.getCurrentProjectInfo())?.uuid)
  return fail("target_mismatch","Native import requires an owned blank session");
const state=globalThis.__PCB_AGENT_NATIVE_ARCHIVE_UPLOAD_V1__;
if(!state||state.status!=="ready"||state.busy||state.transfer_id!==a.transfer_id||
   state.source_sha256!==a.expected_source_sha256||state.size!==a.expected_source_size||state.received!==state.size||
   !(state.bytes instanceof Uint8Array)||state.bytes.byteLength!==state.size||typeof File!=="function")
  return fail("rejected","Verified upload buffer absent or differs");
state.status="verifying";
let dispatched=false,imported;
try{
  const digest=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",state.bytes)),
    x=>x.toString(16).padStart(2,"0")).join("");
  if(digest!==a.expected_source_sha256)throw new Error("Upload buffer digest changed");
  const file=new File([state.bytes],"source-project.epro2",{type:"application/zip"});
  if((await api.dmt_Project.getCurrentProjectInfo())?.uuid)throw new Error("Blank project changed");
  state.status="importing";dispatched=true;
  imported=await api.sys_FileManager.importProjectByProjectFile(file,"JLCEDA Pro",
    {associateFootprint:true,associate3DModel:false},
    {operation:"Offline Client Local Path",folderPath:destination,fileFormat:"eprj3"});
  if(!imported?.uuid)throw new Error("Native import returned no project identity");
  const opened=await api.dmt_Project.openProject(imported.uuid)===true;
  const ready=opened&&await api.dmt_Project.waitForReady(imported.uuid,30000)===true;
  const project=ready?await api.dmt_Project.getCurrentProjectInfo():null;
  const boards=ready?await api.dmt_Board.getAllBoardsInfo():null;
  if(!ready||project?.uuid!==imported.uuid||!Array.isArray(boards)||!boards.length||boards.length>64||
     boards.some(b=>b?.parentProjectUuid!==project.uuid||!b?.pcb?.uuid||!b?.schematic?.uuid)||
     api.sys_Environment.isOnlineMode()!==false)throw new Error("Imported project identity or local mode unconfirmed");
  state.status="committed";state.bytes.fill(0);
  return {ok:true,status:"local_project_imported",local_only:true,cloud_upload:false,
    project_uuid:project.uuid,source_sha256:digest,source_size:state.size,project_directory:destination,
    transfer_id:state.transfer_id,editor_version:api.sys_Environment.getEditorCurrentVersion(),
    file_construction:"hash-bound chunked native File",import_dispatched:true,retry_allowed:false,
    boards:boards.map(b=>({board_name:b.name,pcb_uuid:b.pcb.uuid,schematic_uuid:b.schematic.uuid,
      page_count:b.schematic.page?.length??null}))};
}catch(error){
  state.status=dispatched?"outcome_unknown":"failed";state.bytes.fill(0);
  return fail(dispatched?"outcome_unknown":"rejected","Native import completion was not verified",{
    import_dispatched:dispatched,project_may_exist:dispatched,project_uuid:imported?.uuid??null,
    transfer_id:state.transfer_id,error_name:error?.name??null});
}
