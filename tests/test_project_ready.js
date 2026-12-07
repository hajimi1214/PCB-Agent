// Synthetic project-ready contracts; no EDA client or project is opened.
const assert=require("node:assert/strict");
const {createHash,webcrypto}=require("node:crypto");
const fs=require("node:fs"),path=require("node:path"),test=require("node:test");
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const source=fs.readFileSync(path.resolve(__dirname,
  "../src/pcb_agent/adapters/lceda/actions/wait_project_ready.js"),"utf8");
const project="a".repeat(64),other="b".repeat(64),document="c".repeat(32);
function fixture(){
  const state={waitCalls:[],projectReads:0,focusReads:0,currentProject:project,focus:null};
  const api={
    dmt_Project:{waitForReady:async(...parameters)=>{state.waitCalls.push(parameters);return true;},
      getCurrentProjectInfo:async()=>{state.projectReads++;return {uuid:state.currentProject};}},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>{state.focusReads++;return state.focus;}},
    sys_Environment:{getEditorCurrentVersion:()=>"synthetic-4.1.126"},
  };
  return {state,api};
}
const run=(api,args={expected_project_uuid:project},globals={crypto:webcrypto})=>
  new AsyncFunction("eda","__CLI__","globalThis",source)(api,{args},globals);

test("exact project readiness is awaited before project reads and is hash recorded",async()=>{
  const {api,state}=fixture();
  api.dmt_Project.waitForReady=async(...parameters)=>{
    assert.equal(state.projectReads,0);state.waitCalls.push(parameters);return true;
  };
  const result=await run(api);
  assert.equal(result.ok,true);assert.equal(result.status,"ready");assert.equal(result.read_only,true);
  assert.deepEqual(state.waitCalls,[[project,30000]]);assert.equal(state.projectReads,2);
  assert.equal(result.project_uuid,project);assert.equal(result.wait_timeout_ms,30000);
  assert.equal(result.project_ready_returned,true);assert.equal(result.current_document,null);
  assert.equal(result.editor_version,"synthetic-4.1.126");
  assert.deepEqual(result.wait_parameters,{expected_project_uuid:project,timeout_ms:30000});
  assert.equal(result.wait_parameters_sha256,createHash("sha256").update(JSON.stringify(result.wait_parameters)).digest("hex"));
});

test("a document in the exact project is retained in the read-only receipt",async()=>{
  const {api,state}=fixture();state.focus={uuid:document,parentProjectUuid:project,documentType:3};
  const result=await run(api);
  assert.equal(result.ok,true);
  assert.deepEqual(result.current_document,{uuid:document,project_uuid:project,document_type:3});
});

test("an undefined focused document still requires the exact loaded project",async()=>{
  const {api,state}=fixture();state.focus=undefined;
  const result=await run(api);assert.equal(result.ok,true);assert.equal(result.current_document,null);
});

for(const args of [{},{expected_project_uuid:""},{expected_project_uuid:"not-a-uuid"},
  {expected_project_uuid:"a".repeat(65)},{expected_project_uuid:project,timeout_ms:999999}])
  test(`invalid argument shape refuses without a wait (${JSON.stringify(args)})`,async()=>{
    const {api,state}=fixture(),result=await run(api,args);
    assert.equal(result.ok,false);assert.equal(result.status,"rejected");
    assert.equal(result.wait_dispatched,false);assert.equal(state.waitCalls.length,0);assert.equal(state.projectReads,0);
  });

for(const [group,method] of [["dmt_Project","waitForReady"],["dmt_Project","getCurrentProjectInfo"],
  ["dmt_SelectControl","getCurrentDocumentInfo"],["sys_Environment","getEditorCurrentVersion"]])
  test(`missing ${group}.${method} fails closed before waiting`,async()=>{
    const {api,state}=fixture();delete api[group][method];
    const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"unsupported");
    assert.equal(state.waitCalls.length,0);assert.equal(state.projectReads,0);
  });

test("missing parameter hashing capability cannot emit a ready receipt",async()=>{
  const {api,state}=fixture(),result=await run(api,{expected_project_uuid:project},{});
  assert.equal(result.ok,false);assert.equal(result.status,"unsupported");assert.equal(state.waitCalls.length,0);
});

for(const returned of [false,undefined,null,1,"true",{ok:true}])
  test(`only literal true can pass the readiness barrier: ${typeof returned}`,async()=>{
    const {api,state}=fixture();api.dmt_Project.waitForReady=async(...parameters)=>{
      state.waitCalls.push(parameters);return returned;
    };
    const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"unavailable");
    assert.equal(result.wait_dispatched,true);assert.equal(state.waitCalls.length,1);
    assert.equal(state.projectReads,0);assert.equal(state.focusReads,0);
    assert.equal(result.project_ready_returned,returned===false?false:null);
  });

test("wait exceptions are unavailable and never reported as an empty ready project",async()=>{
  const {api,state}=fixture();api.dmt_Project.waitForReady=async(...parameters)=>{
    state.waitCalls.push(parameters);throw new Error("synthetic wait failure");
  };
  const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"unavailable");
  assert.equal(result.project_uuid,undefined);assert.equal(state.waitCalls.length,1);assert.equal(state.projectReads,0);
});

for(const value of [null,undefined,{},[],{uuid:other}])
  test(`absent or mismatched project after a true wait fails (${JSON.stringify(value)})`,async()=>{
    const {api}=fixture();api.dmt_Project.getCurrentProjectInfo=async()=>value;
    const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"target_mismatch");
    assert.equal(result.project_ready_returned,true);
  });

for(const value of [{uuid:document,parentProjectUuid:other},{uuid:document},{},[],"invalid"])
  test(`incomplete or foreign focus cannot pass (${JSON.stringify(value)})`,async()=>{
    const {api,state}=fixture();state.focus=value;
    const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"target_mismatch");
  });

test("project drift while reading focus fails the final identity check",async()=>{
  const {api,state}=fixture();api.dmt_SelectControl.getCurrentDocumentInfo=async()=>{
    state.currentProject=other;return null;
  };
  const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"target_mismatch");
});

for(const version of [undefined,null,"",{version:"synthetic"}])
  test(`unreported editor version cannot yield ready (${typeof version})`,async()=>{
    const {api,state}=fixture();api.sys_Environment.getEditorCurrentVersion=()=>version;
    const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"unsupported");
    assert.equal(state.waitCalls.length,0);
  });

test("the action cannot call open, save, close, or a design write",async()=>{
  const {api}=fixture();
  const forbidden=()=>{throw new Error("synthetic forbidden mutation");};
  api.dmt_Project.openProject=forbidden;api.dmt_Project.createProject=forbidden;
  api.pcb_Document={save:forbidden,importChanges:forbidden};
  api.dmt_EditorControl={closeDocument:forbidden,openDocument:forbidden};
  assert.equal((await run(api)).ok,true);
});
