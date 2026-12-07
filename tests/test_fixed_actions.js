// Fixed action contract regressions with synthetic API objects; never calls EDA.
const assert = require("node:assert/strict");
const {createHash, webcrypto} = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ACTIONS = path.resolve(__dirname, "../src/pcb_agent/adapters/lceda/actions");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const ID = Object.freeze({project:"a".repeat(32),pcb:"b".repeat(16),schematic:"c".repeat(16),
  copiedSchematic:"d".repeat(16),copiedPcb:"e".repeat(16),page:"f".repeat(16)});
const target = {expected_project_uuid:ID.project,expected_document_uuid:ID.pcb,pcb_uuid:ID.pcb};
const globals = {crypto:webcrypto};
const source = name => fs.readFileSync(path.join(ACTIONS, name + ".js"), "utf8");
const hash = value => createHash("sha256").update(value).digest("hex");
const file = bytes => ({size:bytes.byteLength,arrayBuffer:async()=>
  bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)});
const nativeSource = uuid => JSON.stringify({type:"DOCHEAD",ticket:1,id:"header"}) + "||" +
  JSON.stringify({uuid,client:"synthetic",version:"test",updateTime:1}) + "|\n";

async function run(name, api, args={}, validation) {
  if(name==="verify_imported_board")validation={...await validationHelper(),...validation};
  return new AsyncFunction("eda", "__CLI__", "globalThis", "setTimeout", "__SCHEMATIC_IMPORT_VALIDATION__",
    source(name))(api, {args}, globals, callback=>{callback();return 1;}, validation);
}

function pad(id, parent="component-1", number="1") {
  return {
    getState_PrimitiveId:()=>id,getState_ParentComponentPrimitiveId:()=>parent,
    getState_PadNumber:()=>number,getState_Net:()=>"GND",getState_PadType:()=>0,
    getState_Pad:()=>["RECT",20,20],getState_Hole:()=>null,
    getState_Metallization:()=>false,getState_SpecialPad:()=>null,
  };
}

function component(pads) {
  return {
    getState_PrimitiveId:()=>"component-1",getState_Designator:()=>"U1",getState_UniqueId:()=>"instance-1",
    getState_Component:()=>({uuid:{uuid:"device-1"}}),getState_Footprint:()=>({uuid:"footprint-1"}),
    getAllPins:async()=>pads,
  };
}

function captureApi(componentPads, globalPads) {
  return {
    dmt_Project:{getCurrentProjectInfo:async()=>({uuid:ID.project})},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:ID.pcb,parentProjectUuid:ID.project,documentType:3})},
    dmt_Board:{getAllBoardsInfo:async()=>[{name:"Synthetic Board",parentProjectUuid:ID.project,
      pcb:{uuid:ID.pcb},schematic:{uuid:ID.schematic}}]},
    sys_FileManager:{getDocumentSource:async()=>nativeSource(ID.pcb)},
    pcb_PrimitiveComponent:{getAll:async()=>[component(componentPads)]},
    pcb_PrimitivePad:{getAll:async()=>globalPads},
  };
}

async function validationHelper() {
  return new AsyncFunction(source("schematic_import_validation") + "\nreturn __SCHEMATIC_IMPORT_VALIDATION__;")();
}

test("PCB capture fails closed when global inventory reveals a component pad omitted by its getter", async()=>{
  const first=pad("pad-1"), missing=pad("pad-2");
  const result=await run("capture_pcb_live_model",captureApi([first],[first,missing]),target);
  assert.equal(result.ok,false);
  assert.equal(result.status,"incomplete");
  assert.equal(result.primitive_id,"pad-2");
  assert.equal(result.parent_component_id,"component-1");
  assert.equal(result.snapshot,undefined);
});

test("reopen validation physical reader also refuses a component getter omission", async()=>{
  const first=pad("pad-1"), missing=pad("pad-2");
  const helper=await validationHelper();
  const result=await helper.readPhysicalComponents(captureApi([first],[first,missing]));
  assert.equal(result.ok,false);
  assert.equal(result.status,"incomplete");
  assert.equal(result.primitive_id,"pad-2");
});

test("matching global pad identities deduplicate while repeated pad numbers retain every instance", async()=>{
  const first=pad("pad-1"), second=pad("pad-2");
  const result=await run("capture_pcb_live_model",captureApi([first,second],[first,second]),target);
  assert.equal(result.ok,true);
  assert.equal(result.physical_pad_count,2);
  assert.deepEqual(result.snapshot.pads.map(row=>row.primitive_id),["pad-1","pad-2"]);
  assert.deepEqual(result.snapshot.pads.map(row=>row.pad_number),["1","1"]);
  const helper=await validationHelper();
  const read=await helper.readPhysicalComponents(captureApi([first,second],[first,second]));
  assert.equal(read.ok,true);
  assert.equal(read.pads.length,2);
});

