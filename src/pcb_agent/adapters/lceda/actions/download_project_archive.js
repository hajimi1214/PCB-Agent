// Bounded read-only transfer of one native archive, independent of filesystem permissions.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
const fail=(status,reason)=>({ok:false,status,reason,read_only_design:true});
if(typeof a.expected_project_uuid!=="string"||!/^[0-9a-f]{8,64}$/i.test(a.expected_project_uuid)||
   typeof a.transfer_id!=="string"||!/^[0-9a-f]{32}$/.test(a.transfer_id)||
   !Number.isSafeInteger(a.offset)||a.offset<0||a.offset>32*1024*1024||
   !(a.expected_archive_sha256===null&&a.offset===0||
     typeof a.expected_archive_sha256==="string"&&/^[0-9a-f]{64}$/.test(a.expected_archive_sha256)))
  return fail("rejected","Exact project, transfer identity, offset and archive hash are required");
if(typeof api?.dmt_Project?.getCurrentProjectInfo!=="function"||
   typeof api?.sys_FileManager?.getProjectFile!=="function"||
   typeof globalThis.crypto?.subtle?.digest!=="function"||typeof globalThis.btoa!=="function")
  return fail("unsupported","Native project download or bounded hashing is unavailable");
if((await api.dmt_Project.getCurrentProjectInfo())?.uuid!==a.expected_project_uuid)
  return fail("target_mismatch","Expected project is not current");
const slot="__PCB_AGENT_NATIVE_ARCHIVE_DOWNLOAD_V1__";
let state=globalThis[slot];
const hash=async bytes=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes)),
  x=>x.toString(16).padStart(2,"0")).join("");
if(a.expected_archive_sha256===null){
  if(state&&Date.now()-state.created_at<10*60*1000)
    return fail("rejected","A bounded download is already active; finish or let it expire");
  const file=await api.sys_FileManager.getProjectFile("exported-cloud-g0",undefined,"epro2");
  if(!file||typeof file.arrayBuffer!=="function"||!Number.isSafeInteger(file.size)||file.size<=0||file.size>32*1024*1024)
    return fail("unsupported","Native archive absent or exceeds 32 MiB");
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(bytes.byteLength!==file.size)return fail("incomplete","Native File byte length changed");
  state={transfer_id:a.transfer_id,project_uuid:a.expected_project_uuid,created_at:Date.now(),
    bytes,sha256:await hash(bytes)};
  globalThis[slot]=state;
}
if(!state||state.transfer_id!==a.transfer_id||state.project_uuid!==a.expected_project_uuid||
   Date.now()-state.created_at>10*60*1000||
   a.expected_archive_sha256!==null&&state.sha256!==a.expected_archive_sha256)
  return fail("target_mismatch","Exact cached archive transfer is absent or expired");
if(a.offset>state.bytes.byteLength)return fail("rejected","Offset exceeds pinned archive");
const bytes=state.bytes.slice(a.offset,Math.min(a.offset+256*1024,state.bytes.byteLength));
let binary="";
for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
if((await api.dmt_Project.getCurrentProjectInfo())?.uuid!==a.expected_project_uuid)
  return fail("target_mismatch","Project changed during archive transfer");
const result={ok:true,status:a.offset===state.bytes.byteLength?"released":"archive_chunk",
  read_only_design:true,design_geometry_mutated:false,cloud_project_created:false,
  project_uuid:state.project_uuid,transfer_id:state.transfer_id,offset:a.offset,
  next_offset:a.offset+bytes.length,archive_size:state.bytes.byteLength,archive_sha256:state.sha256,
  chunk_size:bytes.length,chunk_sha256:await hash(bytes),bytes_base64:globalThis.btoa(binary)};
if(a.offset===state.bytes.byteLength){state.bytes.fill(0);delete globalThis[slot];}
return result;
