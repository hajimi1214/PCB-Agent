// Synthetic contracts only: these objects never connect to an EDA process.
const assert=require("node:assert/strict");
const {createHash,webcrypto}=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");
const test=require("node:test");
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const source=fs.readFileSync(path.resolve(__dirname,
  "../src/pcb_agent/adapters/lceda/actions/save_native_project.js"),"utf8");
const ID={project:"a".repeat(32),pcb:"b".repeat(16),schematic:"c".repeat(16)};
const args={expected_project_uuid:ID.project,expected_document_uuid:ID.pcb,pcb_uuid:ID.pcb};
const hash=text=>createHash("sha256").update(text).digest("hex");
const documentSource=(head={},record={type:"COMPONENT",id:"component-1",x:10})=>
  JSON.stringify({type:"DOCHEAD",id:"header",ticket:1})+"||"+
  JSON.stringify({uuid:ID.pcb,client:"synthetic",updateTime:1,version:"test",...head})+"|\n"+
  JSON.stringify(record)+"|\n";

function fixture(){
  const state={saveCalls:0,sourceCalls:0,source:documentSource(),project:ID.project,focus:ID.pcb,
    parent:ID.project,documentType:3,boardName:"Synthetic Board",schematic:ID.schematic};
  const api={
    sys_Environment:{isClient:()=>true,isJLCEDAProEdition:()=>true,isOnlineMode:()=>false,
      isHalfOfflineMode:()=>true,isOfflineMode:()=>false,getEditorCurrentVersion:()=>"synthetic"},
    dmt_Project:{getCurrentProjectInfo:async()=>({uuid:state.project})},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:state.focus,parentProjectUuid:state.parent,
      documentType:state.documentType})},
    dmt_Board:{getAllBoardsInfo:async()=>[{name:state.boardName,parentProjectUuid:ID.project,
      pcb:{uuid:ID.pcb},schematic:{uuid:state.schematic,page:[]}}]},
    sys_FileManager:{getDocumentSource:async()=>{state.sourceCalls++;return state.source;}},
    pcb_Document:{save:async()=>{state.saveCalls++;return true;}},
  };
  return {state,api};
}
const run=(api,options=args,globals={crypto:webcrypto})=>
  new AsyncFunction("eda","__CLI__","globalThis",source)(api,{args:options},globals);
const expectNoDispatch=(result,state,status)=>{
  assert.equal(result.ok,false);assert.equal(result.status,status);
  assert.equal(result.native_save_dispatched,false);assert.equal(result.retry_allowed,true);
  assert.equal(state.saveCalls,0);
};
const expectUnknown=(result,state)=>{
  assert.equal(result.ok,false);assert.equal(result.status,"outcome_unknown");
  assert.equal(result.native_save_dispatched,true);assert.equal(result.retry_allowed,false);
  assert.equal(result.disk_persistence_confirmed,false);assert.equal(state.saveCalls,1);
};

test("exact local PCB save records source hashes and keeps disk/reopen verification separate",async()=>{
  const {api,state}=fixture(),result=await run(api);
  assert.equal(result.ok,true);assert.equal(result.status,"pcb_save_returned_true");
  assert.equal(state.saveCalls,1);assert.equal(state.sourceCalls,2);
  assert.equal(result.native_save_returned,true);assert.equal(result.retry_allowed,false);
  assert.equal(result.source_check.exact_raw_match,true);
  assert.equal(result.source_check.before.raw_sha256,hash(state.source));
  assert.equal(result.source_check.before.record_body_sha256,
    hash(state.source.slice(state.source.indexOf("\n"))));
  assert.equal(result.source_check.stable_head_match,true);
  assert.equal(result.source_check.record_body_match,true);
  assert.deepEqual(result.source_check.allowed_volatile_dochead_fields,["client","updateTime","version"]);
  assert.equal(result.source_check.masked_raw_head_match,true);
  assert.equal(result.source_check.dochead_volatile_only_changes,false);
  assert.equal(result.raw_source_unchanged,true);
  assert.equal(result.dochead_volatile_only_changes,false);
  assert.equal(result.source_check.source_text_returned,false);
  assert.equal(result.source_unchanged,true);assert.equal(result.geometry_mutation_requested,false);
  assert.equal(result.persistence.pcb_save_chain_confirmed,true);
  assert.equal(result.persistence.disk_persistence_confirmed,false);
  assert.equal(result.persistence.independent_reopen_required,true);
  assert.equal(result.persistence.schematic_source_barrier.status,"not_requested");
});