test("unbound global pads remain represented separately from component pads", async()=>{
  const first=pad("pad-1"), standalone=pad("standalone",null,"M1");
  const result=await run("capture_pcb_live_model",captureApi([first],[first,standalone]),target);
  assert.equal(result.ok,true);
  assert.equal(result.physical_pad_count,2);
  assert.equal(result.standalone_pad_count,1);
  assert.equal(result.snapshot.pads.find(row=>row.primitive_id==="standalone").component_id,null);
});

for(const [field,getter,value] of [["parent_component_id","getState_ParentComponentPrimitiveId","foreign-component"],
  ["pad_number","getState_PadNumber","2"],["net","getState_Net","VCC"],
  ["pad_type","getState_PadType",1],["pad_shape","getState_Pad",["RECT",30,20]],
  ["hole","getState_Hole",["ROUND",10]],["metallization","getState_Metallization",true],
  ["special_pad","getState_SpecialPad",{special:true}]])
  test("shared Pad ID cannot hide contradictory " + field + " observations",async()=>{
    const first=pad("pad-1"),global=pad("pad-1");global[getter]=()=>value;
    const api=captureApi([first],[global]);
    const captured=await run("capture_pcb_live_model",api,target);
    assert.equal(captured.ok,false);assert.equal(captured.status,"incomplete");
    assert.ok(captured.differing_fields.includes(field));assert.equal(captured.snapshot,undefined);
    const helper=await validationHelper(),actual=await helper.readPhysicalComponents(api);
    assert.equal(actual.ok,false);assert.equal(actual.status,"incomplete");
    assert.ok(actual.differing_fields.includes(field));
  });

for(const standalone of [false,true])test("global Pad inventory rejects repeated primitive ID (standalone=" + standalone + ")",async()=>{
  const first=pad("pad-1",standalone?null:"component-1");
  const api=captureApi(standalone?[]:[first],[first,first]);
  const captured=await run("capture_pcb_live_model",api,target);
  assert.equal(captured.ok,false);assert.equal(captured.status,"comparison_failed");
  const helper=await validationHelper(),actual=await helper.readPhysicalComponents(api);
  assert.equal(actual.ok,false);assert.equal(actual.status,"comparison_failed");
});

test("separate Pad wrappers with equal structured values and different object-key order agree",async()=>{
  const first=pad("pad-1"),global=pad("pad-1");
  first.getState_Pad=()=>["POLYGON",{x:10,y:20,nested:{a:1,b:2}}];
  global.getState_Pad=()=>["POLYGON",{nested:{b:2,a:1},y:20,x:10}];
  first.getState_Net=()=>"";global.getState_Net=()=>null;
  const api=captureApi([first],[global]);
  assert.equal((await run("capture_pcb_live_model",api,target)).ok,true);
  const helper=await validationHelper();assert.equal((await helper.readPhysicalComponents(api)).ok,true);
});

function importFixture(importer) {
  const bytes=Buffer.from("synthetic isolated archive bytes");
  const calls={import:0};
  const api={
    sys_Environment:{isClient:()=>true,isJLCEDAProEdition:()=>true,isOnlineMode:()=>false,
      isHalfOfflineMode:()=>true,isOfflineMode:()=>false,getEditorCurrentVersion:()=>"synthetic"},
    dmt_Project:{getCurrentProjectInfo:async()=>null,openProject:async()=>true,waitForReady:async()=>true},
    dmt_Board:{getAllBoardsInfo:async()=>[]},
    sys_FileSystem:{readFileFromFileSystem:async()=>file(bytes)},
    sys_FileManager:{importProjectByProjectFile:async()=>{calls.import++;return importer();}},
  };
  return {api,calls,args:{source_path:"D:/Synthetic/local/g0/source-project.epro2",
    project_directory:"D:/Synthetic/local/g0/native-project",expected_source_sha256:hash(bytes)}};
}

for(const failure of ["undefined","throw"])test("local import treats " + failure + " after dispatch as unknown with no replay",async()=>{
  const fixture=importFixture(()=>{if(failure==="throw")throw new Error("synthetic import exception");});
  const result=await run("import_local_epro2",fixture.api,fixture.args);
  assert.equal(fixture.calls.import,1);
  assert.equal(result.ok,false);
  assert.equal(result.status,"outcome_unknown");
  assert.equal(result.stage,"import_project");
  assert.equal(result.import_dispatched,true);
  assert.equal(result.project_may_exist,true);
  assert.equal(result.retry_allowed,false);
  assert.notEqual(result.project_created,false);
});

