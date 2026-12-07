// Synthetic byte/identity contract tests; no EDA process or design is used.
const assert=require("node:assert/strict");
const {createHash,webcrypto}=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");
const test=require("node:test");
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const action=fs.readFileSync(path.resolve(__dirname,
  "../src/pcb_agent/adapters/lceda/actions/capture_document_source_bytes.js"),"utf8");
const ids={project:"a".repeat(32),pcb:"b".repeat(32),schematic:"c".repeat(32),page:"d".repeat(32)};
const args={expected_project_uuid:ids.project,expected_document_uuid:ids.pcb,
  pcb_uuid:ids.pcb,schematic_uuid:ids.schematic,page_uuid:ids.page};
const hash=value=>createHash("sha256").update(value).digest("hex");
const source=(uuid=ids.pcb,extra={},suffix="\n{\"type\":\"META\"}||{\"text\":\"微控制器\"}|\n")=>
  JSON.stringify({type:"DOCHEAD",ticket:1,id:"head"})+"||"+
  JSON.stringify({uuid,client:"synthetic",version:1,updateTime:1,...extra})+"|"+suffix;
function fixture(sources=[source(),source()],kind="pcb"){
  let reads=0,projects=0,boards=0;
  const api={
    dmt_Project:{getCurrentProjectInfo:async()=>{projects++;return {uuid:ids.project};}},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:ids[kind],
      parentProjectUuid:ids.project,documentType:kind==="pcb"?3:1})},
    dmt_Board:{getAllBoardsInfo:async()=>{boards++;return [{name:"Synthetic Board",parentProjectUuid:ids.project,
      pcb:{uuid:ids.pcb},schematic:{uuid:ids.schematic,page:[{uuid:ids.page}]}}];}},
    sys_FileManager:{getDocumentSource:async()=>sources[Math.min(reads++,sources.length-1)]},
    sys_Environment:{getEditorCurrentVersion:()=>"synthetic-version"},
  };
  return {api,counts:()=>({reads,projects,boards})};
}
async function run(api,values=args){
  return new AsyncFunction("eda","__CLI__","globalThis",action)(api,{args:values},
    {crypto:webcrypto,btoa:value=>Buffer.from(value,"binary").toString("base64")});
}
function reconstruct(result){
  const before=Buffer.from(result.source_before.bytes_base64,"base64");
  if(result.source_after.representation==="same_as_source_before")return before;
  const newline=before.indexOf(10);
  return Buffer.concat([Buffer.from(result.source_after.dochead_prefix.bytes_base64,"base64"),
    newline<0?Buffer.alloc(0):before.subarray(newline)]);
}
test("exact PCB source bytes and UTF-8 hashes survive a bounded Base64 transfer",async()=>{
  const raw=source();
  const fixtureValue=fixture([raw,raw]);
  const result=await run(fixtureValue.api);
  assert.equal(result.ok,true);
  assert.equal(result.raw_bytes_equal,true);
  assert.equal(result.source_before.sha256,hash(raw));
  assert.equal(result.source_before.bytes,Buffer.byteLength(raw));
  assert.equal(Buffer.from(result.source_before.bytes_base64,"base64").toString("utf8"),raw);
  assert.deepEqual(reconstruct(result),Buffer.from(raw));
  assert.equal(result.source_after.sha256,hash(reconstruct(result)));
  assert.deepEqual(fixtureValue.counts(),{reads:2,projects:2,boards:2});
  const stable=source(ids.pcb,{},"\n").split("\n")[0];
  const [shell,bodyWithPipe]=stable.split("||");
  const body=JSON.parse(bodyWithPipe.slice(0,-1));
  delete body.client;delete body.version;delete body.updateTime;
  assert.equal(result.source_document_sha256,hash(shell+"||"+JSON.stringify(body)+"|"+raw.slice(raw.indexOf("\n"))));
});
test("exact schematic page requires the same unique PCB/schematic/page association",async()=>{
  const raw=source(ids.page);
  const result=await run(fixture([raw,raw],"page").api,{...args,expected_document_uuid:ids.page});
  assert.equal(result.ok,true);
  assert.equal(result.document_uuid,ids.page);
});
test("volatile DOCHEAD changes are disclosed and both raw captures reconstruct exactly",async()=>{
  const before=source(ids.pcb,{client:"before"}),after=source(ids.pcb,{client:"after",version:2,updateTime:7});
  const result=await run(fixture([before,after]).api);
  assert.equal(result.ok,true);
  assert.equal(result.raw_bytes_equal,false);
  assert.notEqual(result.source_before.sha256,result.source_after.sha256);
  assert.equal(reconstruct(result).toString("utf8"),after);
  assert.equal(hash(reconstruct(result)),result.source_after.sha256);
  assert.ok(result.transfer_decoded_bytes<=900*1024);
});
test("CRLF prefixes and a source with no newline reconstruct without newline normalization",async()=>{
  for(const suffix of ["\r\n{\"type\":\"META\"}||{}|\r\n",""]){
    const before=source(ids.pcb,{version:1},suffix),after=source(ids.pcb,{version:2},suffix);
    const result=await run(fixture([before,after]).api);
    assert.equal(result.ok,true);
    assert.equal(reconstruct(result).toString("utf8"),after);
  }
});
test("nonvolatile DOCHEAD changes and body changes reject without source bytes",async()=>{
  for(const after of [source(ids.pcb,{title:"changed"}),source().replace("微控制器","changed"),source()+"\n"]){
    const result=await run(fixture([source(),after]).api);
    assert.equal(result.ok,false);
    assert.equal(result.reason_code,"source_capture_stable_source_changed");
    assert.equal(result.source_before,undefined);
    assert.match(result.raw_before_sha256,/^[a-f0-9]{64}$/);
    assert.match(result.raw_after_sha256,/^[a-f0-9]{64}$/);
  }
});
test("missing, malformed or wrong-document source never supplies an observed capture",async()=>{
  for(const raw of [undefined,"not source",source("e".repeat(32)),"{}||{}|\n"]){
    const result=await run(fixture([raw]).api);
    assert.equal(result.ok,false);
    assert.equal(result.source_before,undefined);
  }
});
test("all five UUID inputs and the focused document kind are enforced before reading",async()=>{
  for(const change of [{page_uuid:undefined},{unexpected:"x"},{expected_document_uuid:"e".repeat(32)}]){
    const value=fixture();
    const result=await run(value.api,{...args,...change});
    assert.equal(result.ok,false);
    assert.equal(value.counts().reads,0);
  }
  const value=fixture();
  value.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:ids.pcb,parentProjectUuid:ids.project,documentType:1});
  assert.equal((await run(value.api)).reason_code,"source_capture_focus_mismatch");
  assert.equal(value.counts().reads,0);
});
test("missing, duplicate or changed Board/page association rejects the capture",async()=>{
  for(const mutation of ["missing","duplicate","page","late"]){
    const value=fixture();
    const original=value.api.dmt_Board.getAllBoardsInfo;
    let calls=0;
    value.api.dmt_Board.getAllBoardsInfo=async()=>{
      const rows=await original();calls++;
      if(mutation==="missing")return [];
      if(mutation==="duplicate")return [rows[0],rows[0]];
      if(mutation==="page")rows[0].schematic.page=[];
      if(mutation==="late"&&calls===2)rows[0].schematic.uuid="e".repeat(32);
      return rows;
    };
    const result=await run(value.api);
    assert.equal(result.ok,false);
    assert.equal(result.source_before,undefined);
  }
});
test("project, focus or editor-version drift rejects the final identity",async()=>{
  for(const group of ["project","focus","version"]){
    const value=fixture();let calls=0;
    if(group==="project")value.api.dmt_Project.getCurrentProjectInfo=async()=>({uuid:++calls===1?ids.project:"e".repeat(32)});
    if(group==="focus")value.api.dmt_SelectControl.getCurrentDocumentInfo=async()=>({uuid:++calls===1?ids.pcb:ids.page,
      parentProjectUuid:ids.project,documentType:3});
    if(group==="version")value.api.sys_Environment.getEditorCurrentVersion=()=>++calls===1?"before":"after";
    const result=await run(value.api);
    assert.equal(result.ok,false);
    assert.equal(result.source_before,undefined);
  }
});
test("the 900 KiB limit counts UTF-8 bytes and combined changed-head transfer",async()=>{
  const utf8=source(ids.pcb,{},"\n"+"微".repeat(400000));
  const oversized=await run(fixture([utf8]).api);
  assert.equal(oversized.reason_code,"source_capture_source_limit");
  const head=source(ids.pcb,{},"");
  const before=head+"\n"+"x".repeat(900*1024-Buffer.byteLength(head)-1);
  const after=before.replace('"version":1','"version":2');
  const result=await run(fixture([before,after]).api);
  assert.equal(result.ok,false);
  assert.equal(result.reason_code,"source_capture_transfer_limit");
  assert.equal(result.source_before,undefined);
});
test("source API exceptions remain failures without exposing exception messages",async()=>{
  const value=fixture();
  value.api.sys_FileManager.getDocumentSource=async()=>{throw new Error("synthetic private content");};
  const result=await run(value.api);
  assert.equal(result.ok,false);
  assert.equal(result.error_name,"Error");
  assert.equal(JSON.stringify(result).includes("private content"),false);
});
