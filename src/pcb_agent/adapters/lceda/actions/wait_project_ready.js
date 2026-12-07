// Read-only readiness barrier for one explicit project; never opens or writes a project.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
const waitTimeoutMs=30000;
let stage="validate_arguments",waitDispatched=false,readyReturned=null;
const fail=(status,reason)=>({ok:false,status,read_only:true,stage,reason,
  wait_dispatched:waitDispatched,project_ready_returned:readyReturned,wait_timeout_ms:waitTimeoutMs});
if(typeof a.expected_project_uuid!=="string"||!/^[0-9a-f]{8,64}$/i.test(a.expected_project_uuid)||
    Object.keys(a).some(key=>key!=="expected_project_uuid"))
  return fail("rejected","One exact expected project UUID is required");
for(const [group,method] of [["dmt_Project","waitForReady"],["dmt_Project","getCurrentProjectInfo"],
  ["dmt_SelectControl","getCurrentDocumentInfo"],["sys_Environment","getEditorCurrentVersion"]])
  if(typeof api?.[group]?.[method]!=="function")return fail("unsupported",`${group}.${method} is absent`);
if(typeof globalThis.crypto?.subtle?.digest!=="function")return fail("unsupported","SHA-256 is unavailable");
try{
  stage="read_editor_version";
  const editorVersion=api.sys_Environment.getEditorCurrentVersion();
  if(typeof editorVersion!=="string"||!editorVersion||editorVersion.length>128)
    return fail("unsupported","The editor version was not explicitly reported");
  const parameters={expected_project_uuid:a.expected_project_uuid,timeout_ms:waitTimeoutMs};
  const parameterBytes=new TextEncoder().encode(JSON.stringify(parameters));
  const parameterDigest=await globalThis.crypto.subtle.digest("SHA-256",parameterBytes);
  const parameterHash=Array.from(new Uint8Array(parameterDigest),byte=>byte.toString(16).padStart(2,"0")).join("");
  stage="wait_for_project_ready";
  waitDispatched=true;
  const ready=await api.dmt_Project.waitForReady(a.expected_project_uuid,waitTimeoutMs);
  readyReturned=typeof ready==="boolean"?ready:null;
  if(ready!==true)return fail("unavailable","The explicit project did not report ready within 30000 ms");
  stage="verify_current_project";
  const project=await api.dmt_Project.getCurrentProjectInfo();
  if(project?.uuid!==a.expected_project_uuid)
    return fail("target_mismatch","The ready project is not the explicitly requested project");
  stage="verify_focused_document";
  const current=await api.dmt_SelectControl.getCurrentDocumentInfo();
  if(current!==undefined&&current!==null&&(!current||Array.isArray(current)||typeof current!=="object"||
      typeof current.uuid!=="string"||!current.uuid||current.parentProjectUuid!==a.expected_project_uuid))
    return fail("target_mismatch","The focused document is invalid or belongs to another project");
  stage="recheck_current_project";
  const after=await api.dmt_Project.getCurrentProjectInfo();
  if(after?.uuid!==a.expected_project_uuid)
    return fail("target_mismatch","The project changed during the ready-state observation");
  return {ok:true,status:"ready",read_only:true,stage:"completed",project_uuid:project.uuid,
    wait_dispatched:true,project_ready_returned:true,wait_timeout_ms:waitTimeoutMs,
    current_document:current==null?null:{uuid:current.uuid,project_uuid:current.parentProjectUuid,
      document_type:current.documentType??null},editor_version:editorVersion,
    wait_parameters:parameters,wait_parameters_sha256:parameterHash,wait_parameters_serialization:"JSON.stringify",
    limitation:"Project-tree readiness does not prove document-canvas readiness, disk persistence, connectivity, or engineering acceptance."};
}catch(error){return fail("unavailable",String(error?.message??error));}