test("online mode refuses local import before any importer call",async()=>{
  const fixture=importFixture(()=>undefined);
  fixture.api.sys_Environment.isOnlineMode=()=>true;
  const result=await run("import_local_epro2",fixture.api,fixture.args);
  assert.equal(fixture.calls.import,0);
  assert.equal(result.import_dispatched,false);
  assert.equal(result.project_may_exist,false);
});

function createFixture(failureAt) {
  const state={copied:false,board:false,pcb:false,imported:false,focus:ID.pcb,copyCalls:0,saveCalls:0};
  const sourceBoard={name:"Source",parentProjectUuid:ID.project,pcb:{uuid:ID.pcb},schematic:{uuid:ID.schematic}};
  const layoutBoard=()=>({name:"Layout",parentProjectUuid:ID.project,
    pcb:state.pcb?{uuid:ID.copiedPcb}:undefined,
    schematic:{uuid:ID.copiedSchematic,page:[{uuid:ID.page}]}});
  const native={projectId:ID.project,components:{U1:{props:{Designator:"U1","Unique ID":"instance-1",
    Device:"device-1",Footprint:"footprint-1","Convert to PCB":"yes"},pinInfoMap:{"1":{number:"1",name:"P1",net:"GND"}}}}};
  const signaturePins=[["1","P1","GND",null,null]];
  const signature={project_uuid:ID.project,components:[
    ["U1","U1","instance-1","device-1","footprint-1","yes",signaturePins],
  ]};
  const failAt=stage=>{if(failureAt===stage)throw new Error("synthetic " + stage + " failure");};
  const api={
    dmt_Project:{getCurrentProjectInfo:async()=>({uuid:ID.project}),waitForReady:async()=>true},
    dmt_Board:{getAllBoardsInfo:async()=>state.board?[sourceBoard,layoutBoard()]:[sourceBoard],
      createBoard:async()=>{failAt("create_board");state.board=true;return "Layout";}},
    dmt_Pcb:{getAllPcbsInfo:async()=>[{uuid:ID.pcb,parentProjectUuid:ID.project},
      ...(state.pcb?[{uuid:ID.copiedPcb,parentProjectUuid:ID.project}]:[])],
      createPcb:async()=>{failAt("create_pcb");state.pcb=true;return ID.copiedPcb;}},
    dmt_Schematic:{getAllSchematicsInfo:async()=>[{uuid:ID.schematic,parentProjectUuid:ID.project}],
      copySchematic:async()=>{state.copyCalls++;failAt("copy_schematic");state.copied=true;return ID.copiedSchematic;}},
    dmt_EditorControl:{openDocument:async uuid=>{state.focus=uuid;return "tab";},
      activateDocument:async()=>true,waitForDocumentReady:async()=>true},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:state.focus,parentProjectUuid:ID.project,
      documentType:state.focus===ID.page?1:3})},
    pcb_Document:{importChanges:async()=>{failAt("import_schematic");state.imported=true;return true;},
      save:async()=>{state.saveCalls++;failAt("save_imported_pcb");return true;}},
    pcb_PrimitiveComponent:{getAll:async()=>state.imported?[{}]:[]},
    pcb_PrimitiveLine:{getAll:async()=>[]},pcb_PrimitiveVia:{getAll:async()=>[]},
    pcb_PrimitivePolyline:{getAll:async()=>[]},
    sch_ManufactureData:{getNetlistFile:async()=>file(Buffer.from(JSON.stringify(native)))},
    sys_FileManager:{getDocumentSource:async()=>nativeSource(state.focus)},
  };
  const args={expected_project_uuid:ID.project,source_board_name:"Source",source_pcb_uuid:ID.pcb,
    schematic_uuid:ID.schematic,expected_component_count:1,expected_schematic_component_count:1,expected_pin_count:1,
    expected_connectivity_signature_sha256:hash(JSON.stringify(signature))};
  return {api,args,state};
}

