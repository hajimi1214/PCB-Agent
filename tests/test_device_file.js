// Synthetic Device-file probe contracts; no EDA client or project is opened.
const assert=require("node:assert/strict");
const {Blob,File}=require("node:buffer");
const {createHash,webcrypto}=require("node:crypto");
const fs=require("node:fs"),path=require("node:path"),test=require("node:test");
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const source=fs.readFileSync(path.resolve(__dirname,
  "../src/pcb_agent/adapters/lceda/actions/inspect_device_file.js"),"utf8");
const project="a".repeat(32),pcb="b".repeat(32),device="c".repeat(32),schematic="d".repeat(32),other="e".repeat(32);
const args={expected_project_uuid:project,expected_document_uuid:pcb,pcb_uuid:pcb,device_uuid:device};
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const globals={Blob,crypto:webcrypto,btoa:value=>Buffer.from(value,"binary").toString("base64")};
const component=(id,uuid)=>({getState_PrimitiveId:()=>id,getState_Component:()=>({uuid:{uuid},libraryUuid:project})});
function fixture(){
  const bytes=Buffer.from([0,1,2,127,128,254,255]);
  const state={project,focus:{uuid:pcb,parentProjectUuid:project,documentType:3},
    boards:[{uuid:"f".repeat(32),name:"Synthetic Board",parentProjectUuid:project,pcb:{uuid:pcb},schematic:{uuid:schematic}}],
    components:[component("component-1",device),component("component-2",device)],library:"project",fileCalls:[],
    file:new File([bytes],"synthetic.elibz2",{type:"application/octet-stream"}),fileHook:null,forbiddenCalls:0};
  const forbidden=()=>{state.forbiddenCalls++;throw new Error("forbidden mutation or library fallback");};
  const api={dmt_Project:{getCurrentProjectInfo:async()=>({uuid:state.project}),openProject:forbidden},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>state.focus},
    dmt_Board:{getAllBoardsInfo:async()=>state.boards},
    pcb_PrimitiveComponent:{getAll:async()=>state.components},
    lib_LibrariesList:{getProjectLibraryUuid:async()=>state.library,getSystemLibraryUuid:forbidden,getPersonalLibraryUuid:forbidden},
    sys_FileManager:{getDeviceFileByDeviceUuid:async(...parameters)=>{
      state.fileCalls.push(parameters);if(state.fileHook)state.fileHook();return state.file;
    },saveFile:forbidden,importProjectByProjectFile:forbidden},
    lib_Device:{get:forbidden,searchByProperties:forbidden},
    pcb_Document:{save:forbidden},dmt_EditorControl:{openDocument:forbidden,closeDocument:forbidden}};
  return {state,api,bytes};
}
const run=(api,parameters=args,environment=globals)=>
  new AsyncFunction("eda","__CLI__","globalThis",source)(api,{args:parameters},environment);
const assertScope=result=>{
  assert.equal(result.read_only,true);assert.equal(result.design_geometry_mutated,false);
  assert.equal(result.device_api_get_not_tested,true);assert.equal(result.device_file_identity_parsed,false);
  assert.equal(result.owner_authenticated,false);
};

test("one exact observed project-library File is byte/hash bound without claiming Device resolution",async()=>{
  const {api,state,bytes}=fixture(),result=await run(api);
  assert.equal(result.ok,true);assert.equal(result.status,"device_file_observed");assert.equal(result.stage,"complete");
  assertScope(result);assert.deepEqual(state.fileCalls,[[device,"project","elibz2"]]);
  assert.equal(result.project_library_uuid,"project");assert.equal(result.project_uuid,project);
  assert.equal(result.pcb_uuid,pcb);assert.equal(result.device_uuid,device);assert.equal(result.matching_component_count,2);
  assert.deepEqual(result.device_file,{name:"synthetic.elibz2",type:"application/octet-stream",file_type:"elibz2",
    bytes:bytes.length,sha256:hash(bytes),bytes_base64:bytes.toString("base64")});
  assert.equal(hash(Buffer.from(result.device_file.bytes_base64,"base64")),result.device_file.sha256);
  assert.equal(result.component_device_bindings_sha256,hash(JSON.stringify([["component-1",device],["component-2",device]])));
  assert.equal(state.forbiddenCalls,0);
});

