const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {webcrypto,createHash}=require('node:crypto');
const source=readFileSync(join(__dirname,'../src/pcb_agent/adapters/lceda/actions/download_project_archive.js'),'utf8');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const run=new AsyncFunction('eda','__CLI__','globalThis',source);
const project='a'.repeat(32),transfer='b'.repeat(32);
function fixture(){
  const data=Buffer.alloc(300000);for(let i=0;i<data.length;i++)data[i]=i%251;
  let exports=0;
  const api={dmt_Project:{getCurrentProjectInfo:async()=>({uuid:project})},
    sys_FileManager:{getProjectFile:async()=>{exports++;return new Blob([data]);}}};
  const globals={crypto:webcrypto,btoa:s=>Buffer.from(s,'binary').toString('base64')};
  const args={expected_project_uuid:project,transfer_id:transfer,offset:0,expected_archive_sha256:null};
  return {data,api,globals,args,exports:()=>exports,invoke:(a={})=>run(api,{args:{...args,...a}},globals)};
}
test('native archive transfer preserves complete bytes and frees buffer after explicit EOF',async()=>{
  const f=fixture(),first=await f.invoke();
  assert.equal(first.chunk_size,262144);assert.equal(first.archive_size,f.data.length);
  const second=await f.invoke({offset:first.next_offset,expected_archive_sha256:first.archive_sha256});
  const full=Buffer.concat([Buffer.from(first.bytes_base64,'base64'),Buffer.from(second.bytes_base64,'base64')]);
  assert.deepEqual(full,f.data);assert.equal(createHash('sha256').update(full).digest('hex'),first.archive_sha256);
  for(const part of [first,second])assert.equal(createHash('sha256').update(Buffer.from(part.bytes_base64,'base64')).digest('hex'),part.chunk_sha256);
  const eof=await f.invoke({offset:full.length,expected_archive_sha256:first.archive_sha256});
  assert.equal(eof.status,'released');assert.equal(eof.chunk_size,0);assert.equal(f.exports(),1);
  assert.equal((await f.invoke({offset:0,expected_archive_sha256:first.archive_sha256})).ok,false);
});
test('wrong cache identity or expected hash cannot read a different archive',async()=>{
  const f=fixture(),first=await f.invoke();
  for(const a of [{transfer_id:'c'.repeat(32)},{expected_archive_sha256:'0'.repeat(64)}]){
    assert.equal((await f.invoke({expected_archive_sha256:first.archive_sha256,...a})).ok,false);
  }
  assert.equal((await f.invoke()).ok,false);assert.equal(f.exports(),1);
});
test('invalid bounds and identity are rejected before native export',async()=>{
  for(const a of [{offset:-1},{offset:1.5},{offset:1,expected_archive_sha256:null},{transfer_id:'../x'},
    {expected_project_uuid:'not-an-id'},{expected_archive_sha256:0}]){
    const f=fixture();assert.equal((await f.invoke(a)).ok,false);assert.equal(f.exports(),0);
  }
});
test('project focus drift prevents transfer confirmation',async()=>{
  const f=fixture();let calls=0;
  f.api.dmt_Project.getCurrentProjectInfo=async()=>({uuid:++calls===1?project:'c'.repeat(32)});
  const r=await f.invoke();assert.equal(r.status,'target_mismatch');assert.equal(r.ok,false);
});
test('archive limit blocks oversized native File without reading bytes',async()=>{
  const f=fixture();let read=false;
  f.api.sys_FileManager.getProjectFile=async()=>({size:32*1024*1024+1,arrayBuffer:async()=>{read=true;}});
  assert.equal((await f.invoke()).ok,false);assert.equal(read,false);
});

const stage=new AsyncFunction('eda','__PINNED_UPLOAD_ARGS__','globalThis',
  readFileSync(join(__dirname,'../src/pcb_agent/adapters/lceda/actions/stage_archive_upload.js'),'utf8'));