for(const stage of ["copy_schematic","create_board","create_pcb","import_schematic","save_imported_pcb"])
  test("creation exception at " + stage + " retains stage and confirmed identities without claiming rejection",async()=>{
    const fixture=createFixture(stage);
    const result=await run("create_board_from_schematic",fixture.api,fixture.args);
    assert.equal(result.ok,false);
    assert.equal(result.status,"outcome_unknown");
    assert.equal(result.stage,stage);
    assert.equal(result.design_write_dispatched,true);
    assert.equal(result.created_documents_may_exist,true);
    assert.equal(result.retry_allowed,false);
    assert.equal(result.project_uuid,ID.project);
    if(stage!=="copy_schematic")assert.equal(result.layout_schematic_uuid,ID.copiedSchematic);
    if(["create_pcb","import_schematic","save_imported_pcb"].includes(stage))assert.equal(result.layout_board_name,"Layout");
    if(["import_schematic","save_imported_pcb"].includes(stage))assert.equal(result.layout_pcb_uuid,ID.copiedPcb);
    if(stage==="save_imported_pcb"){
      assert.equal(result.import_returned,true);
      assert.equal(result.native_save_dispatched,true);
    }
  });

test("invalid creation inputs reject before marking or dispatching native writes",async()=>{
  const fixture=createFixture();
  const result=await run("create_board_from_schematic",fixture.api,{...fixture.args,expected_component_count:0});
  assert.equal(result.status,"rejected");
  assert.equal(result.design_write_dispatched,false);
  assert.equal(result.created_documents_may_exist,false);
  assert.equal(fixture.state.copyCalls,0);
});

test("empty copy result cannot certify that the native copy operation had no side effects",async()=>{
  const fixture=createFixture();
  fixture.api.dmt_Schematic.copySchematic=async()=>undefined;
  const result=await run("create_board_from_schematic",fixture.api,fixture.args);
  assert.equal(result.status,"outcome_unknown");
  assert.equal(result.stage,"copy_schematic");
  assert.equal(result.created_documents_may_exist,true);
  assert.equal(result.retry_allowed,false);
  assert.equal(result.layout_schematic_uuid,undefined);
});

test("creation exception before a native writer is a rejection with no copied identities",async()=>{
  const fixture=createFixture();
  fixture.api.dmt_Project.getCurrentProjectInfo=async()=>{throw new Error("synthetic precondition read failure");};
  const result=await run("create_board_from_schematic",fixture.api,fixture.args);
  assert.equal(result.status,"rejected");
  assert.equal(result.stage,"verify_source_identity");
  assert.equal(result.design_write_dispatched,false);
  assert.equal(result.created_documents_may_exist,false);
  assert.equal(fixture.state.copyCalls,0);
});

function verifyFixture(saveThrows=false) {
  const fixture=createFixture();
  const args={expected_project_uuid:ID.project,expected_document_uuid:ID.copiedPcb,pcb_uuid:ID.copiedPcb,
    source_board_name:"Source",source_pcb_uuid:ID.pcb,source_schematic_uuid:ID.schematic,
    layout_board_name:"Layout",layout_schematic_uuid:ID.copiedSchematic};
  fixture.state.board=true;fixture.state.pcb=true;
  Object.assign(fixture.state,{project:ID.project,parent:ID.project,documentType:3,online:false,halfOffline:true,offline:false});
  fixture.api.dmt_Project.getCurrentProjectInfo=async()=>({uuid:fixture.state.project});
  fixture.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:fixture.state.focus,
    parentProjectUuid:fixture.state.parent,documentType:fixture.state.documentType});
  fixture.api.sys_Environment={isClient:()=>true,isJLCEDAProEdition:()=>true,
    isOnlineMode:()=>fixture.state.online,isHalfOfflineMode:()=>fixture.state.halfOffline,
    isOfflineMode:()=>fixture.state.offline,getEditorCurrentVersion:()=>"synthetic"};
  fixture.api.sys_FileManager.getDocumentSource=async()=>fixture.state.sourceText??nativeSource(fixture.state.focus);
  fixture.api.pcb_Layer={getAllLayers:async()=>[{type:"SIGNAL",id:1,layerStatus:1},{type:"SIGNAL",id:2,layerStatus:1}]};
  fixture.api.pcb_PrimitiveComponent.modify=async()=>true;
  fixture.api.pcb_Document.save=async()=>{fixture.state.saveCalls++;if(saveThrows)throw new Error("synthetic save failure");return true;};
  return {...fixture,args,validation:{validateImportedBoard:async()=>({ok:true,comparison_status:"pass",counts:{}})}};
}

test("successful reopen reports native save explicitly and never labels it read-only",async()=>{
  const fixture=verifyFixture();
  const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
  assert.equal(result.ok,true);
  assert.equal(fixture.state.saveCalls,1);
  assert.equal(result.read_only_design,false);
  assert.equal(result.design_geometry_mutated,false);
  assert.equal(result.native_save_after_readback,true);
});

