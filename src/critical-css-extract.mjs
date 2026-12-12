import postcss from 'postcss';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
const hash=s=>createHash('sha256').update(s).digest('hex');
const offset=(s,l,c)=>{const lines=s.split('\n');if(!Number.isInteger(l)||!Number.isInteger(c)||l<0||l>=lines.length||c<0||c>lines[l].length)return -1;return lines.slice(0,l).reduce((a,b)=>a+b.length+1,0)+c;};
const allowed=/\/(?:animate|font-awesome-6(?:-brands)?|ionicons|isotope|swiper|splide|frontend)-layer\.min\.css(?:\?|$)/;
export function extractSheet(sheet,snapshots){
 const text=sheet.text,root=postcss.parse(text),ranges=sheet.ranges||[],matched=[];
 for(const snap of snapshots)for(const n of snap.matched)for(const r of [...n.rules,...n.inherited.flat(),...n.pseudo.flatMap(p=>p.rules)])if(r.sheet===sheet.id&&r.range)matched.push({offset:offset(text,r.range.startLine,r.range.startColumn),selector:r.selector});
 const selected=new Set(),leaf=[];root.walkRules(r=>{if(r.nodes?.some(n=>n.type==='rule'||n.type==='atrule'))return; if(r.parent?.type==='atrule'&&/keyframes$/i.test(r.parent.name))return;
 const a=r.source.start.offset,b=r.source.end.offset+1;const used=ranges.some(([x,y])=>x>=a&&y<=b&&y>x);const hit=matched.some(x=>x.offset>=a&&x.offset<b&&x.selector?.trim()===r.selector.trim());leaf.push({selector:r.selector,start:a,end:b,used,matched:hit});if(hit||used)selected.add(r);});
 const risks=[];const unmatched=matched.filter(m=>!leaf.some(r=>m.offset>=r.start&&m.offset<r.end&&m.selector?.trim()===r.selector.trim()));if(unmatched.length)risks.push('unmapped selector ranges: '+unmatched.length);const keep=new Set();const mark=n=>{for(let p=n;p&&p!==root;p=p.parent)keep.add(p);};for(const r of selected)mark(r);
 // Conservative dependency closure: retain all definitions, including cross-sheet references.
 root.walkAtRules(a=>{if(/^(font-face|(?:-webkit-)?keyframes|property|counter-style)$/i.test(a.name)||a.name==='layer'&&!a.nodes) {mark(a);a.walk(n=>keep.add(n));}if(a.name==='import'||a.name==='namespace')risks.push('unsupported @'+a.name);});
 root.walkDecls(d=>{if(d.prop.startsWith('--')){mark(d.parent);d.parent.walk(n=>keep.add(n));}});
 function prune(n){if(!n.nodes)return;for(const c of [...n.nodes]){if(c.type==='comment'){c.remove();continue;}if(c.type==='decl'){if(!keep.has(n))c.remove();continue;}if(!keep.has(c)){c.remove();continue;}if(c.type==='atrule'&&/^(font-face|(?:-webkit-)?keyframes|property|counter-style)$/i.test(c.name))continue;prune(c);}}
 prune(root);
 // URL rebasing is intentionally limited to simple tokens; ambiguous syntax blocks eligibility.
 root.walkDecls(d=>{if(!/url\s*\(/i.test(d.value))return;let count=0;d.value=d.value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]+))\s*\)/gi,(all,a,b,c)=>{count++;const v=a??b??c;if(/^(?:data:|#)/i.test(v))return all;if(v.includes('\\')){risks.push('escaped URL');return all;}try{const u=new URL(v,sheet.url);if(!/^https?:$/.test(u.protocol))throw Error('scheme');return 'url("'+(u.hostname==='127.0.0.1'?u.pathname+u.search+u.hash:u.href).replace(/"/g,'%22')+'")';}catch{risks.push('unresolved URL');return all;}});if(count!==(d.value.match(/url\s*\(/gi)||[]).length)risks.push('complex URL');});
 const variables={},animations=new Set(),keyframes=[];root.walkDecls(d=>{const refs=[...d.value.matchAll(/var\(\s*(--[\w-]+)/g)].map(m=>m[1]);if(d.prop.startsWith('--'))variables[d.prop]=[...new Set([...(variables[d.prop]||[]),...refs])];if(/^(?:-webkit-)?animation(?:-name)?$/.test(d.prop))animations.add(d.value);});root.walkAtRules(a=>{if(/keyframes$/i.test(a.name))keyframes.push(a.params);});const dependencyReport={variables,animationValues:[...animations],keyframes,policy:'retain all definitions; no unsafe pruning'};const css=root.toString();postcss.parse(css);return {url:sheet.url,hash:hash(text),css,dependencyReport,leafCount:leaf.length,usedLeafCount:leaf.filter(x=>x.used).length,matchedLeafCount:leaf.filter(x=>x.matched).length,selectedLeafCount:selected.size,unmappedRanges:unmatched.length,leaf,originalBytes:Buffer.byteLength(text),candidateBytes:Buffer.byteLength(css),risks:[...new Set(risks)]};
}
async function localFile(url,base){
 const u=new URL(url);if(u.origin!=='http://127.0.0.1:4173')throw Error('not isolated local URL');
 const prefix=base.pathname.replace(/\/$/,'')+'/';if(!u.pathname.startsWith(prefix))throw Error('outside deployment prefix');
 const root=await fs.realpath('dist'),file=await fs.realpath(path.resolve(root,decodeURIComponent(u.pathname.slice(prefix.length))));
 if(!file.startsWith(root+path.sep)||!(await fs.stat(file)).isFile())throw Error('outside dist or not file');return file;
}
async function integrity(s,base,rewrite){
 const raw=await fs.readFile(await localFile(s.url,base),'utf8'),expected=rewrite(raw);
 const result={distHash:hash(raw),servedHash:hash(expected),cdpHash:hash(s.text),httpHash:s.httpText===null||s.httpText===undefined?null:hash(s.httpText),distBytes:Buffer.byteLength(raw),cdpBytes:Buffer.byteLength(s.text)};
 result.pass=s.text===expected&&s.httpText===expected;return result;
}
async function validateUrls(css,base){
 const issues=[];const urls=new Set();postcss.parse(css).walkDecls(d=>{for(const m of d.value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]+))\s*\)/gi))urls.add(m[1]??m[2]??m[3]);});
 for(const v of urls){if(/^(data:|#)/i.test(v))continue;try{const u=new URL(v,'http://127.0.0.1:4173');if(u.hostname==='127.0.0.1')await localFile(u.href,base);else issues.push('external URL not verified: '+v);}catch(e){issues.push(v+': '+String(e));}}
 return {count:urls.size,issues};
}
export async function exportCandidates(probes,report,base,rewrite){
 const dir=path.join(report,'critical-css');await fs.mkdir(dir,{recursive:true});const results=[],groups=new Map();
 for(const p of probes.filter(p=>p.label==='after')){const audit=p.criticalCss;if(!audit){results.push({mode:p.mode,error:p.auditError||'missing audit'});continue;}for(const s of audit.stylesheets){if(!s.text||!allowed.test(s.url)||s.inline)continue;try{const source=await integrity(s,base,rewrite);if(!source.pass){results.push({mode:p.mode,url:s.url,source,error:'source integrity mismatch; excluded'});continue;}const complete=audit.snapshots.filter(s=>s.complete);if(complete.length!==3){results.push({mode:p.mode,url:s.url,source,error:'incomplete snapshots; excluded'});continue;}const x=extractSheet(s,complete);const urls=await validateUrls(x.css,base);x.risks.push(...urls.issues);x.source=source;x.urlValidation=urls;results.push({mode:p.mode,...x,css:undefined});const key=s.url+'|'+x.hash;const g=groups.get(key)||{sheet:{...s,ranges:[]},snapshots:[],modes:new Set()};g.sheet.ranges.push(...s.ranges);g.snapshots.push(...audit.snapshots.map(snap=>({...snap,matched:snap.matched.map(n=>({...n,rules:n.rules.filter(r=>r.sheet===s.id),inherited:n.inherited.map(a=>a.filter(r=>r.sheet===s.id)),pseudo:n.pseudo.map(a=>({...a,rules:a.rules.filter(r=>r.sheet===s.id)}))}))}))); // normalize IDs for cross-probe union
 for(const snap of g.snapshots.slice(-audit.snapshots.length))for(const n of snap.matched)for(const r of [...n.rules,...n.inherited.flat(),...n.pseudo.flatMap(a=>a.rules)])r.sheet=g.sheet.id;
 g.modes.add(p.mode);groups.set(key,g);
 await fs.writeFile(path.join(dir,p.mode+'-'+hash(key).slice(0,12)+'.css'),x.css);
 }catch(e){results.push({mode:p.mode,url:s.url,error:String(e)});}}}
 const combined=[];for(const [key,g] of groups){try{const x=extractSheet(g.sheet,g.snapshots);const urls=await validateUrls(x.css,base);x.risks.push(...urls.issues);const file='union-'+hash(key).slice(0,12)+'.css';await fs.writeFile(path.join(dir,file),x.css);combined.push({url:x.url,file,modes:[...g.modes],hash:x.hash,bytes:x.candidateBytes,dependencyReport:x.dependencyReport,risks:x.risks,urlValidation:urls});}catch(e){combined.push({key,error:String(e)});}}
 const output={deploymentEligible:false,selection:'used OR matched',snapshotGate:'all three snapshots complete',sourceGate:'CDP and HTTP equal rewritten dist',limitations:['Candidates only; no cascade equivalence or visual validation.','All font-face/keyframes/custom property definitions retained in selected sheets; cross-sheet dependencies require original CSS.','Union only for identical source hashes; differing device sources stay separate.','Leaf usage counts only contained CDP ranges, not enclosing grouping ranges.','No global concatenation: original stylesheet order and layer ordering must be validated before inline.'],results,combined};await fs.writeFile(path.join(dir,'extraction-report.json'),JSON.stringify(output,null,2));return {sheets:results.map(({leaf,...r})=>r),combined,deploymentEligible:false};
}