for(const mode of ["missing_project","invalid_pcb","different_document","extra_argument"])
  test(`invalid save target arguments reject before dispatch: ${mode}`,async()=>{
    const {api,state}=fixture(),options={...args};
    if(mode==="missing_project")delete options.expected_project_uuid;
    if(mode==="invalid_pcb")options.pcb_uuid="not-an-exact-identity";
    if(mode==="different_document")options.expected_document_uuid=ID.schematic;
    if(mode==="extra_argument")options.allow_unknown=true;
    expectNoDispatch(await run(api,options),state,"rejected");
  });

for(const [key,value] of [["isClient",false],["isJLCEDAProEdition",false],["isOnlineMode",true],
  ["isOnlineMode",undefined],["isHalfOfflineMode",false],["isOfflineMode",true],["isOfflineMode",undefined]])
  test(`nonlocal or ambiguous environment rejects before dispatch: ${key}=${value}`,async()=>{
    const {api,state}=fixture();api.sys_Environment[key]=()=>value;
    expectNoDispatch(await run(api),state,"rejected");
  });

test("fully offline client is accepted when half-offline is explicitly false",async()=>{
  const {api,state}=fixture();api.sys_Environment.isHalfOfflineMode=()=>false;
  api.sys_Environment.isOfflineMode=()=>true;
  assert.equal((await run(api)).ok,true);assert.equal(state.saveCalls,1);
});

for(const capability of ["save","source","crypto"])
  test(`missing capability rejects without saving: ${capability}`,async()=>{
    const {api,state}=fixture();
    if(capability==="save")delete api.pcb_Document.save;
    if(capability==="source")delete api.sys_FileManager.getDocumentSource;
    expectNoDispatch(await run(api,args,capability==="crypto"?{}:{crypto:webcrypto}),state,"unsupported");
  });

for(const [key,value] of [["project",ID.schematic],["focus",ID.schematic],["parent",ID.schematic],
  ["documentType",2],["schematic",null]])
  test(`target identity refusal occurs before saving: ${key}`,async()=>{
    const {api,state}=fixture();state[key]=value;
    const result=await run(api);expectNoDispatch(result,state,"target_mismatch");
  });

test("ambiguous Board ownership refuses before saving",async()=>{
  const {api,state}=fixture(),read=api.dmt_Board.getAllBoardsInfo;
  api.dmt_Board.getAllBoardsInfo=async()=>[...(await read()),...(await read())];
  expectNoDispatch(await run(api),state,"target_mismatch");
});

for(const value of [undefined,"",'{}',documentSource({uuid:ID.schematic})])
  test(`unusable source refuses before save (${typeof value}, ${value?.length??0} chars)`,async()=>{
    const {api,state}=fixture();state.source=value;
    expectNoDispatch(await run(api),state,"unavailable");
  });

for(const returned of [false,undefined,null,1,"true",{}])
  test(`non-true save return remains unknown with no replay: ${typeof returned}`,async()=>{
    const {api,state}=fixture();api.pcb_Document.save=async()=>{state.saveCalls++;return returned;};
    const result=await run(api);expectUnknown(result,state);
    assert.equal(result.failure_status,"save_not_confirmed");
    assert.equal(result.native_save_returned,returned===false?false:null);
  });

test("throw after save dispatch reports unknown and never attempts a second save",async()=>{
  const {api,state}=fixture();api.pcb_Document.save=async()=>{state.saveCalls++;throw new Error("synthetic failure");};
  expectUnknown(await run(api),state);
});

for(const [key,value] of [["project",ID.schematic],["focus",ID.schematic],["parent",ID.schematic],
  ["documentType",2],["boardName","Different Board"],["schematic",ID.project]])
  test(`identity drift after save is unknown: ${key}`,async()=>{
    const {api,state}=fixture();api.pcb_Document.save=async()=>{state.saveCalls++;state[key]=value;return true;};
    expectUnknown(await run(api),state);
  });

for(const change of ["geometry","nonvolatile_head"])
  test(`source difference is retained and fails closed after save: ${change}`,async()=>{
    const {api,state}=fixture();api.pcb_Document.save=async()=>{
      state.saveCalls++;
      state.source=change==="geometry"?documentSource({},{type:"COMPONENT",id:"component-1",x:20}):
        documentSource({ruleRevision:2});
      return true;
    };
    const result=await run(api);expectUnknown(result,state);
    assert.equal(result.failure_status,"source_changed");
    assert.equal(result.source_check.exact_raw_match,false);
    assert.equal(result.source_check.stable_head_match,change!=="nonvolatile_head");
    assert.equal(result.source_check.record_body_match,change!=="geometry");
    assert.notEqual(result.source_check.before.raw_sha256,result.source_check.after.raw_sha256);
  });

