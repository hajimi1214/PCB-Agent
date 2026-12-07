// Download an exact existing project to one isolated local archive. No cloud writes.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
const fail=(status,reason,extra={})=>({ok:false,status,reason,read_only_design:true,...extra});
const has=(group,method)=>typeof api?.[group]?.[method]==="function";
if(typeof a.expected_project_uuid!=="string"||!/^[0-9a-f]{8,64}$/i.test(a.expected_project_uuid)||
   typeof a.output_path!=="string"||!(/^[A-Za-z]:\//.test(a.output_path.replace(/\\/g,"/")))||
   !a.output_path.replace(/\\/g,"/").endsWith("/local/g0/exported-cloud-g0.epro2")||
   a.output_path.replace(/\\/g,"/").split("/").some(part=>part===".."||part===".")||
   typeof a.use_save_dialog!=="boolean")
  return fail("rejected","Exact project, isolated archive path and explicit dialog choice required");
for(const [group,method] of [["dmt_Project","getCurrentProjectInfo"],
    ["sys_FileManager","getProjectFile"],["sys_FileSystem","existsPathInFileSystem"],
    ["sys_FileSystem",a.use_save_dialog?"saveFile":"saveFileToFileSystem"]])
  if(!has(group,method))return fail("unsupported",`${group}.${method} is absent`);
const project=await api.dmt_Project.getCurrentProjectInfo();
if(project?.uuid!==a.expected_project_uuid)return fail("target_mismatch","Expected project is not current");
if(await api.sys_FileSystem.existsPathInFileSystem(a.output_path))
  return fail("rejected","Archive destination already exists; overwrite is forbidden");
let file;
try{file=await api.sys_FileManager.getProjectFile("exported-cloud-g0",undefined,"epro2");}
catch(error){return fail("unavailable","Official project download failed",{error_name:error?.name??null});}
if(!file||typeof file.arrayBuffer!=="function"||!Number.isInteger(file.size)||file.size<=0||file.size>32*1024*1024)
  return fail("unsupported","Native archive absent or exceeds 32 MiB");
const buffer=await file.arrayBuffer();
if(buffer.byteLength!==file.size||typeof globalThis.crypto?.subtle?.digest!=="function")
  return fail("unsupported","Archive size or SHA-256 capability invalid");
const digest=await globalThis.crypto.subtle.digest("SHA-256",buffer);
const sha256=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
if((await api.dmt_Project.getCurrentProjectInfo())?.uuid!==project.uuid)
  return fail("target_mismatch","Project changed during download");
const common={read_only_design:true,design_geometry_mutated:false,cloud_project_created:false,
  project_uuid:project.uuid,archive_sha256:sha256,archive_size:file.size,
  output_path:a.output_path,use_save_dialog:a.use_save_dialog};
try{
  if(a.use_save_dialog){
    await api.sys_FileSystem.saveFile(file,"exported-cloud-g0.epro2");
    return {ok:true,status:"download_dialog_completed",...common,
      limitation:"Verify exact local file bytes and archive Board inventory independently"};
  }
  const saved=await api.sys_FileSystem.saveFileToFileSystem(a.output_path,file);
  if(saved!==true)return fail("local_file_write_not_confirmed","Native filesystem write returned false",common);
  return {ok:true,status:"archive_downloaded",...common,
    limitation:"Verify exact local file bytes and archive Board inventory independently"};
}catch(error){
  return fail("local_file_outcome_unknown","File save dispatched without confirmed completion",{
    ...common,error_name:error?.name??null,file_may_exist:true,retry_allowed:false});
}