test("a native Blob without a File name is accepted as unparsed file bytes",async()=>{
  const {api,state,bytes}=fixture();state.file=new Blob([bytes]);
  const result=await run(api);assert.equal(result.ok,true);assert.equal(result.device_file.name,null);
  assert.equal(result.device_file.sha256,hash(bytes));assertScope(result);
});

test("an actual project-library UUID is used verbatim without a default selector",async()=>{
  const {api,state}=fixture();state.library="1".repeat(64);
  const result=await run(api);assert.equal(result.ok,true);assert.deepEqual(state.fileCalls,[[device,state.library,"elibz2"]]);
});

for(const parameters of [undefined,null,[],{}, {...args,device_uuid:"not-a-device"},
  {...args,expected_document_uuid:other},{...args,library_uuid:"system"},{...args,device_uuid:[device]},
  {...args,pcb_uuid:"b".repeat(65)},{...args,device_uuid:device+"\n"}])
  test(`invalid or extra arguments reject before file lookup (${JSON.stringify(parameters)})`,async()=>{
    const {api,state}=fixture(),result=await run(api,parameters===undefined?{}:parameters);
    assert.equal(result.ok,false);assert.equal(result.status,"rejected");assert.equal(result.stage,"arguments");
    assert.equal(state.fileCalls.length,0);assertScope(result);
  });

for(const [group,method] of [["dmt_Project","getCurrentProjectInfo"],["dmt_SelectControl","getCurrentDocumentInfo"],
  ["dmt_Board","getAllBoardsInfo"],["pcb_PrimitiveComponent","getAll"],
  ["lib_LibrariesList","getProjectLibraryUuid"],["sys_FileManager","getDeviceFileByDeviceUuid"]])
  test(`missing ${group}.${method} fails before file lookup`,async()=>{
    const {api,state}=fixture();delete api[group][method];
    const result=await run(api);assert.equal(result.status,"unsupported");assert.equal(result.stage,"capabilities");
    assert.equal(state.fileCalls.length,0);assertScope(result);
  });

for(const key of ["Blob","btoa","crypto"])
  test(`missing ${key} cannot emit unverifiable bytes`,async()=>{
    const {api,state}=fixture(),environment={...globals};delete environment[key];
    const result=await run(api,args,environment);assert.equal(result.status,"unsupported");assert.equal(state.fileCalls.length,0);
  });

for(const mode of ["project","focus","parent","type","duplicate_board","no_board","no_schematic",
  "device_absent","missing_getter","duplicate_component","oversized_components"])
  test(`unconfirmed focused target blocks lookup (${mode})`,async()=>{
    const {api,state}=fixture();
    if(mode==="project")state.project=other;
    if(mode==="focus")state.focus.uuid=other;
    if(mode==="parent")state.focus.parentProjectUuid=other;
    if(mode==="type")state.focus.documentType=2;
    if(mode==="duplicate_board")state.boards.push(state.boards[0]);
    if(mode==="no_board")state.boards=[];
    if(mode==="no_schematic")delete state.boards[0].schematic;
    if(mode==="device_absent")state.components=[component("component-1",other)];
    if(mode==="missing_getter")delete state.components[0].getState_Component;
    if(mode==="duplicate_component")state.components.push(state.components[0]);
    if(mode==="oversized_components")state.components=Array.from({length:1001},(_,i)=>component("component-"+i,device));
    const result=await run(api);assert.equal(result.ok,false);assert.equal(state.fileCalls.length,0);assertScope(result);
  });

for(const library of [undefined,null,"","system library",{},[project]])
  test(`absent or invalid actual project-library entry cannot fall back (${JSON.stringify(library)})`,async()=>{
    const {api,state}=fixture();state.library=library;
    const result=await run(api);assert.equal(result.status,"unavailable");assert.equal(result.stage,"project_library_before");
    assert.equal(state.fileCalls.length,0);assert.equal(state.forbiddenCalls,0);
  });

