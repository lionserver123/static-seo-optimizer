import {fontInventory,analyzeCapture} from './font-audit.mjs';
import {prepareInline,captureInline,compareInline,distHash,noJSFallback} from './critical-css-inline.mjs';
import {exportCandidates} from './critical-css-extract.mjs';
import {probe} from './render-probe.mjs';
import http from 'node:http';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
const base=new URL(process.env.SITE_URL);
const prefix=base.pathname.replace(/\/$/,'')+'/';
const report=path.resolve('lighthouse-report');
await fs.mkdir(report,{recursive:true});
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2','.woff':'font/woff','.avif':'image/avif'};
const runs=Number(process.env.LH_RUNS||3);
if(!Number.isInteger(runs)||runs<1||runs>5)throw Error('lighthouse-runs must be 1–5');
const probes=[];
const experiment=JSON.parse(await fs.readFile('experiment.json','utf8').catch(()=> '{}'));
const probeAvailability=process.env.LH_PROBE_STATUS||'unknown';
const rows=[], diagnostics=[], failures=[], isolation=[], rawRows=[];
const localOrigin='http://127.0.0.1:4173';
const ownPrefix=base.origin+prefix;
function rewriteText(text){
 // Match the deployment prefix, not unrelated paths or third-party hosts.
 for(const origin of [base.origin,'//'+base.host]){
  const from=origin+prefix;
  const to=localOrigin+prefix;
  text=text.split(from).join(to);
  const escaped=s=>s.replaceAll('/','\\/');
  text=text.split(escaped(from)).join(escaped(to));
 }
 return text;
}
function verifySources(lhr,served){
 const requests=lhr.audits['network-requests']?.details?.items;
 const result={local:0,external:0,mocked:[],liveSite:[],missing:[],unverified:[],servedFiles:[...served.values()]};
 if(!Array.isArray(requests)){result.unverified.push('network-requests audit unavailable');return result;}
 for(const r of requests){
  let u;try{u=new URL(r.url);}catch{continue;}
  if(!['http:','https:'].includes(u.protocol))continue;
  if(u.origin===base.origin){result.liveSite.push(r.url);continue;}
  if(u.origin!==localOrigin){result.external++;continue;}
  result.local++;
  const entry=served.get(u.pathname);
  if(u.pathname==='/cdn-cgi/rum'&&entry?.mock===true&&entry.status===204&&Number(r.statusCode)===204){result.mocked.push(r.url);continue;}
  if(!entry||entry.status!==200||Number(r.statusCode)>=400)result.missing.push(r.url);
 }
 if(!result.local)result.unverified.push('No local requests recorded');
 return result;
}
const modes=(process.env.LH_MODES||'mobile,desktop').split(',').map(s=>s.trim());
if(modes.some(m=>!['mobile','desktop'].includes(m)))throw Error('Invalid lighthouse modes');
const pages=(process.env.LH_PAGES||'auto').split(',').map(s=>s.trim());
if(pages.length===1&&pages[0]==='homepage')pages[0]='';
if(pages.length===1&&pages[0]==='auto'){
 pages[0]='';
 const files=[];
 async function scan(dir,rel=''){for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){if(e.name.startsWith('.')||e.name.startsWith('wp-'))continue;const r=rel+e.name;if(e.isDirectory())await scan(path.join(dir,e.name),r+'/');else if(e.name.endsWith('.html'))files.push(r);}}
 await scan('dist');
 const listing=files.find(p=>/^(news|blog|articles)\.html$/.test(p))||files.find(p=>/^(category|tag|cate-populargame)\//.test(p));
 const article=files.find(p=>p.includes('/')&&!/^(category|tag|cate-populargame|404|author|page)\b/.test(p)&&!p.endsWith('/index.html'));
 for(const p of [listing,article])if(p&&!pages.includes(p))pages.push(p);
}
if(pages.length>5||pages.some(p=>p.startsWith('/')||p.includes('..')||/[?#\\\\]/.test(p)||/^[a-z]+:/i.test(p)))throw Error('Use up to five relative page paths');
const auditIds=['largest-contentful-paint-element','lcp-breakdown-insight','lcp-discovery-insight','render-blocking-resources','render-blocking-insight','unused-css-rules','unused-javascript','network-requests','third-party-summary','third-parties-insight','prioritize-lcp-image','lcp-lazy-loaded','uses-optimized-images','uses-responsive-images','modern-image-formats','layout-shift-elements','cls-culprits-insight'];
function diagnose(lhr){
 const audits={};
 for(const id of auditIds){const a=lhr.audits[id];if(a)audits[id]={title:a.title,score:a.score,displayValue:a.displayValue,numericValue:a.numericValue,details:a.details};}
 const requests=lhr.audits['network-requests']?.details?.items||[];
 const domains={};
 for(const r of requests){try{const host=new URL(r.url).host;const d=domains[host]??={requests:0,transferBytes:0};d.requests++;d.transferBytes+=r.transferSize||0;}catch{}}
 return {audits,missingAudits:auditIds.filter(id=>!audits[id]),domains};
}
const inlineEnabled=experiment.testProfile==='standard'&&runs===3&&experiment.deploy===false&&experiment.experiment==='preload'&&process.env.LH_RENDER_PROBE==='true'&&modes.includes('mobile')&&modes.includes('desktop')&&pages.length===1&&pages.includes('');
const distBefore=inlineEnabled?await distHash():null;
const inlineReport={schemaVersion:5,experiment:'brands-defer-only',stress:[],noJS:[],criticalPath:[],repeatability:[],deploymentEligible:false,enabled:inlineEnabled,pass:false,comparisons:[],errors:[]};
const captures=new Map();let prepared;
const fontReport={schemaVersion:1,readOnly:true,deploymentEligible:false,inventory:null,captures:[],errors:[]};
if(inlineEnabled)try{fontReport.inventory=await fontInventory('dist');}catch(e){fontReport.errors.push(String(e));}
for(const [label,dir] of [['before','website'],['after','dist'],...(inlineEnabled?[['inline',null]]:[])]){
 if(label==='inline'){try{prepared=await prepareInline(await exportCandidates(probes,report,base,rewriteText),report,base,rewriteText);const {root,...meta}=prepared;inlineReport.preparation=meta;}catch(e){inlineReport.errors.push(String(e));break;}}
 const root=path.resolve(label==='inline'?prepared.root:dir);
 const served=new Map();
 const server=http.createServer(async(req,res)=>{
  try{
   const u=new URL(req.url,'http://localhost');
   if(u.pathname==='/cdn-cgi/rum'&&['POST','GET'].includes(req.method)){
    req.resume();
    served.set(u.pathname,{mock:true,status:204,endpoint:'cloudflare-rum'});
    res.writeHead(204,{'Cache-Control':'no-store'}).end();return;
   }
   if(!u.pathname.startsWith(prefix)){res.writeHead(404).end();return;}
   const rel=decodeURIComponent(u.pathname.slice(prefix.length));
   const target=path.resolve(root,rel);
   if(target!==root&&!target.startsWith(root+path.sep)){res.writeHead(403).end();return;}
   for(const f of [target,path.join(target,'index.html'),target+'.html']){
    try{const real=await fs.realpath(f);if(!real.startsWith(root+path.sep))continue;const st=await fs.stat(real);if(!st.isFile())continue;let data=await fs.readFile(real);const ext=path.extname(f).toLowerCase();
    const originalBytes=data.length;
    const originalSha256=createHash('sha256').update(data).digest('hex');
    if(['.html','.css','.js','.mjs','.json','.svg'].includes(ext)){
      const original=data.toString('utf8');
      const rewritten=rewriteText(original);
      if(rewritten!==original)data=Buffer.from(rewritten);
    }
    served.set(u.pathname,{file:path.relative(root,f),status:200,originalBytes,originalSha256,servedBytes:data.length,servedSha256:createHash('sha256').update(data).digest('hex')});
    res.writeHead(200,{'Content-Type':mime[ext]||(ext==='.mjs'?'text/javascript':'application/octet-stream'),'Cache-Control':'no-store'});res.end(data);return;}catch{}
   }
   res.writeHead(404).end();
  }catch{res.writeHead(400).end();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(4173,'127.0.0.1',resolve)});
 try{
  for(const mode of [...new Set(modes)])for(const [pageIndex,page] of pages.entries()){
  if(label==='inline'&&page!=='')continue;
  const out=path.join(report,label,mode,'page-'+pageIndex);await fs.mkdir(out,{recursive:true});
  const url='http://127.0.0.1:4173'+prefix+page.split('/').map(encodeURIComponent).join('/');
  if(process.env.LH_RENDER_PROBE==='true'&&page===''){try{probes.push({label,mode,page,...await probe(url,mode,path.join(out,'screenshots'))});}catch(e){probes.push({label,mode,page,error:String(e)});}}
  if(inlineEnabled&&page===''&&label!=='before'){try{const capture=await captureInline(url,mode,report,label);try{fontReport.captures.push(analyzeCapture(capture,mode,label));}catch(e){fontReport.errors.push(mode+' '+label+': '+String(e));}if(label==='after'){captures.set(mode,capture);const repeat=await captureInline(url,mode,report,'after-repeat');inlineReport.repeatability.push({mode,...await compareInline(capture,repeat)});}else {inlineReport.comparisons.push({mode,...await compareInline(captures.get(mode),capture)});const stress=await captureInline(url,mode,report,'stress',{delay:5000});const comparison=await compareInline(captures.get(mode),stress);inlineReport.stress.push({mode,delay:5000,delayed:stress.delayed,csp:stress.csp,pass:comparison.pass&&stress.delayed>0&&comparison.foucWindow>0,foucWindow:comparison.foucWindow,stages:comparison.stages,issues:comparison.issues});inlineReport.noJS.push(await noJSFallback(url,mode));}inlineReport.criticalPath.push({label,mode,csp:capture.csp,sliderInitialized:capture.deferStates.find(x=>x.slider)?.time,firstApplied:capture.deferStates.find(x=>x.applied)?.time,navigation:capture.navigation,resources:capture.resources.filter(x=>/\.(css|js)(\?|$)/i.test(x.url)).sort((a,b)=>b.end-a.end).slice(0,40)});}catch(e){inlineReport.errors.push(mode+' '+label+': '+String(e));}}
  for(let i=1;i<=runs;i++){try{
   served.clear();
   const file=path.join(out,'run-'+i);
   await new Promise((resolve,reject)=>{
    const child=spawn('npx',['--yes','--package=lighthouse@12.6.0','lighthouse',url,...(mode==='desktop'?['--preset=desktop']:[]),'--output=json','--output=html','--output-path='+file,'--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage','--quiet'],{stdio:'inherit'});
    child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Lighthouse exit '+code)));
   });
   const lhr=JSON.parse(await fs.readFile(file+'.report.json','utf8'));
   if(lhr.runtimeError)throw Error(lhr.runtimeError.message);
   const verification=verifySources(lhr,served);
   const valid=!verification.liveSite.length&&!verification.missing.length&&!verification.unverified.length;
   isolation.push({label,mode,page,run:i,valid,...verification});
   const row={label,mode,page,run:i};
   for(const k of ['performance','seo','accessibility','best-practices'])row[k]=lhr.categories[k]?.score==null?null:lhr.categories[k].score*100;
   for(const k of ['largest-contentful-paint','first-contentful-paint','cumulative-layout-shift','total-blocking-time','speed-index'])row[k]=lhr.audits[k]?.numericValue??null;
   rawRows.push({...row,valid});
   diagnostics.push({label,mode,page,run:i,valid,...diagnose(lhr)});
   if(!valid)throw Error('Resource isolation failed: '+JSON.stringify({liveSite:verification.liveSite,missing:verification.missing,unverified:verification.unverified}));
   rows.push(row);
  }catch(e){failures.push({label,mode,page,run:i,error:String(e)});console.warn('Lighthouse run failed',label,mode,page,i,String(e));}}
  }
 }finally{await new Promise(resolve=>server.close(resolve));if(label==='inline')await fs.rm(prepared.root,{recursive:true,force:true});}
}
const median=a=>{const b=a.filter(Number.isFinite).sort((x,y)=>x-y);return b.length?(b[Math.floor((b.length-1)/2)]+b[Math.floor(b.length/2)])/2:null};
const keys=['performance','seo','accessibility','best-practices','largest-contentful-paint','first-contentful-paint','cumulative-layout-shift','total-blocking-time','speed-index'];
const renderSafety=[];
for(const mode of [...new Set(modes)])for(const page of pages){
 const groups=['before','after'].map(label=>rows.filter(r=>r.label===label&&r.mode===mode&&r.page===page));
 const cls=groups.map(g=>median(g.map(r=>r['cumulative-layout-shift'])));
 const phases=['before','after'].map(label=>{
  const g=diagnostics.filter(d=>d.valid&&d.label===label&&d.mode===mode&&d.page===page);
  const values={};for(const d of g){const items=d.audits['largest-contentful-paint-element']?.details?.items||[];for(const t of items)for(const v of t.items||[])if(v.phase&&Number.isFinite(v.timing))(values[v.phase]??=[]).push(v.timing);}
  return Object.fromEntries(Object.entries(values).map(([k,v])=>[k,median(v)]));
 });
 const complete=groups.every(g=>g.length===runs&&g.every(r=>Number.isFinite(r['cumulative-layout-shift'])));
 const pass=complete&&cls[1]<=0.1&&cls[1]-cls[0]<=0.02;
 renderSafety.push({mode,page,cls,phases,complete,pass});
}
for(const mode of [...new Set(modes)]){if(!inlineEnabled)break;const a=rows.filter(r=>r.label==='after'&&r.mode===mode&&r.page===''),b=rows.filter(r=>r.label==='inline'&&r.mode===mode&&r.page==='');const pa=probes.find(p=>p.label==='after'&&p.mode===mode),pb=probes.find(p=>p.label==='inline'&&p.mode===mode);const cls=[a,b].map(g=>median(g.map(r=>r['cumulative-layout-shift'])));const complete=a.length===runs&&b.length===runs&&cls.every(Number.isFinite);const probePass=[pa,pb].every(p=>p&&!p.error&&p.samples?.length&&Number.isFinite(p.cls))&&pb.cls<=0.1&&pb.cls-pa.cls<=0.02; (inlineReport.safety??=[]).push({mode,complete,cls,probePass,probeCls:[pa?.cls,pb?.cls],pass:complete&&cls[1]<=0.1&&cls[1]-cls[0]<=0.02&&probePass,metrics:Object.fromEntries(keys.map(k=>[k,[a,b].map(g=>median(g.map(r=>r[k])))]))});}
inlineReport.distIntegrity={before:distBefore,after:inlineEnabled?await distHash():null};
inlineReport.distIntegrity.pass=inlineEnabled&&inlineReport.distIntegrity.before===inlineReport.distIntegrity.after;
inlineReport.renderBlocking=diagnostics.filter(d=>d.valid&&['after','inline'].includes(d.label)).map(d=>({label:d.label,mode:d.mode,run:d.run,audits:Object.fromEntries(['render-blocking-resources','render-blocking-insight'].map(id=>{const a=d.audits?.[id];return [id,a?{numericValue:a.numericValue,displayValue:a.displayValue,targetListed:JSON.stringify(a.details??{}).includes('font-awesome-6-brands-layer.min.css')}:null];}))}));
inlineReport.pass=isolation.filter(r=>r.label!=='inline'&&r.valid).length===12&&inlineReport.repeatability.length===2&&inlineReport.repeatability.every(x=>x.pass)&&isolation.filter(r=>r.label==='inline'&&r.valid).length===runs*modes.length&&inlineReport.distIntegrity.pass&&inlineEnabled&&!inlineReport.errors.length&&inlineReport.comparisons.length===2&&inlineReport.comparisons.every(x=>x.pass)&&inlineReport.safety?.length===2&&inlineReport.safety.every(x=>x.pass);
inlineReport.benefit=(inlineReport.safety||[]).map(x=>{const improvement=k=>{const [a,b]=x.metrics[k];return a>0&&Number.isFinite(b)?(a-b)/a:null;};const fcp=improvement('first-contentful-paint'),lcp=improvement('largest-contentful-paint');return {mode:x.mode,fcp,lcp,pass:Number.isFinite(fcp)&&Number.isFinite(lcp)&&Math.max(fcp,lcp)>=0.05&&Math.min(fcp,lcp)>=-0.02};});
inlineReport.renderBlockingPass=['after','inline'].every(label=>inlineReport.renderBlocking.filter(x=>x.label===label).length===6&&inlineReport.renderBlocking.filter(x=>x.label===label).every(x=>Object.values(x.audits).every(a=>a&&a.targetListed===(label==='after'))));
inlineReport.recommendationEligible=inlineReport.pass&&inlineReport.renderBlockingPass&&inlineReport.benefit.length===2&&inlineReport.benefit.every(x=>x.pass)&&inlineReport.stress.length===2&&inlineReport.stress.every(x=>x.pass)&&inlineReport.noJS.length===2&&inlineReport.noJS.every(x=>x.pass);
await fs.writeFile(path.join(report,'critical-path.json'),JSON.stringify({rankingPolicy:'latest CSS/JS response end; correlation only',paths:inlineReport.criticalPath,benefit:inlineReport.benefit,stress:inlineReport.stress,noJS:inlineReport.noJS},null,2));
await fs.writeFile(path.join(report,'inline-safety.json'),JSON.stringify(inlineReport,null,2));
await fs.writeFile(path.join(report,'defer-safety.json'),JSON.stringify(inlineReport,null,2));
const lines=['## Lighthouse V1.7.4 — isolated render diagnostics',''];
for(const mode of [...new Set(modes)])for(const page of pages){
 lines.push('### '+mode+' / '+(page||'homepage'),'','| Metric | Before median | After median |','|---|---:|---:|');
 for(const k of keys){const vals=['before','after'].map(l=>median(rows.filter(r=>r.label===l&&r.mode===mode&&r.page===page).map(r=>r[k])));lines.push('| '+k+' | '+vals.map(v=>v===null?'N/A':v.toFixed(2)).join(' | ')+' |');}
 for(const label of ['before','after']){
 const group=diagnostics.filter(d=>d.valid&&d.label===label&&d.mode===mode&&d.page===page);
 lines.push('',label+': '+group.length+'/'+runs+' successful runs');
 const sorted=rows.filter(r=>r.label===label&&r.mode===mode&&r.page===page).sort((a,b)=>a['largest-contentful-paint']-b['largest-contentful-paint']);
 const rep=group.find(d=>d.run===sorted[Math.floor(sorted.length/2)]?.run);
 if(rep){for(const id of auditIds){const a=rep.audits[id];if(!a||id==='network-requests')continue;lines.push('- '+id+': '+(a.displayValue||'see JSON'));if(['largest-contentful-paint-element','lcp-breakdown-insight','lcp-discovery-insight','render-blocking-resources','render-blocking-insight','unused-css-rules','unused-javascript'].includes(id)){const detail=JSON.stringify(a.details??{});lines.push('  - '+detail.slice(0,1800).replace(/[\r\n]/g,' '));}}const req=rep.audits['network-requests']?.details?.items||[];lines.push('- Network requests: '+req.length);for(const r of [...req].sort((a,b)=>(b.transferSize||0)-(a.transferSize||0)).slice(0,5))lines.push('  - '+r.transferSize+' bytes '+r.url);}
 }
}
lines.push('','### Resource isolation','- Verified runs: '+isolation.filter(r=>r.valid&&r.label!=='inline').length+'/'+(pages.length*new Set(modes).size*runs*2),'- Live site requests: '+isolation.reduce((n,r)=>n+r.liveSite.length,0),'- Missing local requests: '+isolation.reduce((n,r)=>n+r.missing.length,0),'- Mocked RUM requests: '+isolation.reduce((n,r)=>n+r.mocked.length,0),'- External requests: '+isolation.reduce((n,r)=>n+r.external,0),'- Failed runs: '+failures.length,'Local HTTP lab; third-party requests remain live. Only verified runs enter medians. Missing audits are not zero findings. Unused code is navigation-only, not safe deletion advice.');
lines.push('','### Render safety',...renderSafety.map(r=>'- '+r.mode+' / '+(r.page||'homepage')+': '+JSON.stringify(r)));
const probeStatus=probeAvailability==='ready'?(probes.length===0?'no-samples':probes.every(p=>!p.error&&p.samples?.length)?'completed':'incomplete'):probeAvailability;
lines.push('','### Render probe timeline');
for(const p of probes){const samples=p.samples||[];lines.push('- '+JSON.stringify({label:p.label,mode:p.mode,error:p.error,throttled:p.throttled,settings:p.settings,firstInitialized:samples.find(s=>s.initialized)?.time,firstVisible:samples.find(s=>s.visible)?.time,firstNotLazy:samples.find(s=>!s.lazy)?.time,preInitHeight:samples.find(s=>!s.initialized)?.height,postInitHeight:samples.find(s=>s.initialized)?.height,lcp:p.lcp,slideChanges:p.slideChanges,shifts:p.shifts}));}
const probeSafety=modes.map(mode=>{const b=probes.find(p=>p.mode===mode&&p.label==='before'),a=probes.find(p=>p.mode===mode&&p.label==='after');const complete=[b,a].every(p=>p&&!p.error&&p.samples?.length&&Number.isFinite(p.cls));return {mode,complete,before:b?.cls,after:a?.cls,pass:!!complete&&a.cls<=0.1&&a.cls-b.cls<=0.02};});
lines.push('','### Probe CLS safety',...probeSafety.map(p=>JSON.stringify(p)));
for(const p of probes){const urls=new Set((p.lcp||[]).map(e=>e.url).filter(Boolean));lines.push('- Dependency summary: '+JSON.stringify({label:p.label,mode:p.mode,events:p.events,cls:p.cls,resources:p.resources?.filter(r=>urls.has(r.name)),duplicates:p.duplicates?.filter(r=>urls.has(r.url)),longTasks:p.longTasks?.length,geometry:p.geometry?.length,styleDiffs:p.styleDiffs?.length,backgrounds:p.backgrounds?.filter(r=>r.image!=='none').slice(0,30),screenshots:p.screenshots,observerErrors:p.observerErrors}));}
try{const extraction=await exportCandidates(probes,report,base,rewriteText);lines.push('','### Critical CSS extraction',JSON.stringify(extraction));}catch(e){lines.push('Critical CSS extraction error: '+String(e));}
const cssAudits=probes.map(p=>({label:p.label,mode:p.mode,error:p.auditError||p.error,audit:p.criticalCss}));
await fs.writeFile(path.join(report,'critical-css-audit.json'),JSON.stringify(cssAudits,null,2));
lines.push('','### Critical CSS audit');
for(const p of cssAudits)lines.push(JSON.stringify({label:p.label,mode:p.mode,error:p.error,stylesheets:p.audit?.stylesheets.map(s=>({url:s.url,characters:s.characters,usedCharacters:s.usedCharacters})),snapshots:p.audit?.snapshots.map(s=>({label:s.label,time:s.time,totalVisible:s.totalVisible,matched:s.matched.length})),fonts:p.audit?.dependencies.fonts,errors:p.audit?.errors}));
await fs.writeFile(path.join(report,'probe-safety.json'),JSON.stringify(probeSafety,null,2));
fontReport.distIntegrity=inlineReport.distIntegrity;
fontReport.probeSafety=probeSafety;
fontReport.lighthouse={verified:isolation.filter(x=>x.valid).length,expected:18};
fontReport.complete=inlineEnabled&&fontReport.captures.length===4&&!!fontReport.inventory&&!fontReport.errors.length&&!fontReport.inventory.errors.length&&fontReport.distIntegrity.pass&&fontReport.lighthouse.verified===18&&probeSafety.every(x=>x.pass)&&inlineReport.safety?.length===2&&inlineReport.safety.every(x=>x.pass);
await fs.writeFile(path.join(report,'font-optimization.json'),JSON.stringify(fontReport,null,2));
await fs.writeFile(path.join(report,'javascript-critical-path.json'),JSON.stringify({readOnly:true,paths:fontReport.captures.map(x=>({mode:x.mode,label:x.label,...x.javascript}))},null,2));
lines.push('','### Font optimization audit',JSON.stringify({complete:fontReport.complete,errors:fontReport.errors,inventory:fontReport.inventory&&{files:fontReport.inventory.files.length,faces:fontReport.inventory.faces.length,parseErrors:fontReport.inventory.errors,duplicateFiles:fontReport.inventory.duplicateFiles.length,duplicateDeclarations:fontReport.inventory.duplicateDeclarations.length,nonWoff2:fontReport.inventory.nonWoff2.length},captures:fontReport.captures.map(x=>({mode:x.mode,label:x.label,visible:x.usage.length,weights:x.weights,loaded:x.snapshot.loaded.filter(f=>f.status==='loaded'),inaccessible:x.snapshot.inaccessible,fontRequests:x.fontRequests,google:x.google,iconProtected:x.iconProtected.length,shifts:x.clsRisk.shifts.length,sliderInitialized:x.javascript.sliderInitialized,js:x.javascript.requests.slice(0,12)}))}));
if(process.env.LH_ENFORCE_CLS==='true'&&experiment.probeRequested&&probeSafety.some(p=>!p.pass)){console.error('Probe CLS safety gate failed');process.exitCode=1;}
lines.push('','### Inline isolation',JSON.stringify({verified:isolation.filter(r=>r.label==='inline'&&r.valid).length,total:isolation.filter(r=>r.label==='inline').length}));
lines.push('','### Inline safety',JSON.stringify({...inlineReport,repeatability:inlineReport.repeatability.map(({baselineResources,variantResources,frameStates,...x})=>x),comparisons:inlineReport.comparisons.map(({baselineResources,variantResources,frameStates,...x})=>x)}));
lines.push('','### Experiment identity',JSON.stringify(experiment),'- Render Probe: '+probeStatus);
await fs.writeFile(path.join(report,'experiment.json'),JSON.stringify({...experiment,probeStatus},null,2));
await fs.writeFile(path.join(report,'render-probe.json'),JSON.stringify(probes,null,2));
await fs.writeFile(path.join(report,'render-safety.json'),JSON.stringify(renderSafety,null,2));
if(process.env.LH_ENFORCE_CLS==='true'&&renderSafety.some(r=>!r.pass)){console.error('CLS safety gate failed');process.exitCode=1;}
await fs.writeFile(path.join(report,'resource-isolation.json'),JSON.stringify(isolation,null,2));
await fs.writeFile(path.join(report,'summary.json'),JSON.stringify({experiment,probeStatus,rows,rawRows,failures,pages,modes},null,2));
await fs.writeFile(path.join(report,'diagnostics.json'),JSON.stringify(diagnostics,null,2));
await fs.writeFile(path.join(report,'summary.md'),lines.join('\n'));
if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,lines.join('\n').slice(0,150000)+'\n');
console.log(lines.join('\n'));
if(failures.length)process.exitCode=1;
