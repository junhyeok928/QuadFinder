const path=require('node:path');
const {localPath,compareEntries}=require('./files.cjs');
const {NativeIndex}=require('./native-index.cjs');

// Keep browsing separate from background indexing and its optional elevation.
class FolderReader {
  constructor(fallback){
    this.fallback=fallback;
    this.queue=Promise.resolve();
  }
  async list(value){
    const directory=localPath(value);
    if(process.platform!=='win32'||directory.startsWith('\\\\'))return this.fallback(directory);
    const task=this.queue.then(()=>this.read(directory));
    this.queue=task.catch(()=>{});
    try{return await task;}catch{return this.fallback(directory);}
  }
  async read(directory){
    clearTimeout(this.idle);
    if(this.reader?.failure||this.reader?.closed)this.close();
    const reader=this.reader??=new NativeIndex();
    try{
      const result=await reader.request({mode:'list',compact:true,path:directory});
      const entries=[];
      for(const [name,flags,size,modified,created,accessed] of result.entries){
        if(name.startsWith('.quadfinder-'))continue;
        entries.push({name,path:path.join(directory,name),parent:directory,
          directory:!!(flags&16),link:!!(flags&1024),size,modified,created,accessed,
          hidden:!!(flags&2),system:!!(flags&4),readOnly:!!(flags&1),
          extension:path.extname(name).toLowerCase()});
      }
      return {path:directory,parent:path.dirname(directory),entries:entries.sort(compareEntries),errors:[]};
    }finally{
      this.idle=setTimeout(()=>this.close(),30000);
      this.idle.unref();
    }
  }
  close(){clearTimeout(this.idle);this.reader?.close();this.reader=null;}
}
module.exports={FolderReader};
