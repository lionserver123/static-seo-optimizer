import {browserFontSnapshot} from './font-audit.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {load} from 'cheerio';
import postcss from 'postcss';
import sharp from 'sharp';
import {chromium} from 'playwright';
const hash=s=>createHash('sha256').update(s).digest('hex');
const allow=new Set(['font-awesome-6-layer.min.css','font-awesome-6-brands-layer.min.css','swiper-layer.min.css']);
export async function distHash(root='dist'){
 const h=createHash('sha256');
 async function walk(dir){for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const p=path.join(dir,e.name);if(e.isDirectory())await walk(p);else if(e.isFile())h.update(JSON.stringify([path.relative(root,p),hash(await fs.readFile(p))]));else throw Error('Unsupported dist entry '+p);}}
 await walk(root);return h.digest('hex');
}
const linksOf=html=>load(html)('link').toArray().filter(e=>(e.attribs.rel||'').split(/\s+/).includes('stylesheet')).map(e=>Object.entries(e.attribs).sort());
export function classifyResource(url,origin,type,error=''){
 let u;try{u=new URL(url);}catch{return {kind:'unknown',key:url};}
 const gtm=u.protocol==='https:'&&u.hostname==='www.googletagmanager.com'&&u.pathname==='/a';
 const beacon=u.protocol==='https:'&&['www.google-analytics.com','region1.google-analytics.com'].includes(u.hostname)&&u.pathname==='/g/collect'&&['fetch','xhr','ping','beacon'].includes(type);
 return {kind:beacon?'analytics':u.origin===origin?'local':'external',key:beacon||gtm?u.origin+u.pathname:u.href,ignored:beacon&&error==='net::ERR_ABORTED'};
}
export async function prepareInline(extraction,report,base,rewrite){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'seo-inline-'));
 try{
 await fs.cp('dist',root,{recursive:true});
 const file=path.join(root,'index.html'),original=await fs.readFile(file,'utf8');
 const $=load(original,{sourceCodeLocationInfo:true});
 const edits=[],eligible=[],rejected=[];let bytes=0;
 for(const name of allow){
 const candidates=extraction.combined.filter(x=>x.url&&path.posix.basename(new URL(x.url).pathname)===name);
 if(candidates.length!==1){rejected.push({name,reason:'missing or ambiguous union'});continue;}
 const x=candidates[0],sheets=extraction.sheets.filter(s=>s.url===x.url);
 if(!['mobile','desktop'].every(m=>x.modes.includes(m)&&sheets.some(s=>s.mode===m&&s.source?.pass&&!s.error&&!s.risks?.length&&s.selectedLeafCount>0))||x.risks.length||x.urlValidation.issues.length){rejected.push({name,reason:'eligibility gate'});continue;}
 const links=$('head link[rel="stylesheet"]').toArray().filter(e=>{try{return new URL(rewrite($(e).attr('href')), 'http://127.0.0.1:4173'+base.pathname).href===x.url;}catch{return false;}});
 if(links.length!==1){rejected.push({name,reason:'ambiguous stylesheet link'});continue;}
 const e=links[0],at=e.sourceCodeLocation?.startOffset;
 if(!Number.isInteger(at)||e.attribs.media&&e.attribs.media!=='all'||e.attribs.disabled!==undefined||e.attribs.integrity||e.attribs.title||e.attribs.onload){rejected.push({name,reason:'unsupported link attributes'});continue;}
 const css=await fs.readFile(path.join(report,'critical-css',x.file),'utf8');
 const rel=decodeURIComponent(new URL(x.url).pathname.slice(base.pathname.replace(/\/$/,'').length+1));
 const source=rewrite(await fs.readFile(path.join('dist',rel),'utf8'));
 if(hash(source)!==x.hash||Buffer.byteLength(css)!==x.bytes||/<\/style/i.test(css)){rejected.push({name,reason:'source or candidate mismatch'});continue;}
 const layers=t=>{const a=[];postcss.parse(t).walkAtRules('layer',r=>a.push(r.params));return a;};
 const origLayers=layers(source),candidateLayers=layers(css);
 // Require one identical named outer layer; no nested or anonymous layers.
 if(origLayers.length!==1||candidateLayers.length!==1||!origLayers[0]||origLayers[0]!==candidateLayers[0]||!/^[\w.-]+$/.test(origLayers[0])){rejected.push({name,reason:'layer order not provable'});continue;}
 const markup='<style data-seo-inline="'+name+'">'+css+'</style>';
 if(bytes+Buffer.byteLength(markup)>16384){rejected.push({name,reason:'byte budget'});continue;}
 bytes+=Buffer.byteLength(markup);edits.push({at,markup});eligible.push({name,bytes:Buffer.byteLength(css),layer:origLayers[0],hash:hash(css)});
 }
 if(!eligible.length)throw Error('No eligible inline candidates: '+JSON.stringify(rejected));
 let html=original; // Defer-only: no critical CSS inserted; eligibility still audited.
 const stylesheetPreservation=JSON.stringify(linksOf(original))===JSON.stringify(linksOf(html));
 if(!stylesheetPreservation)throw Error('Original stylesheet preservation failed');
 const target='font-awesome-6-brands-layer.min.css';
 if(eligible.length!==3||!eligible.some(x=>x.name===target))throw Error('Defer requires all three eligible inline candidates');
 const doc=load(html,{sourceCodeLocationInfo:true});
 if(doc('meta[http-equiv]').toArray().some(e=>/content-security-policy/i.test(e.attribs['http-equiv'])))throw Error('CSP meta: defer not eligible');
 const matches=doc('head link[rel="stylesheet"]').toArray().filter(e=>{try{return path.posix.basename(new URL(rewrite(e.attribs.href),'http://127.0.0.1:4173'+base.pathname).pathname)===target;}catch{return false;}});
 if(matches.length!==1)throw Error('Defer target not unique');
 const e=matches[0],loc=e.sourceCodeLocation;
 if(!loc||Object.keys(e.attribs).some(k=>!['rel','href','id','media','type','crossorigin','referrerpolicy','fetchpriority'].includes(k)))throw Error('Unsupported defer attributes');
 const originalLink=html.slice(loc.startOffset,loc.endOffset);
 const rel=loc.attrs.rel;const preload=html.slice(loc.startOffset,rel.startOffset)+'rel="preload" as="style" data-seo-defer="brands" onload="this.onload=null;this.rel=\'stylesheet\'"'+html.slice(rel.endOffset,loc.endOffset);
 const fallback=originalLink.replace(/\s+id\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i,'');
 html=html.slice(0,loc.startOffset)+preload+'<noscript>'+fallback+'</noscript>'+html.slice(loc.endOffset);
 const defer={target,originalLink,preload,noscript:true,cspMetaAbsent:true,layer:eligible.find(x=>x.name===target).layer,originalStylesheetPreservation:stylesheetPreservation};
 await fs.writeFile(file,html);
 return {root,eligible,rejected,bytes:0,candidateBytes:bytes,stylesheetPreservation,defer,originalHash:hash(original),variantHash:hash(html),deploymentEligible:false};
 }catch(e){await fs.rm(root,{recursive:true,force:true});throw e;}
}
export async function captureInline(url,mode,report,label,options={}){
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 try{
 const page=await browser.newPage({viewport:mode==='mobile'?{width:390,height:844}:{width:1350,height:940},deviceScaleFactor:1,isMobile:mode==='mobile',javaScriptEnabled:!options.noJS});
 const errors=[],requests=[],stages=[];let delayed=0; if(options.delay)await page.route('**/*',async route=>{if(new URL(route.request().url()).pathname.endsWith('/font-awesome-6-brands-layer.min.css')){delayed++;await new Promise(r=>setTimeout(r,options.delay));}await route.continue();});const origin=new URL(url).origin;
 page.on('pageerror',e=>errors.push({kind:'script',key:String(e)}));
 page.on('requestfailed',r=>{const error=r.failure()?.errorText;errors.push({...classifyResource(r.url(),origin,r.resourceType(),error),error});});
 page.on('response',r=>requests.push({...classifyResource(r.url(),origin,r.request().resourceType()),status:r.status()}));
 await page.addInitScript(()=>{window.__inlineEvents={};window.__deferStates=[];const sample=()=>{const e=document.querySelector('link[data-seo-defer]');const s=document.querySelector('main .splide');window.__deferStates.push({time:performance.now(),rel:e?.rel||null,applied:!!e?.sheet,fonts:document.fonts.status,slider:s?.classList.contains('is-initialized')||false,active:s?.querySelector('.is-active')?.id||null});if(window.__deferStates.length<3000)requestAnimationFrame(sample);};requestAnimationFrame(sample);document.addEventListener('DOMContentLoaded',()=>window.__inlineEvents.domcontentloaded=performance.now(),{once:true});window.addEventListener('load',()=>window.__inlineEvents.load=performance.now(),{once:true});});
 await page.addInitScript(()=>{window.__fontShifts=[];window.__fontEvents=[];window.__fontLongTasks=[];for(const [type,key] of [['layout-shift','__fontShifts'],['longtask','__fontLongTasks']])try{new PerformanceObserver(list=>{for(const e of list.getEntries())if(window[key].length<1000)window[key].push({time:e.startTime,duration:e.duration,value:e.value,hadRecentInput:e.hadRecentInput,sources:e.sources?.map(s=>({id:s.node?.id||null,tag:s.node?.nodeName||null}))});}).observe({type,buffered:true});}catch{};for(const name of ['loading','loadingdone','loadingerror'])document.fonts.addEventListener(name,e=>window.__fontEvents.push({name,time:performance.now(),faces:[...(e.fontfaces||[])].map(f=>({family:f.family,weight:f.weight,status:f.status}))}));});
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:mode==='mobile'?150:40,downloadThroughput:mode==='mobile'?200000:1250000,uploadThroughput:mode==='mobile'?93750:625000});await cdp.send('Emulation.setCPUThrottlingRate',{rate:mode==='mobile'?4:1});
 const frames=[];let overflow=false;const pending=[];
 cdp.on('Page.screencastFrame',e=>{pending.push(cdp.send('Page.screencastFrameAck',{sessionId:e.sessionId}).catch(()=>{}));if(frames.length>=600){overflow=true;return;}if(Number.isFinite(e.metadata.timestamp))frames.push({epoch:e.metadata.timestamp*1000,data:e.data});});
 await cdp.send('Page.startScreencast',{format:'png',everyNthFrame:1});
 const response=await page.goto(url,{waitUntil:'load',timeout:90000});const headers=await response.allHeaders();const csp={enforced:headers['content-security-policy']||null,reportOnly:headers['content-security-policy-report-only']||null,scope:'local lab only'};
 await page.waitForFunction(()=>performance.getEntriesByName('first-contentful-paint').length>0,null,{timeout:45000});
 await page.waitForTimeout(700);
 async function stage(name){const data=await page.evaluate(()=>({time:performance.now(),ready:document.readyState,origin:performance.timeOrigin,events:{...window.__inlineEvents,'first-contentful-paint':performance.getEntriesByName('first-contentful-paint')[0]?.startTime},slides:[...document.querySelectorAll('.splide,.swiper')].map(e=>({id:e.id,active:e.querySelector('.is-active,.swiper-slide-active')?.id||null}))}));const file=path.join(report,'inline-'+label+'-'+mode+'-'+name+'.png');const target=data.events[name];if(name==='settled'){const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await fs.writeFile(file,Buffer.from(shot.data,'base64'));stages.push({...data,name,file,valid:true});return;}
 const frame=frames.filter(f=>f.epoch>=data.origin+target&&f.epoch<=data.origin+target+250).sort((a,b)=>a.epoch-b.epoch)[0];const valid=!!frame&&!overflow&&Number.isFinite(target);if(frame)await fs.writeFile(file,Buffer.from(frame.data,'base64'));stages.push({name,file:frame?file:null,time:frame?frame.epoch-data.origin:null,eventTime:target,lag:frame?frame.epoch-data.origin-target:null,valid,frameCount:frames.length,overflow});}
 for(const name of ['first-contentful-paint','domcontentloaded','load'])await stage(name);
 await cdp.send('Page.stopScreencast');await Promise.all(pending);
 await page.evaluate(async()=>{await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,5000))]);for(const e of document.querySelectorAll('.splide,.swiper')){const s=e.splide||e.swiper;try{if(e.swiper){s.autoplay?.stop();s.slideToLoop?.(0,0,false);}else if(s){s.Components?.Autoplay?.pause();s.go(0);}}catch{}}});
 await page.waitForTimeout(1500);await stage('settled');
 const data=await page.evaluate(()=>{
 const nodes=[];for(const e of document.querySelectorAll('body *')){const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(r.width<=0||r.height<=0||r.bottom<=0||r.right<=0||r.top>=innerHeight||r.left>=innerWidth||s.visibility==='hidden'||s.display==='none')continue;
 const key=e.id?'#'+e.id:[...function*(n){while(n&&n!==document.body){yield n.tagName+':'+Array.prototype.indexOf.call(n.parentElement.children,n);n=n.parentElement;}}(e)].reverse().join('/');
 const props=['display','position','visibility','opacity','color','backgroundColor','backgroundImage','fontFamily','fontSize','fontWeight','lineHeight','transform'];
 const pseudo=['::before','::after'].map(p=>{const t=getComputedStyle(e,p);return [t.content,t.fontFamily,t.fontWeight,t.display];});
 nodes.push({key,rect:[r.x,r.y,r.width,r.height],style:props.map(p=>s[p]),pseudo});}
 return {deferStates:window.__deferStates,deferLinks:[...document.querySelectorAll('link[data-seo-defer]')].map(e=>({href:e.href,rel:e.rel,applied:!!e.sheet})),nodes,fonts:[...document.fonts].map(f=>[f.family,f.status,f.weight,f.style]),fontStatus:document.fonts.status,resources:performance.getEntriesByType('resource').map(r=>({url:r.name,start:r.startTime,end:r.responseEnd,bytes:r.transferSize,status:r.responseStatus,type:r.initiatorType})),navigation:performance.getEntriesByType('navigation')[0]?.toJSON()};
 });
 data.fontAudit=await page.evaluate(browserFontSnapshot);Object.assign(data,await page.evaluate(()=>({fontShifts:window.__fontShifts,fontEvents:window.__fontEvents,fontLongTasks:window.__fontLongTasks}))); 
 const file=path.join(report,'inline-'+label+'-'+mode+'.png');await page.screenshot({path:file,animations:'disabled',timeout:10000});return {...data,file,errors,requests,stages,csp,delayed,expectedDefer:label==='inline'||label==='stress'};
 }finally{await browser.close();}
}
async function pixelDiff(a,b){
 const x=await sharp(a).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true}),y=await sharp(b).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
 if(x.info.width!==y.info.width||x.info.height!==y.info.height||x.data.length!==y.data.length)return 1;
 let changed=0;const mask=Buffer.alloc(x.data.length);for(let i=0;i<x.data.length;i+=3)if(Math.max(...[0,1,2].map(j=>Math.abs(x.data[i+j]-y.data[i+j])))>16){changed++;mask[i]=255;}
 await sharp(mask,{raw:{width:x.info.width,height:x.info.height,channels:3}}).png().toFile(b.replace(/\.png$/,'-diff-'+path.basename(a)));
 return changed/(x.info.width*x.info.height);
}
export async function compareInline(a,b){
 const issues=[];const map=new Map(b.nodes.map(n=>[n.key,n]));const geometryDetails=[];let geometry=0,styles=0,icons=0,missing=0;
 for(const n of a.nodes){const m=map.get(n.key);if(!m){missing++;continue;}if(n.rect.some((v,i)=>Math.abs(v-m.rect[i])>1)){geometry++;geometryDetails.push({key:n.key,before:n.rect,after:m.rect,delta:n.rect.map((v,i)=>m.rect[i]-v)});}if(JSON.stringify(n.style)!==JSON.stringify(m.style))styles++;if(JSON.stringify(n.pseudo)!==JSON.stringify(m.pseudo))icons++;}
 const extra=b.nodes.filter(n=>!a.nodes.some(m=>m.key===n.key)).length;
 const x=await sharp(a.file).removeAlpha().raw().toBuffer({resolveWithObject:true}),y=await sharp(b.file).removeAlpha().raw().toBuffer({resolveWithObject:true});
 let pixelRatio=1;if(x.info.width===y.info.width&&x.info.height===y.info.height&&x.data.length===y.data.length){let changed=0;for(let i=0;i<x.data.length;i+=3)if(Math.max(...[0,1,2].map(j=>Math.abs(x.data[i+j]-y.data[i+j])))>16)changed++;pixelRatio=changed/(x.info.width*x.info.height);}
 const origin=new URL(a.navigation.name).origin;
 const normalize=r=>classifyResource(r.url,origin,r.type||'other').key;
 const urls=new Set(a.resources.map(normalize)),newResources=b.resources.filter(r=>!urls.has(normalize(r)));
 const bad=b.requests.filter(r=>r.status>=400&&r.kind!=='analytics');
 const baselineErrors=a.errors.filter(e=>!e.ignored),variantErrors=b.errors.filter(e=>!e.ignored);
 const newErrors=variantErrors.filter(e=>!baselineErrors.some(x=>x.key===e.key&&x.error===e.error));
 const localMissing=a.requests.filter(r=>r.kind==='local'&&r.status>=200&&r.status<400&&!b.requests.some(x=>x.key===r.key&&x.status>=200&&x.status<400));
 const fontKey=f=>JSON.stringify([f[0],f[2],f[3]]);
 const fontPass=a.fontStatus==='loaded'&&b.fontStatus==='loaded'&&!b.fonts.some(f=>f[1]==='error')&&a.fonts.filter(f=>f[1]==='loaded').every(f=>b.fonts.some(g=>fontKey(g)===fontKey(f)&&g[1]==='loaded'));
 const stages=[];for(const s of a.stages){const t=b.stages.find(x=>x.name===s.name);const stateAt=(capture,stage)=>capture.deferStates?.filter(x=>x.time<=stage.time).at(-1);const sa=stateAt(a,s),sb=t&&stateAt(b,t);const aligned=!!sa&&!!sb&&sa.slider===sb.slider&&sa.active===sb.active&&sa.fonts===sb.fonts;const valid=!!t&&s.valid&&t.valid&&!!s.file&&!!t.file;const ratio=valid?await pixelDiff(s.file,t.file):null;stages.push({name:s.name,pixelRatio:ratio,baselineTime:s.time,variantTime:t?.time,baselineReady:s.ready,variantReady:t?.ready,baselineSlides:s.slides,variantSlides:t?.slides,captureValid:valid,stateAligned:aligned,baselineState:sa,variantState:sb,baselineLag:s.lag,variantLag:t?.lag,pass:valid&&aligned&&ratio<=0.01});}
 const visualPass=!!a.nodes.length&&!missing&&!extra&&!geometry&&!styles&&!icons&&pixelRatio<=0.01&&stages.length===4&&stages.every(s=>s.pass)&&fontPass;
 const existingExternal=variantErrors.filter(e=>e.kind==='external'&&baselineErrors.some(x=>x.key===e.key&&x.error===e.error));
 const networkPass=!bad.length&&!newErrors.length&&!localMissing.length&&!baselineErrors.some(e=>e.kind!=='external')&&!variantErrors.some(e=>e.kind!=='external');
 const deferLinks=b.deferLinks||[];const deferPass=(!b.expectedDefer&&!deferLinks.length)||deferLinks.length===1&&deferLinks[0].rel==='stylesheet'&&deferLinks[0].applied&&b.requests.some(r=>r.key===deferLinks[0].href&&r.status>=200&&r.status<400);
 const states=b.deferStates||[];const firstApplied=states.find(s=>s.applied);const fcp=b.stages.find(s=>s.name==='first-contentful-paint')?.eventTime;const foucWindow=Number.isFinite(fcp)&&firstApplied?Math.max(0,firstApplied.time-fcp):null;
 const captureComplete=stages.length===4&&stages.every(s=>s.captureValid);
 if(!visualPass)issues.push('visual or font comparison failed');if(!networkPass)issues.push('resource integrity failed');
 return {pass:visualPass&&networkPass&&deferPass,deferPass,deferLinks,firstApplied,foucWindow,frameStates:{baseline:a.deferStates,variant:b.deferStates},visualPass,networkPass,captureComplete,existingExternal,issues,geometry,geometryDetails,styles,icons,missing,extra,pixelRatio,stages,fontPass,localMissing,newResources,bad,newErrors,ignoredAnalytics:[...a.errors,...b.errors].filter(e=>e.ignored),baselineResources:a.resources,variantResources:b.resources,baselineNavigation:a.navigation,variantNavigation:b.navigation,baselineErrors,variantErrors};
}

export async function noJSFallback(url,mode){const browser=await chromium.launch({headless:true,args:['--no-sandbox']});try{const page=await browser.newPage({javaScriptEnabled:false,viewport:mode==='mobile'?{width:390,height:844}:{width:1350,height:940}});const responses=[];page.on('response',r=>{if(new URL(r.url()).pathname.endsWith('/font-awesome-6-brands-layer.min.css'))responses.push(r.status());});const response=await page.goto(url,{waitUntil:'load',timeout:90000});const applied=await page.evaluate(()=>Array.from(document.styleSheets).some(s=>s.href&&new URL(s.href).pathname.endsWith('/font-awesome-6-brands-layer.min.css')));return {mode,applied,responses,csp:(await response.allHeaders())['content-security-policy']||null,pass:applied&&responses.some(s=>s>=200&&s<400)};}finally{await browser.close();}}
