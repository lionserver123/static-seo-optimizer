import fs from 'node:fs/promises';
import path from 'node:path';
import postcss from 'postcss';
import {createHash} from 'node:crypto';
const fontExt=/\.(woff2?|ttf|otf|eot)$/i;
const icon=/awesome|ionicons|material icons|iconfont|dashicons|\bicons?\b/i;
const clean=s=>String(s||'').trim().replace(/^['"]|['"]$/g,'');
export async function fontInventory(root){
 const faces=[],files=[],errors=[];
 async function walk(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())await walk(p);else if(e.isFile()&&fontExt.test(p)){const b=await fs.readFile(p);files.push({path:path.relative(root,p),bytes:b.length,format:path.extname(p).slice(1),signature:b.subarray(0,4).toString('hex'),sha256:createHash('sha256').update(b).digest('hex')});}else if(e.isFile()&&/\.css$/i.test(p)){try{postcss.parse(await fs.readFile(p,'utf8'),{from:p}).walkAtRules('font-face',n=>{const d={};n.walkDecls(x=>d[x.prop.toLowerCase()]=x.value);faces.push({file:path.relative(root,p),family:clean(d['font-family']),weight:d['font-weight']||'normal',style:d['font-style']||'normal',display:d['font-display']||'auto',unicodeRange:d['unicode-range']||null,src:d.src||null,iconProtected:icon.test(d['font-family']||'')});});}catch(e){errors.push({file:path.relative(root,p),error:String(e)});}}}}
 await walk(root);
 const groups=(items,key)=>{const m=new Map();for(const x of items){const k=key(x);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return [...m.values()].filter(x=>x.length>1);};
 return {files,faces,errors,duplicateFiles:groups(files,x=>x.sha256),duplicateDeclarations:groups(faces,x=>JSON.stringify([x.family,x.weight,x.style,x.display,x.unicodeRange,x.src,x.file.replace(/[^/]+$/,'')])),nonWoff2:files.filter(x=>x.format!=='woff2'),woff2SignatureMismatch:files.filter(x=>x.format.toLowerCase()==='woff2'&&x.signature!=='774f4632'),scope:'external CSS files in dist; inline and remote declarations observed separately in browser where accessible'};
}
export function browserFontSnapshot(){
 const visible=[],faces=[],inaccessible=[],scripts=[],links=[];
 for(const sheet of document.styleSheets){try{const walk=rules=>{for(const r of rules){if(r.type===5){const d=r.style;faces.push({sheet:sheet.href||'inline',family:d.getPropertyValue('font-family'),weight:d.getPropertyValue('font-weight')||'normal',style:d.getPropertyValue('font-style')||'normal',display:d.getPropertyValue('font-display')||'auto',src:d.getPropertyValue('src'),unicodeRange:d.getPropertyValue('unicode-range')});}else if(r.cssRules)walk(r.cssRules);}};walk(sheet.cssRules);}catch(e){inaccessible.push(sheet.href||'inline');}}
 for(const e of document.querySelectorAll('body *')){const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(!r.width||!r.height||r.bottom<=0||r.right<=0||r.top>=innerHeight||r.left>=innerWidth||s.visibility==='hidden'||s.display==='none'||s.opacity==='0')continue;const text=[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).join(' ').slice(0,80);if(text)visible.push({id:e.id||null,tag:e.tagName,family:s.fontFamily,weight:s.fontWeight,style:s.fontStyle,size:s.fontSize,kind:'text'});for(const p of ['::before','::after']){const t=getComputedStyle(e,p);if(t.content!=='none'&&t.content!=='normal'&&t.content!=='""')visible.push({id:e.id||null,tag:e.tagName,family:t.fontFamily,weight:t.fontWeight,style:t.fontStyle,kind:p});}}
 for(const s of document.scripts)scripts.push({src:s.src||null,inline:!s.src,type:s.type||'classic',async:s.async,defer:s.defer,noModule:s.noModule});
 for(const l of document.querySelectorAll('link[rel=preload]'))links.push({href:l.href,as:l.as,crossOrigin:l.crossOrigin,type:l.type});
 return {time:performance.now(),visible,faces,inaccessible,scripts,links,fontStatus:document.fonts.status,loaded:[...document.fonts].map(f=>({family:f.family,weight:f.weight,style:f.style,status:f.status,display:f.display,unicodeRange:f.unicodeRange}))};
}
export function analyzeCapture(c,mode,label){
 const s=c.fontAudit; if(!s)throw Error('Font snapshot unavailable');
 const fontRequests=c.resources.filter(r=>fontExt.test(new URL(r.url).pathname)||r.type==='font');
 const google=c.resources.filter(r=>/^(fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(new URL(r.url).hostname));
 const usage=s.visible.map(x=>({...x,iconProtected:icon.test(x.family)}));
 const candidates=fontRequests.map(r=>({url:r.url,bytes:r.bytes,start:r.start,end:r.end,eligible:false,reason:'Requires verified rendered face-to-URL mapping, CORS and repeated timing evidence; no automatic preload'}));
 const weights=[...new Set(usage.map(x=>x.family+' | '+x.weight))];
 const duplicateRequests=fontRequests.filter((r,i)=>fontRequests.findIndex(x=>x.url===r.url)!==i);
 const fontPreloads=s.links.filter(x=>x.as==='font');
 const fontDisplayCounts={};for(const f of s.faces)fontDisplayCounts[f.display]=(fontDisplayCounts[f.display]||0)+1;
 const js=c.resources.filter(r=>r.type==='script'||/\.m?js$/i.test(new URL(r.url).pathname)).sort((a,b)=>b.end-a.end);
 return {mode,label,scope:'settled viewport computed families, not actual glyph attribution',snapshot:s,usage,weights,fontRequests,duplicateRequests,fontPreloads,fontDisplayCounts,google,preloadCandidates:candidates,iconProtected:usage.filter(x=>x.iconProtected),clsRisk:{shifts:c.fontShifts||[],fontEvents:c.fontEvents||[],causality:'not established'},javascript:{scripts:s.scripts,requests:js,sliderInitialized:c.deferStates.find(x=>x.slider)?.time,navigation:c.navigation,longTasks:c.fontLongTasks||[],dependencyGraphVerified:false}};
}
