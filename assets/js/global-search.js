(() => {
"use strict";
const form=document.getElementById("portalSearchForm"),input=document.getElementById("portalSearchInput"),panel=document.getElementById("portalSearchResults");
if(!form||!input||!panel)return;
const RAW="https://raw.githubusercontent.com/Malamal32/SieteMaintenanceV2/main/search-index/";
const LOCAL=new URL("search-index/",location.href).href;
const icons={Machine:"⚙️",Manual:"📘",SOP:"📋",Drawing:"📐",Parts:"🔩"};
const types=["All","Machine","Manual","SOP","Drawing","Parts"];
const synonyms=[["photoeye","photo eye","photoelectric","photoelectric sensor"],["vfd","variable frequency drive","inverter"],["plc","programmable logic controller"],["thermocouple","thermo couple"],["xray","x ray"],["checkweigher","check weigher"],["solenoid","solenoid valve"],["pneumatic","pneumatics"],["hydraulic","hydraulics"],["fastback","fast back"]];
let indexed=null,indexPromise=null,coverage=null,request=0,filter="All",department="All",limit=20,matches=[],full=false,timer=0,query="";
const norm=s=>String(s||"").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/\u00ad/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const compact=s=>norm(s).replace(/ /g,"");
const tokenGroups=q=>{
 let text=norm(q);
 for(const group of synonyms){
  for(const variant of group.sort((a,b)=>b.length-a.length)){
   const n=norm(variant);
   if(n.includes(" "))text=text.replace(new RegExp("\\b"+n+"\\b","g"),compact(n));
  }
 }
 return text.split(" ").filter(Boolean).map(token=>{
  const group=synonyms.find(g=>g.some(v=>compact(v)===token));
  return group?[...new Set([token,...group.map(norm)])]:[token];
 });
};
function safeHref(value){
 try{const u=new URL(value,location.href);return u.origin===location.origin&&u.pathname.startsWith("/SieteMaintenanceV2/")?u:null;}catch{return null;}
}
const legacy=Array.isArray(window.sieteLegacySearchIndex)?window.sieteLegacySearchIndex:[];
const basic=legacy.map(r=>({...r,type:/drawing|schematic|print|wiring/i.test(r.title)?"Drawing":/parts|spare|catalog/i.test(r.title)?"Parts":"Manual",text:r.keywords||""}));
for(const dropdown of document.querySelectorAll(".machine-dropdown")){
 const machine=dropdown.querySelector("summary")?.textContent.trim();
 const dep=dropdown.closest(".department-card")?.querySelector(".department-name")?.textContent.trim()||"";
 if(!machine)continue;
 for(const a of dropdown.querySelectorAll(".machine-resources a[href]")){
  const href=a.getAttribute("href"),type=href.startsWith("machines/")?"Machine":href.startsWith("sops/")?"SOP":"Manual";
  if(type==="SOP")continue; // The full index verifies real procedures; placeholders should not be suggested.
  basic.push({title:machine+(type==="Machine"?"":" Manuals"),machine,department:dep,type,href,text:""});
 }
}
async function json(url){const res=await fetch(url,{cache:"no-cache"});if(!res.ok)throw Error("Search index unavailable");return res.json();}
async function loadIndex(){
 if(indexed)return indexed;
 if(indexPromise)return indexPromise;
 indexPromise=(async()=>{
  let manifest,base;
  for(const origin of [RAW,LOCAL]){
   try{manifest=await json(origin+"manifest.json");if(manifest.version!==1||!Array.isArray(manifest.shards))throw Error("Invalid manifest");base=origin;break;}catch{}
  }
  if(!base)throw Error("The full-text index has not been published yet");
  const shards=manifest.shards.filter(s=>/^[a-f0-9]{14}-\d+\.json$/.test(s.file));
  if(shards.length!==manifest.shards.length)throw Error("Invalid search manifest");
  const output=[],failures=[];let cursor=0;
  await Promise.all(Array.from({length:Math.min(5,shards.length)},async()=>{
   while(cursor<shards.length){
    const shard=shards[cursor++];
    try{const data=await json(base+shard.file);if(!Array.isArray(data))throw Error("Invalid index shard");output.push(...data);}catch{failures.push(shard.file);}
   }
  }));
  if(failures.length)throw Error("Some index files could not be loaded");
  indexed=output;coverage=manifest;
  return indexed;
 })().catch(error=>{indexPromise=null;throw error;});
 return indexPromise;
}
function textMatch(value,term){const n=norm(value);return n.includes(term)||compact(term).length>=4&&compact(n).includes(compact(term));}
function resultScore(record,q,groups){
 const title=norm(record.title),machine=norm(record.machine),metadata=norm([record.title,record.machine,record.department,record.type,record.keywords||""].join(" "));
 const body=norm(record.text),whole=metadata+" "+body,qn=norm(q);
 const exactCode=/\d/.test(q)&&/^[\w\s./-]+$/.test(q)&&!/[a-z]{3,}\s+[a-z]{3,}/i.test(q)&&compact(q).length>=3;
 const hasCode=exactCode&&compact(whole).includes(compact(q));
 const matched=groups.every(g=>g.some(t=>textMatch(whole,t)));
 if(!matched&&!hasCode)return null;
 let score=0;
 if(title===qn)score+=150;else if(title.includes(qn))score+=90;
 if(machine===qn)score+=100;else if(machine.includes(qn))score+=30;
 if(body.includes(qn))score+=75;
 if(hasCode)score+=180;
 for(const group of groups){
  if(group.some(t=>textMatch(title,t)))score+=24;
  if(group.some(t=>textMatch(metadata,t)))score+=12;
  if(group.some(t=>textMatch(body,t)))score+=18;
 }
 if(record.page&&!groups.some(g=>g.some(t=>textMatch(body,t)))&&!hasCode)return null;
 if(record.page)score+=5;
 return score;
}
function rank(records,q){
 const groups=tokenGroups(q);if(!groups.length)return [];
 const best=new Map();
 for(const rec of records){
  if(!safeHref(rec.href))continue;
  const score=resultScore(rec,q,groups);if(score===null)continue;
  const key=rec.href+"|"+(rec.page||"")+"|"+(rec.source||rec.title);
  const prior=best.get(key);
  if(!prior||prior.score<score)best.set(key,{...rec,score});
 }
 return [...best.values()].sort((a,b)=>b.score-a.score||a.title.localeCompare(b.title)||(a.page||0)-(b.page||0));
}
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;}
function literalMatch(text,q){
 const value=String(text||"");
 const candidates=[q,...tokenGroups(q).flat()].filter(Boolean).sort((a,b)=>b.length-a.length);
 for(const term of candidates){
  const exact=value.toLowerCase().indexOf(term.toLowerCase());
  if(exact>=0)return {start:exact,end:exact+term.length,term:value.slice(exact,exact+term.length)};
  const pattern=norm(term).split(" ").map(t=>t.replace(/[.*+?^\${}()|[\]\\]/g,"\\$&")).join("[\\s_./-]*");
  try{const match=value.match(new RegExp(pattern,"i"));if(match)return {start:match.index,end:match.index+match[0].length,term:match[0]};}catch{}
  // A mechanic may omit punctuation from a printed part number.
  if(/\d/.test(term)&&compact(term).length>=3){
   const chars=compact(term).split("").join("[\\s_./-]*");
   try{const match=value.match(new RegExp(chars,"i"));if(match)return {start:match.index,end:match.index+match[0].length,term:match[0]};}catch{}
  }
 }
 return null;
}
function snippet(record,q){
 const text=String(record.text||"").replace(/\s+/g," ");
 const hit=literalMatch(text,q);
 if(!hit)return {text:text.slice(0,165),term:""};
 const start=Math.max(0,hit.start-65),end=Math.min(text.length,hit.end+100);
 return {text:(start?"…":"")+text.slice(start,end)+(end<text.length?"…":""),term:hit.term};
}
function marked(el,text,q){
 const match=literalMatch(text,q);
 if(!match){el.textContent=text;return;}
 el.append(document.createTextNode(text.slice(0,match.start)),node("mark","portal-search-mark",text.slice(match.start,match.end)),document.createTextNode(text.slice(match.end)));
}
function resultLink(rec,q){
 const u=safeHref(rec.href);if(!u)return null;
 if(rec.page&&u.pathname.endsWith("/pdf-viewer.html")){
  const match=snippet(rec,q).term;
  u.searchParams.set("page",String(rec.page));u.searchParams.set("from","global");
  if(match)u.searchParams.set("search",match);
 }
 return u.href;
}
function render(note=""){
 panel.replaceChildren();
 if(!query.trim()){panel.classList.remove("is-visible");return;}
 panel.classList.add("is-visible");
 if(note)panel.append(node("div","portal-search-empty",note));
 if(!matches.length){if(!note)panel.append(node("div","portal-search-empty","No matching results. Try a part number, fault code, machine or shorter phrase."));return;}
 if(full){
  const controls=node("div","global-search-filters");
  for(const type of types){
   const count=matches.filter(r=>type==="All"||r.type===type).length;if(!count)continue;
   const b=node("button","global-filter"+(type===filter?" active":""),(type==="All"?"All":type==="Parts"?"Parts":type+"s")+" ("+count+")");b.type="button";b.setAttribute("aria-pressed",String(type===filter));
   b.addEventListener("click",()=>{filter=type;limit=20;render(note);});controls.append(b);
  }
  const select=node("select","global-department");select.setAttribute("aria-label","Filter department");
  for(const dep of ["All","Chips","Tortillas"]){const opt=node("option","",dep==="All"?"All departments":dep);opt.value=dep;select.append(opt);}
  select.value=department;select.addEventListener("change",()=>{department=select.value;limit=20;render(note);});controls.append(select);panel.append(controls);
 }
 const visible=matches.filter(r=>(filter==="All"||r.type===filter)&&(department==="All"||r.department===department));
 const header=node("div","global-search-summary",visible.length+" result"+(visible.length===1?"":"s")+(full?"":" · Quick suggestions; Search scans documents"));
 panel.append(header);
 for(const rec of visible.slice(0,limit)){
  const href=resultLink(rec,query);if(!href)continue;
  const a=node("a","portal-search-result");a.href=href;
  const icon=node("span","search-result-icon",icons[rec.type]||"📄");icon.setAttribute("aria-hidden","true");
  const copy=node("span","search-result-copy"),title=node("span","search-result-title");marked(title,rec.title,query);
  const meta=node("span","search-result-meta",[rec.department,rec.machine,rec.type,rec.page?"Page "+rec.page:""].filter(Boolean).join(" · "));
  copy.append(title,meta);
  const s=snippet(rec,query);if(s.text){const excerpt=node("span","global-search-snippet");marked(excerpt,s.text,s.term||query);copy.append(excerpt);}
  a.append(icon,copy);panel.append(a);
 }
 if(visible.length>limit){const more=node("button","global-show-more","Show more results");more.type="button";more.addEventListener("click",()=>{limit+=20;render(note);});panel.append(more);}
 if(full&&coverage&&(coverage.textlessPages||coverage.issues))panel.append(node("div","portal-search-empty","Some scanned or unreadable pages may not contain searchable text."));
}
function suggest(){
 query=input.value.trim();full=false;filter=department="All";limit=8;matches=rank(basic,query);render();
}
async function search(){
 const id=++request;query=input.value.trim();if(!query){matches=[];render();return;}
 full=true;filter=department="All";limit=20;
 const q=query;
 matches=rank(basic,q);render("Searching manuals, drawings and machine pages…");
 try{
  const records=await loadIndex();if(id!==request||input.value.trim()!==q)return;
  matches=rank(records,q);render();
 }catch(error){
  if(id!==request)return;
  matches=rank(basic,q);render("Full-text index is not available yet. Showing title and keyword matches.");
 }
}
input.addEventListener("input",()=>{request++;clearTimeout(timer);suggest();if(input.value.trim().length>=3&&indexed)timer=setTimeout(search,350);});
input.addEventListener("focus",()=>{if(input.value.trim()&&!panel.classList.contains("is-visible"))suggest();});
form.addEventListener("submit",event=>{event.preventDefault();clearTimeout(timer);search();});
document.addEventListener("click",event=>{if(!form.contains(event.target)&&!panel.contains(event.target))panel.classList.remove("is-visible");});
})();