for(const head of [{client:"changed"},{updateTime:2},{version:"new-test"},
  {client:23,updateTime:10,version:"new-test"}])
  test(`only scalar DOCHEAD value changes may pass: ${Object.keys(head).join(",")}`,async()=>{
    const {api,state}=fixture();api.pcb_Document.save=async()=>{
      state.saveCalls++;state.source=documentSource(head);return true;
    };
    const result=await run(api);
    assert.equal(result.ok,true);assert.equal(state.saveCalls,1);
    assert.equal(result.dochead_volatile_only_changes,true);
    assert.equal(result.raw_source_unchanged,false);assert.equal(result.source_unchanged,true);
    assert.equal(result.source_check.stable_head_match,true);
    assert.equal(result.source_check.masked_raw_head_match,true);
    assert.equal(result.source_check.record_body_match,true);
    assert.deepEqual(result.source_check.changed_volatile_dochead_fields,Object.keys(head));
  });

test("normalization keeps nested nonvolatile header values and escaped strings intact",async()=>{
  const {api,state}=fixture(),extra={nested:[{label:'escaped " quote, } bracket and \\ slash'}]};
  state.source=documentSource({extra});
  api.pcb_Document.save=async()=>{state.saveCalls++;state.source=documentSource({extra,updateTime:2});return true;};
  const result=await run(api);
  assert.equal(result.ok,true);assert.equal(result.dochead_volatile_only_changes,true);
  assert.equal(result.source_check.masked_raw_head_match,true);
});

test("a nested design value cannot change under the DOCHEAD allowance",async()=>{
  const {api,state}=fixture();state.source=documentSource({rule:{clearance:8}});
  api.pcb_Document.save=async()=>{
    state.saveCalls++;state.source=documentSource({rule:{clearance:4},updateTime:2});return true;
  };
  const result=await run(api);expectUnknown(result,state);
  assert.equal(result.source_check.stable_head_match,false);
  assert.equal(result.source_check.masked_raw_head_match,false);
});

for(const change of ["body_whitespace","record_order","head_whitespace","shell_value","head_key_order",
  "duplicate_field","complex_volatile_value","added_field","removed_field","equal_volatile_value_encoding"])
  test(`DOCHEAD allowance cannot hide other source differences: ${change}`,async()=>{
    const {api,state}=fixture();
    if(change==="record_order")state.source+='{"type":"RULE","id":"rule-1","clearance":8}|\n';
    api.pcb_Document.save=async()=>{
      state.saveCalls++;
      const original=state.source;
      state.source=documentSource({updateTime:2});
      if(change==="body_whitespace")state.source=state.source.replace('"x":10','"x": 10');
      if(change==="record_order"){
        const records=original.split("\n");
        state.source=state.source.split("\n")[0]+"\n"+records[2]+"\n"+records[1]+"\n";
      }
      if(change==="head_whitespace")state.source=state.source.replace('"uuid":','"uuid": ');
      if(change==="shell_value")state.source=state.source.replace('"ticket":1','"ticket":2');
      if(change==="head_key_order")state.source=state.source.replace(
        '"client":"synthetic","updateTime":2','"updateTime":2,"client":"synthetic"');
      if(change==="duplicate_field")state.source=state.source.replace('"updateTime":2','"updateTime":1,"updateTime":2');
      if(change==="complex_volatile_value")state.source=documentSource({updateTime:{nested:"value"}});
      if(change==="added_field")state.source=documentSource({updateTime:2,newRule:"value"});
      if(change==="removed_field")state.source=state.source.replace(',"client":"synthetic"',"");
      if(change==="equal_volatile_value_encoding")state.source=original.replace('"updateTime":1','"updateTime":1.0');
      return true;
    };
    const result=await run(api);expectUnknown(result,state);
    assert.notEqual(result.source_check?.dochead_volatile_only_changes,true);
  });

test("local environment drift after a true save cannot pass",async()=>{
  const {api,state}=fixture();api.pcb_Document.save=async()=>{
    state.saveCalls++;api.sys_Environment.isOnlineMode=()=>true;return true;
  };
  const result=await run(api);expectUnknown(result,state);assert.equal(result.failure_status,"mode_changed");
});

test("mode drift during preflight refuses before dispatch",async()=>{
  const {api,state}=fixture(),read=api.dmt_Board.getAllBoardsInfo;
  let calls=0;
  api.dmt_Board.getAllBoardsInfo=async()=>{
    calls++;if(calls===2)api.sys_Environment.isOnlineMode=()=>true;
    return read();
  };
  expectNoDispatch(await run(api),state,"rejected");
});

test("source read failure after confirmed save remains unknown",async()=>{
  const {api,state}=fixture();api.pcb_Document.save=async()=>{
    state.saveCalls++;api.sys_FileManager.getDocumentSource=async()=>{throw new Error("synthetic source failure");};
    return true;
  };
  expectUnknown(await run(api),state);
});
