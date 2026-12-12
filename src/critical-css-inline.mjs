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
 let html=original;for(const e of edits.sort((a,b)=>b.at-a.at))html=html.slice(0,e.at)+e.markup+html.slice(e.at);
 await fs.writeFile(file,html);
 return {root,eligible,rejected,bytes,originalHash:hash(original),variantHash:hash(html),deploymentEligible:false};
 }catch(e){await fs.rm(root,{recursive:true,force:true});throw e;}
}
export async function captureInline(url,mode,report,label){
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 try{
 const page=await browser.newPage({viewport:mode==='mobile'?{width:390,height:844}:{width:1350,height:940},deviceScaleFactor:1,isMobile:mode==='mobile'});
 const errors=[];page.on('pageerror',e=>errors.push(String(e)));page.on('requestfailed',r=>errors.push(r.url()+': '+r.failure()?.errorText));
 await page.goto(url,{waitUntil:'load',timeout:45000});await page.evaluate(()=>Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,5000))]));
 const data=await page.evaluate(()=>{
 const nodes=[];for(const e of document.querySelectorAll('body *')){const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(r.width<=0||r.height<=0||r.bottom<=0||r.right<=0||r.top>=innerHeight||r.left>=innerWidth||s.visibility==='hidden'||s.display==='none')continue;
 const key=e.id?'#'+e.id:[...function*(n){while(n&&n!==document.body){yield n.tagName+':'+Array.prototype.indexOf.call(n.parentElement.children,n);n=n.parentElement;}}(e)].reverse().join('/');
 const props=['display','position','visibility','opacity','color','backgroundColor','backgroundImage','fontFamily','fontSize','fontWeight','lineHeight','transform'];
 const pseudo=['::before','::after'].map(p=>{const t=getComputedStyle(e,p);return [t.content,t.fontFamily,t.fontWeight,t.display];});
 nodes.push({key,rect:[r.x,r.y,r.width,r.height],style:props.map(p=>s[p]),pseudo});}
 return {nodes,fonts:[...document.fonts].map(f=>[f.family,f.status]),resources:performance.getEntriesByType('resource').map(r=>({url:r.name,start:r.startTime,end:r.responseEnd,bytes:r.transferSize,status:r.responseStatus})),navigation:performance.getEntriesByType('navigation')[0]?.toJSON()};
 });
 const file=path.join(report,'inline-'+label+'-'+mode+'.png');await page.screenshot({path:file,animations:'disabled',timeout:10000});return {...data,file,errors};
 }finally{await browser.close();}
}
export async function compareInline(a,b){
 const issues=[];const map=new Map(b.nodes.map(n=>[n.key,n]));let geometry=0,styles=0,icons=0,missing=0;
 for(const n of a.nodes){const m=map.get(n.key);if(!m){missing++;continue;}if(n.rect.some((v,i)=>Math.abs(v-m.rect[i])>1))geometry++;if(JSON.stringify(n.style)!==JSON.stringify(m.style))styles++;if(JSON.stringify(n.pseudo)!==JSON.stringify(m.pseudo))icons++;}
 const extra=b.nodes.filter(n=>!a.nodes.some(m=>m.key===n.key)).length;
 const x=await sharp(a.file).removeAlpha().raw().toBuffer({resolveWithObject:true}),y=await sharp(b.file).removeAlpha().raw().toBuffer({resolveWithObject:true});
 let pixelRatio=1;if(x.info.width===y.info.width&&x.info.height===y.info.height&&x.data.length===y.data.length){let changed=0;for(let i=0;i<x.data.length;i+=3)if(Math.max(...[0,1,2].map(j=>Math.abs(x.data[i+j]-y.data[i+j])))>16)changed++;pixelRatio=changed/(x.info.width*x.info.height);}
 const urls=new Set(a.resources.map(r=>r.url)),newResources=b.resources.filter(r=>!urls.has(r.url));const bad=b.resources.filter(r=>r.status>=400);
 if(!a.nodes.length||missing||extra||geometry||styles||icons||pixelRatio>0.01||bad.length||a.errors.length||b.errors.length)issues.push('visual, geometry, style or resource comparison failed');
 return {pass:!issues.length,issues,geometry,styles,icons,missing,extra,pixelRatio,newResources,bad,baselineResources:a.resources,variantResources:b.resources,baselineNavigation:a.navigation,variantNavigation:b.navigation,baselineErrors:a.errors,variantErrors:b.errors};
}
