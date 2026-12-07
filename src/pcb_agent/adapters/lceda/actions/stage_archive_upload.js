// __PINNED_UPLOAD_ARGS__ is a JSON data constant staged by the dedicated runtime.
const a=__PINNED_UPLOAD_ARGS__;
const api=typeof eda==="undefined"?null:eda;
const fail=(status,reason)=>({ok:false,status,reason,design_geometry_mutated:false,retry_allowed:false});
if(!a||typeof a.transfer_id!=="string"||!/^[0-9a-f]{32}$/.test(a.transfer_id)||
   typeof a.expected_source_sha256!=="string"||!/^[0-9a-f]{64}$/.test(a.expected_source_sha256)||
   typeof a.chunk_sha256!=="string"||!/^[0-9a-f]{64}$/.test(a.chunk_sha256)||
   !Number.isSafeInteger(a.expected_source_size)||a.expected_source_size<1||a.expected_source_size>32*1024*1024||
   !Number.isSafeInteger(a.offset)||a.offset<0||a.offset>=a.expected_source_size||
   typeof a.chunk_base64!=="string"||a.chunk_base64.length>174764||
   !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(a.chunk_base64))
  return fail("rejected","Invalid bounded archive chunk declaration");
for(const method of ["isClient","isJLCEDAProEdition","isOnlineMode","isHalfOfflineMode","isOfflineMode"])
  if(typeof api?.sys_Environment?.[method]!=="function")return fail("unsupported","Runtime mode API absent");
if(api.sys_Environment.isClient()!==true||api.sys_Environment.isJLCEDAProEdition()!==true||
   api.sys_Environment.isOnlineMode()!==false||
   !((api.sys_Environment.isHalfOfflineMode()===true&&api.sys_Environment.isOfflineMode()===false)||
     (api.sys_Environment.isHalfOfflineMode()===false&&api.sys_Environment.isOfflineMode()===true)))
  return fail("rejected","Upload staging requires desktop Pro local mode");
if(typeof api?.dmt_Project?.getCurrentProjectInfo!=="function"||
   typeof globalThis.crypto?.subtle?.digest!=="function"||typeof globalThis.atob!=="function")
  return fail("unsupported","Blank-project or bounded hashing API absent");
if((await api.dmt_Project.getCurrentProjectInfo())?.uuid)
  return fail("target_mismatch","Archive staging requires an owned blank session");
const slot="__PCB_AGENT_NATIVE_ARCHIVE_UPLOAD_V1__";
let state=globalThis[slot];
if(!state){
  if(a.offset!==0)return fail("rejected","First archive chunk must start at zero");
  state={transfer_id:a.transfer_id,source_sha256:a.expected_source_sha256,size:a.expected_source_size,
    bytes:new Uint8Array(a.expected_source_size),received:0,status:"staging",busy:false};
  globalThis[slot]=state;
}
if(state.transfer_id!==a.transfer_id||state.source_sha256!==a.expected_source_sha256||
   state.size!==a.expected_source_size||state.received!==a.offset||state.status!=="staging"||state.busy)
  return fail("rejected","Upload identity, offset or one-attempt state differs");
state.busy=true;
try{
  const binary=globalThis.atob(a.chunk_base64);
  if(binary.length<1||binary.length>128*1024||a.offset+binary.length>state.size)
    throw new Error("Chunk byte bounds invalid");
  const bytes=Uint8Array.from(binary,ch=>ch.charCodeAt(0));
  const hash=async value=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",value)),
    x=>x.toString(16).padStart(2,"0")).join("");
  if(await hash(bytes)!==a.chunk_sha256)throw new Error("Chunk SHA differs");
  if((await api.dmt_Project.getCurrentProjectInfo())?.uuid)throw new Error("Blank project changed");
  state.bytes.set(bytes,a.offset);state.received+=bytes.length;
  if(state.received===state.size){
    if(await hash(state.bytes)!==state.source_sha256)throw new Error("Complete archive SHA differs");
    state.status="ready";
  }
  return {ok:true,status:state.status,transfer_id:state.transfer_id,source_sha256:state.source_sha256,
    bytes_received:state.received,source_size:state.size,chunk_sha256:a.chunk_sha256,
    design_geometry_mutated:false,cloud_upload:false};
}catch(error){
  state.status="failed";state.bytes.fill(0);
  return fail("staging_failed","Upload verification failed; one-attempt state retained");
}finally{state.busy=false;}