test("reopen save exception remains unknown with no replay permission",async()=>{
  const fixture=verifyFixture(true);
  const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
  assert.equal(result.status,"outcome_unknown");
  assert.equal(result.native_save_dispatched,true);
  assert.equal(result.retry_allowed,false);
  assert.equal(fixture.state.saveCalls,1);
});

for(const [field,value] of [["project","9".repeat(32)],["focus",ID.pcb],["parent","9".repeat(32)],
  ["documentType",1],["online",true],["halfOffline",false]])
  test("reopen save fails unknown after " + field + " drift",async()=>{
    const fixture=verifyFixture();fixture.api.pcb_Document.save=async()=>{
      fixture.state.saveCalls++;fixture.state[field]=value;return true;
    };
    const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
    assert.equal(result.ok,false);assert.equal(result.status,"outcome_unknown");
    assert.equal(result.native_save_dispatched,true);assert.equal(result.retry_allowed,false);
    assert.equal(fixture.state.saveCalls,1);
  });

for(const boardName of ["Source","Layout"])test("reopen save rejects changed " + boardName + " Board association",async()=>{
  const fixture=verifyFixture(),read=fixture.api.dmt_Board.getAllBoardsInfo;
  fixture.api.pcb_Document.save=async()=>{
    fixture.state.saveCalls++;
    fixture.api.dmt_Board.getAllBoardsInfo=async()=>(await read()).map(board=>board.name===boardName?
      {...board,schematic:{uuid:"9".repeat(16)}}:board);
    return true;
  };
  const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
  assert.equal(result.ok,false);assert.equal(result.status,"outcome_unknown");assert.equal(result.retry_allowed,false);
});

for(const returned of [false,undefined,null,1,"true",{}])test("reopen non-true save result is unknown: " + typeof returned,async()=>{
  const fixture=verifyFixture();fixture.api.pcb_Document.save=async()=>{fixture.state.saveCalls++;return returned;};
  const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
  assert.equal(result.ok,false);assert.equal(result.status,"outcome_unknown");assert.equal(result.failure_status,"save_failed");
  assert.equal(result.native_save_dispatched,true);assert.equal(result.retry_allowed,false);assert.equal(fixture.state.saveCalls,1);
});

for(const change of ["record","nonvolatile_head","head_whitespace","duplicate_field","complex_volatile_value"])
  test("reopen source comparison refuses " + change + " changes after save",async()=>{
    const fixture=verifyFixture();fixture.api.pcb_Document.save=async()=>{
      fixture.state.saveCalls++;const original=nativeSource(ID.copiedPcb);
      if(change==="record")fixture.state.sourceText=original+'{"type":"COMPONENT","x":20}|\n';
      if(change==="nonvolatile_head")fixture.state.sourceText=original.replace('"version":"test"','"version":"test","ruleRevision":2');
      if(change==="head_whitespace")fixture.state.sourceText=original.replace('"uuid":','"uuid": ');
      if(change==="duplicate_field")fixture.state.sourceText=original.replace('"updateTime":1','"updateTime":1,"updateTime":2');
      if(change==="complex_volatile_value")fixture.state.sourceText=original.replace('"updateTime":1','"updateTime":{"nested":2}');
      return true;
    };
    const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
    assert.equal(result.ok,false);assert.equal(result.status,"outcome_unknown");assert.equal(result.retry_allowed,false);
  });

test("reopen save permits only scalar volatile DOCHEAD values and records source evidence",async()=>{
  const fixture=verifyFixture();fixture.api.pcb_Document.save=async()=>{
    fixture.state.saveCalls++;
    fixture.state.sourceText=nativeSource(ID.copiedPcb).replace('"updateTime":1','"updateTime":2');return true;
  };
  const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
  assert.equal(result.ok,true);assert.equal(result.source_unchanged,true);assert.equal(result.retry_allowed,false);
  assert.equal(result.source_check.design_source_match,true);
  assert.equal(result.source_check.before_sha256,result.source_check.after_sha256);
});

test("reopen refuses nonlocal session before dispatching save",async()=>{
  const fixture=verifyFixture();fixture.state.online=true;
  const result=await run("verify_imported_board",fixture.api,fixture.args,fixture.validation);
  assert.equal(result.ok,false);assert.equal(result.status,"rejected");assert.equal(result.native_save_dispatched,false);
  assert.equal(fixture.state.saveCalls,0);
});
