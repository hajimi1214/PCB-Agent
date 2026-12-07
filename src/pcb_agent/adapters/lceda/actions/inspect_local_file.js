// Read-only diagnostics for the one hash-pinned, isolated G0 archive.
const a=__CLI__.args||{};
const api=typeof eda==="undefined"?null:eda;
const path=typeof a.source_path==="string"?a.source_path:"";
if(!/^[A-Za-z]:[\\/]/.test(path)||!path.replace(/\\/g,"/").endsWith("/local/g0/source-project.epro2")||
   path.includes("..")||!/^[0-9a-f]{64}$/.test(a.expected_source_sha256??""))
  return {ok:false,status:"rejected",reason:"One isolated G0 archive and exact SHA-256 are required"};
if(typeof api?.sys_FileSystem?.readFileFromFileSystem!=="function")
  return {ok:false,status:"unsupported",reason:"Official file reader is absent"};
const variants=[path,path.replace(/\\/g,"/"),"file:///"+path.replace(/\\/g,"/")];
const rows=[];
const context={};
for(const method of ["getProjectsPaths","getEdaPath"]){
  if(typeof api.sys_FileSystem[method]==="function"){
    try{context[method]=await api.sys_FileSystem[method]();}
    catch(error){context[method]={error_name:error?.name??null};}
  }
}
for(let index=0;index<variants.length;index++){
  try{
    const file=await api.sys_FileSystem.readFileFromFileSystem(variants[index]);
    const exists=typeof api.sys_FileSystem.existsPathInFileSystem==="function"?
      await api.sys_FileSystem.existsPathInFileSystem(variants[index]):null;
    const row={variant:index,exists,returned_type:typeof file,size:file?.size??null,array_buffer:typeof file?.arrayBuffer==="function"};
    if(row.array_buffer&&file.size>0&&file.size<=100*1024*1024){
      const bytes=await file.arrayBuffer();
      const hash=await globalThis.crypto.subtle.digest("SHA-256",bytes);
      row.sha256=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
      row.matches_expected=row.sha256===a.expected_source_sha256;
    }
    rows.push(row);
  }catch(error){rows.push({variant:index,error_name:error?.name??null,error_message:String(error?.message??error).slice(0,160)});}
}
return {ok:true,status:"observed",read_only:true,context,rows};
