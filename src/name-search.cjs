const {compileMatcher}=require('./files.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function indexedQuery(query){
  const words=(query.normalize('NFC').toLocaleLowerCase().match(/(?:[^\s"]+|"[^"]*")+/g)||[]).map(word=>word.replace(/"/g,''));
  return words.some(word=>!['path:','size:','ext:'].some(prefix=>word.startsWith(prefix))&&word.split(/[?*]/).some(part=>[...part].length>=3&&!part.includes('\0')));
}

// Keep only normalized names in RAM. Full records stay on disk and are read
// only after the cheap name predicate accepts a candidate.
// SQLite rowids are usually dense. Pages avoid a Map entry per filename
// without allocating space for gaps between deleted ranges.
const pageSize=256;
class NamePages {
  pages=new Map();
  size=0;
  set(id,name){
    const base=id-id%pageSize;
    let page=this.pages.get(base);
    if(!page){page={items:new Array(pageSize),count:0};this.pages.set(base,page);}
    if(page.items[id-base]===undefined){page.count++;this.size++;}
    page.items[id-base]=name;
  }
  delete(id){
    const base=id-id%pageSize,page=this.pages.get(base);
    if(page?.items[id-base]===undefined)return;
    page.items[id-base]=undefined;
    this.size--;
    if(!--page.count)this.pages.delete(base);
  }
}
class NameSearch {
  constructor(db){
    this.db=db;this.names=new NamePages();this.ready=false;this.loading=null;
    this.lookup=db.prepare('SELECT e.record FROM search_names n JOIN entries e ON e.id=n.id WHERE n.rowid=?');
    this.identity=db.prepare('SELECT rowid,name FROM search_names WHERE id=?');
  }
  prepare(onProgress=()=>{}){
    if(this.ready)return Promise.resolve();
    if(this.loading)return this.loading;
    this.preparing=true;
    this.loading=(async()=>{
      const page=this.db.prepare('SELECT rowid,name FROM search_names WHERE rowid>? ORDER BY rowid LIMIT 4096');
      let after=0;
      for(;;){
        const rows=page.all(after);if(!rows.length)break;
        for(const row of rows)this.names.set(row.rowid,row.name);
        after=rows.at(-1).rowid;onProgress(this.names.size);await tick();
      }
      this.ready=true;
    })().catch(error=>{this.loading=null;this.preparing=false;throw error;});
    return this.loading;
  }
  update(id){if(!this.preparing&&!this.ready)return;const row=this.identity.get(id);if(row)this.names.set(row.rowid,row.name);}
  remove(id){if(!this.preparing&&!this.ready)return;const row=this.identity.get(id);if(row)this.names.delete(row.rowid);}
  *candidates(query,filter='all'){
    const words=(query.normalize('NFC').toLocaleLowerCase().match(/(?:[^\s"]+|"[^"]*")+/g)||[]);
    const nameQuery=words.filter(word=>!['path:','size:'].some(prefix=>word.replace(/"/g,'').startsWith(prefix))).join(' ');
    const accepts=compileMatcher(nameQuery,filter==='recent'?'all':filter,true);
    const literals=words.map(word=>word.replace(/"/g,'')).filter(word=>!['path:','size:'].some(prefix=>word.startsWith(prefix)));
    const plain=(filter==='all'||filter==='recent')&&literals.every(word=>!word.startsWith('ext:')&&!/[?*]/.test(word));
    // Reuse the probe rather than allocating a million temporary objects.
    const probe={name:'',directory:false},single=plain&&literals.length===1?literals[0]:null;
    let scanned=0;
    for(const [base,page] of this.names.pages){
      const items=page.items;
      for(let offset=0;offset<items.length;offset++){
        const name=items[offset];
        if(name===undefined)continue;
        if(single!==null){
          if(!name.includes(single))continue;
        }else if(plain){
          let accepted=true;
          for(const word of literals)if(!name.includes(word)){accepted=false;break;}
          if(!accepted)continue;
        }else{
          probe.name=name;
          if(!accepts(probe))continue;
        }
        const row=this.lookup.get(base+offset);
        if(row)yield JSON.parse(row.record);
      }
      // Keep cancellation responsive even across empty slots.
      if(++scanned%8===0)yield null;
    }
  }
}
module.exports={NameSearch,indexedQuery};