const commit=new AsyncFunction('eda','__CLI__','globalThis',
  readFileSync(join(__dirname,'../src/pcb_agent/adapters/lceda/actions/import_staged_archive.js'),'utf8'));
const sha=data=>createHash('sha256').update(data).digest('hex');
function uploadFixture(){
  const data=Buffer.from('native archive synthetic contents'),digest=sha(data);let current=null,imports=0;
  const api={sys_Environment:{isClient:()=>true,isJLCEDAProEdition:()=>true,isOnlineMode:()=>false,
    isHalfOfflineMode:()=>true,isOfflineMode:()=>false,getEditorCurrentVersion:()=> 'synthetic'},
    dmt_Project:{getCurrentProjectInfo:async()=>current,openProject:async id=>{current={uuid:id};return true;},waitForReady:async()=>true},
    dmt_Board:{getAllBoardsInfo:async()=>[{name:'synthetic',parentProjectUuid:project,pcb:{uuid:'c'.repeat(32)},schematic:{uuid:'d'.repeat(32),page:[]}}]},
    sys_FileManager:{importProjectByProjectFile:async file=>{imports++;assert.equal(sha(Buffer.from(await file.arrayBuffer())),digest);return {uuid:project};}}};
  const globals={crypto:webcrypto,atob:s=>Buffer.from(s,'base64').toString('binary')};
  const args={transfer_id:transfer,expected_source_sha256:digest,expected_source_size:data.length,offset:0,
    chunk_sha256:digest,chunk_base64:data.toString('base64')};
  const ca={transfer_id:transfer,source_path:'D:/synthetic/local/g0/exported-cloud-g0.epro2',
    project_directory:'D:/synthetic/local/g0/native-project',expected_source_sha256:digest,expected_source_size:data.length};
  return {data,api,globals,args,ca,imports:()=>imports,stage:(a={})=>stage(api,{...args,...a},globals),commit:(a={})=>commit(api,{args:{...ca,...a}},globals)};
}
test('hash-bound upload reconstructs exact File and imports local archive only once',async()=>{
  const f=uploadFixture(),v=await f.stage();assert.equal(v.status,'ready');assert.equal(v.bytes_received,f.data.length);
  const r=await f.commit();assert.equal(r.status,'local_project_imported');assert.equal(r.cloud_upload,false);
  assert.equal(f.imports(),1);assert.equal((await f.commit()).ok,false);assert.equal(f.imports(),1);
  assert.equal(f.globals.__PCB_AGENT_NATIVE_ARCHIVE_UPLOAD_V1__.status,'committed');
  assert.ok(f.globals.__PCB_AGENT_NATIVE_ARCHIVE_UPLOAD_V1__.bytes.every(b=>b===0));
});
test('staging rejects skipped or duplicate offsets and verifies full archive hash',async()=>{
  const f=uploadFixture();assert.equal((await f.stage({offset:1})).ok,false);
  const part=f.data.subarray(0,5);assert.equal((await f.stage({chunk_base64:part.toString('base64'),chunk_sha256:sha(part)})).status,'staging');
  assert.equal((await f.stage()).ok,false);assert.equal((await f.commit()).ok,false);assert.equal(f.imports(),0);
  const rest=f.data.subarray(5);assert.equal((await f.stage({offset:5,chunk_base64:rest.toString('base64'),chunk_sha256:sha(rest)})).status,'ready');
});
test('chunk corruption or complete-digest mismatch fails closed without import',async()=>{
  for(const change of [{chunk_sha256:'0'.repeat(64)},{expected_source_sha256:'0'.repeat(64)}]){
    const f=uploadFixture();assert.equal((await f.stage(change)).status,'staging_failed');
    assert.equal((await f.commit()).ok,false);assert.equal(f.imports(),0);
    assert.equal((await f.stage()).ok,false);
  }
});
test('online or nonblank windows cannot stage an archive',async()=>{
  for(const mode of ['online','nonblank']){
    const f=uploadFixture();if(mode==='online')f.api.sys_Environment.isOnlineMode=()=>true;
    else f.api.dmt_Project.getCurrentProjectInfo=async()=>({uuid:project});
    assert.equal((await f.stage()).ok,false);assert.equal(f.imports(),0);
    assert.equal(f.globals.__PCB_AGENT_NATIVE_ARCHIVE_UPLOAD_V1__,undefined);
  }
});
test('native import undefined or exception is unknown and cannot be replayed',async()=>{
  for(const outcome of ['undefined','exception']){
    const f=uploadFixture();let calls=0;await f.stage();
    f.api.sys_FileManager.importProjectByProjectFile=async()=>{calls++;if(outcome==='exception')throw Error('synthetic');};
    const r=await f.commit();assert.equal(r.status,'outcome_unknown');assert.equal(r.project_may_exist,true);
    assert.equal(r.import_dispatched,true);assert.equal(r.retry_allowed,false);
    assert.equal((await f.commit()).ok,false);assert.equal(calls,1);
  }
});
test('mutated staged bytes are rejected before native import dispatch',async()=>{
  const f=uploadFixture();await f.stage();f.globals.__PCB_AGENT_NATIVE_ARCHIVE_UPLOAD_V1__.bytes[0]^=1;
  const r=await f.commit();assert.equal(r.ok,false);assert.equal(r.import_dispatched,false);assert.equal(f.imports(),0);
});