for(const mode of ["project","focus","parent","type","board","duplicate_board","components","library"])
  test(`target drift during File retrieval discards the returned bytes (${mode})`,async()=>{
    const {api,state}=fixture();state.fileHook=()=>{
      if(mode==="project")state.project=other;
      if(mode==="focus")state.focus.uuid=other;
      if(mode==="parent")state.focus.parentProjectUuid=other;
      if(mode==="type")state.focus.documentType=2;
      if(mode==="board")state.boards[0].name="Changed Board";
      if(mode==="duplicate_board")state.boards.push(state.boards[0]);
      if(mode==="components")state.components.push(component("component-3",other));
      if(mode==="library")state.library=other;
    };
    const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"target_mismatch");
    assert.equal(result.device_file,undefined);assert.equal(state.fileCalls.length,1);assertScope(result);
  });

for(const file of [undefined,null,{},new Blob([])])
  test(`missing, non-Blob or empty files are explicit failures (${file===null?"null":typeof file})`,async()=>{
    const {api,state}=fixture();state.file=file;
    const result=await run(api);assert.equal(result.ok,false);assert.equal(result.stage,"device_file_validate");
    assert.equal(result.device_file,undefined);assert.equal(state.fileCalls.length,1);assertScope(result);
  });

test("512 KiB is accepted with its complete binary hash and base64",async()=>{
  const {api,state}=fixture(),bytes=Buffer.alloc(512*1024,0xa5);state.file=new Blob([bytes]);
  const result=await run(api);assert.equal(result.ok,true);assert.equal(result.device_file.bytes,bytes.length);
  assert.equal(result.device_file.sha256,hash(bytes));assert.deepEqual(Buffer.from(result.device_file.bytes_base64,"base64"),bytes);
});

test("a File over 512 KiB is refused before arrayBuffer allocation",async()=>{
  const {api,state}=fixture();state.file=new Blob([Buffer.alloc(512*1024+1)]);
  state.file.arrayBuffer=()=>{throw new Error("must not allocate over-limit bytes");};
  const result=await run(api);assert.equal(result.ok,false);assert.equal(result.status,"rejected");
  assert.equal(result.reason,"device_file_empty_or_over_512_kib");assert.equal(result.stage,"device_file_validate");
});

for(const returned of [new ArrayBuffer(0),new ArrayBuffer(1),new Uint8Array(7)])
  test(`actual bytes must match the Blob size (${returned.constructor.name}/${returned.byteLength})`,async()=>{
    const {api,state}=fixture();state.file.arrayBuffer=async()=>returned;
    const result=await run(api);assert.equal(result.status,"incomplete");assert.equal(result.stage,"device_file_bytes");
    assert.equal(result.device_file,undefined);
  });

for(const where of ["file","project_library","component"])
  test(`API errors expose only stage/name/code, never the raw message (${where})`,async()=>{
    const {api}=fixture(),failure=Object.assign(new Error("synthetic sensitive message must stay private"),
      {name:"PermissionError",code:"DOWNLOAD_DENIED"});
    const reject=()=>{throw failure;};
    if(where==="file")api.sys_FileManager.getDeviceFileByDeviceUuid=reject;
    if(where==="project_library")api.lib_LibrariesList.getProjectLibraryUuid=reject;
    if(where==="component")api.pcb_PrimitiveComponent.getAll=reject;
    const result=await run(api);assert.equal(result.status,"unavailable");assert.deepEqual(result.error,{name:"PermissionError",code:"DOWNLOAD_DENIED"});
    assert.equal(result.stage,where==="file"?"device_file_read":where==="project_library"?"project_library_before":"components_before");
    assert.equal(JSON.stringify(result).includes("sensitive message"),false);assertScope(result);
  });

test("malformed error labels cannot become raw diagnostic text",async()=>{
  const {api}=fixture();api.sys_FileManager.getDeviceFileByDeviceUuid=()=>{
    throw {name:"sensitive multiline\nvalue",code:{secret:"unpublishable"},message:"unpublishable"};
  };
  const result=await run(api);assert.deepEqual(result.error,{name:null,code:null});
  assert.equal(JSON.stringify(result).includes("unpublishable"),false);
});

test("hashing failure cannot emit an apparently verified Device file",async()=>{
  const {api}=fixture(),environment={...globals,crypto:{subtle:{digest:async()=>new ArrayBuffer(0)}}};
  const result=await run(api,args,environment);assert.equal(result.ok,false);assert.equal(result.stage,"device_file_hash");
  assert.equal(result.device_file,undefined);assertScope(result);
});