const pinnedImport=new AsyncFunction('eda','__CLI__','globalThis','__PINNED_ARCHIVE_B64__',
  readFileSync(join(__dirname,'../src/pcb_agent/adapters/lceda/actions/import_archive_bytes.js'),'utf8'));
function pinnedFixture(){
  const f=uploadFixture(),args={...f.ca,source_path:'D:/synthetic/local/g0/source-project.epro2'};
  delete args.transfer_id;
  return {...f,invoke:(changes={})=>pinnedImport(f.api,{args:{...args,...changes}},f.globals,f.data.toString('base64'))};
}
const invalidLocalModes=[
  {isClient:false},{isClient:1},{isClient:undefined},{isJLCEDAProEdition:false},{isJLCEDAProEdition:undefined},
  {isOnlineMode:true},{isOnlineMode:undefined},{isOnlineMode:null},{isOnlineMode:0},
  {isHalfOfflineMode:true,isOfflineMode:true},{isHalfOfflineMode:false,isOfflineMode:false},
  {isHalfOfflineMode:undefined},{isHalfOfflineMode:1},{isOfflineMode:undefined},{isOfflineMode:0}
];
function setMode(f,values){
  for(const [name,value] of Object.entries(values))f.api.sys_Environment[name]=()=>value;
}
test('pinned native File import accepts both authorized sources in either exact local mode',async()=>{
  for(const name of ['source-project.epro2','exported-cloud-g0.epro2'])for(const offline of [false,true]){
    const f=pinnedFixture();setMode(f,{isHalfOfflineMode:!offline,isOfflineMode:offline});
    const r=await f.invoke({source_path:'D:/synthetic/local/g0/'+name});
    assert.equal(r.ok,true);assert.equal(r.status,'local_project_imported');assert.equal(r.cloud_upload,false);
    assert.equal(r.local_only,true);assert.equal(r.import_dispatched,true);assert.equal(r.retry_allowed,false);
    assert.equal(f.imports(),1);
  }
});
test('pinned import rejects absent or nonliteral local-mode evidence before native dispatch',async()=>{
  for(const values of invalidLocalModes){
    const f=pinnedFixture();setMode(f,values);
    const r=await f.invoke();assert.equal(r.ok,false);assert.equal(r.import_dispatched,false);
    assert.equal(r.project_may_exist,false);assert.equal(r.retry_allowed,false);assert.equal(f.imports(),0);
  }
  const f=pinnedFixture();delete f.api.sys_Environment.isOfflineMode;
  assert.equal((await f.invoke()).status,'unsupported');assert.equal(f.imports(),0);
});
test('pinned import rechecks local mode after hashing immediately before dispatch',async()=>{
  for(const values of invalidLocalModes){
    const f=pinnedFixture();
    f.globals.crypto={subtle:{digest:async(...args)=>{
      const digest=await webcrypto.subtle.digest(...args);setMode(f,values);return digest;
    }}};
    const r=await f.invoke();assert.equal(r.ok,false);assert.equal(r.import_dispatched,false);
    assert.equal(r.project_may_exist,false);assert.equal(f.imports(),0);
  }
});
test('pinned import catches pre-dispatch exceptions without invoking native import',async()=>{
  for(const method of ['isClient','isJLCEDAProEdition','isOnlineMode','isHalfOfflineMode','isOfflineMode','project','decode','digest']){
    const f=pinnedFixture(),fail=()=>{throw Error('synthetic');};
    if(method==='project')f.api.dmt_Project.getCurrentProjectInfo=fail;
    else if(method==='decode')f.globals.atob=fail;
    else if(method==='digest')f.globals.crypto={subtle:{digest:fail}};
    else f.api.sys_Environment[method]=fail;
    const r=await f.invoke();assert.equal(r.status,'rejected');assert.equal(r.import_dispatched,false);
    assert.equal(r.project_may_exist,false);assert.equal(r.retry_allowed,false);assert.equal(f.imports(),0);
  }
});
test('pinned import reports unknown without opening a project when local mode changes during import',async()=>{
  for(const values of [...invalidLocalModes,{isClient:'throw'}]){
    const f=pinnedFixture(),original=f.api.sys_FileManager.importProjectByProjectFile;let opens=0;
    f.api.dmt_Project.openProject=async()=>{opens++;return true;};
    f.api.sys_FileManager.importProjectByProjectFile=async(...args)=>{
      const result=await original(...args);setMode(f,values);
      if(values.isClient==='throw')f.api.sys_Environment.isClient=()=>{throw Error('synthetic');};
      return result;
    };
    const r=await f.invoke();assert.equal(r.status,'outcome_unknown');assert.equal(r.ok,false);
    assert.equal(r.import_dispatched,true);assert.equal(r.project_may_exist,true);assert.equal(r.retry_allowed,false);
    assert.equal(f.imports(),1);assert.equal(opens,0);
  }
});
test('pinned import rechecks every local-mode flag after reading the imported project tree',async()=>{
  for(const values of invalidLocalModes){
    const f=pinnedFixture(),boards=f.api.dmt_Board.getAllBoardsInfo;
    f.api.dmt_Board.getAllBoardsInfo=async()=>{const result=await boards();setMode(f,values);return result;};
    const r=await f.invoke();assert.equal(r.status,'outcome_unknown');assert.equal(r.ok,false);
    assert.equal(r.import_dispatched,true);assert.equal(r.project_may_exist,true);assert.equal(r.retry_allowed,false);
    assert.equal(f.imports(),1);
  }
});
test('pinned import catches post-dispatch failures and never reports confirmed success',async()=>{
  for(const method of ['import','undefined','openProject','waitForReady','getAllBoardsInfo','getEditorCurrentVersion']){
    const f=pinnedFixture(),fail=async()=>{throw Error('synthetic');};let nativeCalls=0;
    if(method==='import'||method==='undefined')f.api.sys_FileManager.importProjectByProjectFile=async()=>{
      nativeCalls++;if(method==='import')throw Error('synthetic');
    };
    else if(method==='getAllBoardsInfo')f.api.dmt_Board.getAllBoardsInfo=fail;
    else if(method==='getEditorCurrentVersion')f.api.sys_Environment.getEditorCurrentVersion=()=>{throw Error('synthetic');};
    else f.api.dmt_Project[method]=fail;
    const r=await f.invoke();assert.equal(r.status,'outcome_unknown');assert.equal(r.ok,false);
    assert.equal(r.import_dispatched,true);assert.equal(r.project_may_exist,true);assert.equal(r.retry_allowed,false);
    assert.equal(method==='import'||method==='undefined'?nativeCalls:f.imports(),1);
  }
});
