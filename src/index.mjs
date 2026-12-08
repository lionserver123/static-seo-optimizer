import fs from 'node:fs/promises';
import path from 'node:path';
import { minify } from 'html-minifier-terser';
import { transform } from 'lightningcss';
import { minify as minifyJS } from 'terser';
import * as cheerio from 'cheerio';
const [source, output, site] = process.argv.slice(2);
if (!source || !output || !site) throw Error('Usage: node src/index.mjs SOURCE OUTPUT SITE_URL');
const root=path.resolve(source), dest=path.resolve(output), base=new URL(site.endsWith('/')?site:site+'/');
if(root===dest || dest.startsWith(root+path.sep) || root.startsWith(dest+path.sep)) throw Error('Use separate directories');
const excluded=new Set(['.git','.github','node_modules']);
let count=0,before=0,after=0; const warnings=[], stats={}, categories={};
const bump=(o,k)=>o[k]=(o[k]||0)+1;
const singleton=new Set(['og:type','og:locale','og:site_name','og:title','og:description','og:url','twitter:card','twitter:title','twitter:description','twitter:site','twitter:creator']);
const assets={css:{files:0,before:0,after:0,optimized:0,skipped:0,failed:0},js:{files:0,before:0,after:0,optimized:0,skipped:0,failed:0}};
let uncertainIntegrity=false;
// Preflight all HTML before touching assets. Any integrity attribute protects all assets
// conservatively, including references that cannot be resolved statically.
async function preflight(dir){
 for(const e of await fs.readdir(dir,{withFileTypes:true})){
  if(excluded.has(e.name))continue;
  const src=path.join(dir,e.name);
  if(e.isSymbolicLink())throw Error('Symlink: '+src);
  if(e.isDirectory()){await preflight(src);continue;}
  if(!/\.html$/i.test(e.name))continue;
  const $=cheerio.load(await fs.readFile(src,'utf8'));
  if($('[integrity]').length)uncertainIntegrity=true;
 }
}
async function optimizeAsset(src,dst,rel){
 const kind=/\.css$/i.test(rel)?'css':'js', a=assets[kind];
 const input=await fs.readFile(src);let output=input;
 a.files++;a.before+=input.length;
 // Preserve vendor minified files, tracking, maps and files with source-map references.
 const name=path.basename(rel);
 if(uncertainIntegrity || /(?:^|[.-])min\.(?:css|js)$|(?:analytics|gtag|gtm|tracking|pixel|jquery)/i.test(name) ||
    /sourceMappingURL\s*=/.test(input.toString('utf8')) ||
    process.env['OPTIMIZE_'+kind.toUpperCase()]==='false'){
  a.skipped++;
 }else{
  try{
   const candidate=kind==='css'
    ? Buffer.from(transform({filename:rel,code:input,minify:true}).code)
    : Buffer.from((await minifyJS(input.toString('utf8'),{compress:false,mangle:false,format:{comments:/@license|@preserve|^!/i}})).code ?? '');
   if(candidate.length>0 && candidate.length<input.length){output=candidate;a.optimized++;}
   else a.skipped++;
  }catch(err){a.failed++;bump(categories,'Asset optimization fallback');warnings.push(rel+': '+String(err.message).slice(0,250));}
 }
 a.after+=output.length;
 await fs.writeFile(dst,output);
}
async function walk(dir){
 for(const e of await fs.readdir(dir,{withFileTypes:true})){
  if(excluded.has(e.name)) continue;
  const src=path.join(dir,e.name), rel=path.relative(root,src), dst=path.join(dest,rel);
  if(e.isSymbolicLink()) throw Error('Symlink: '+rel);
  if(e.isDirectory()){await walk(src);continue;}
  await fs.mkdir(path.dirname(dst),{recursive:true});
  if(/\.(css|js)$/i.test(e.name)){await optimizeAsset(src,dst,rel);continue;}
  if(!e.name.endsWith('.html')){await fs.copyFile(src,dst);continue;}
  const html=await fs.readFile(src,'utf8'), $=cheerio.load(html,{sourceCodeLocationInfo:true});
  const cuts=[];
  const warn=(k,m)=>{bump(categories,k);warnings.push(rel+': '+m);};
  const remove=(el,k)=>{const l=el.sourceCodeLocation;if(l&&Number.isInteger(l.startOffset)&&Number.isInteger(l.endOffset)){cuts.push([l.startOffset,l.endOffset]);bump(stats,k);}};
  // Prefer a single unambiguous, nonempty head value over plain body social metadata.
  // Preserve structured image groups, microdata, custom attributes and ambiguous head values.
  const groups=new Map();
  $('meta[property],meta[name]').each((_,el)=>{
   const key=($(el).attr('property')||$(el).attr('name')||'').toLowerCase();
   if(!singleton.has(key))return;
   const value=$(el).attr('content');
   if(value===undefined)return;
   const plain=Object.keys(el.attribs).every(k=>['property','name','content'].includes(k)) &&
     !(el.attribs.property && el.attribs.name);
   const inHead=$(el).parents('head').length>0;
   const inBody=$(el).parents('body').length>0;
   const signature=JSON.stringify(Object.keys(el.attribs).sort().map(k=>[k,el.attribs[k]]));
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push({el,value,plain,inHead,inBody,signature});
  });
  for(const [key,items] of groups){
   const heads=items.filter(x=>x.inHead);
   const preferred=heads.length>0 && heads.every(x=>x.plain && x.value.trim() && x.value===heads[0].value) ? heads[0] : null;
   const seen=new Set();
   for(const x of [...heads,...items.filter(x=>!x.inHead)]){
    if(preferred && x.inBody && x.plain){
     remove(x.el,x.value===preferred.value?'Identical body social meta':'Conflicting body social meta removed');
     continue;
    }
    if(x.plain && seen.has(x.signature)){remove(x.el,'Identical social meta');continue;}
    if(seen.size)warn('Conflicting social meta','Unresolved '+key);
    seen.add(x.signature);
   }
  }
  $('head meta[name="generator"]').each((_,el)=>remove(el,'Generator'));
  $('head link[rel]').each((_,el)=>{
   const rel=($(el).attr('rel')||'').toLowerCase();
   if(['edituri','wlwmanifest'].includes(rel))remove(el,'Legacy discovery link');
  });
  if(!$('title').text().trim())warn('Title','Missing title');
  if(!$('meta[name="description"]').attr('content'))warn('Description','Missing description');
  const canon=$('link[rel="canonical"]');
  const errorPage= /^(404\.html|404_not_found\/index\.html)$/.test(rel);
  if(canon.length!==1){if(!errorPage||canon.length>1)warn('Canonical','Expected one canonical');}
  else {try{const u=new URL(canon.attr('href'),base);if(u.origin!==base.origin||!u.pathname.startsWith(base.pathname))warn('Canonical','Canonical outside site');}catch{warn('Canonical','Invalid canonical');}}
  $('script[type="application/ld+json"]').each((_,el)=>{try{JSON.parse($(el).text());}catch{warn('JSON-LD','Invalid JSON-LD');}});
  if($('script[src]').toArray().some(el=>/wp-emoji|twemoji/i.test($(el).attr('src')||''))||html.includes('wpEmojiSettings'))bump(stats,'Pages with possible emoji loader (retained)');
  let cleaned=html;
  for(const [start,end] of cuts.sort((a,b)=>b[0]-a[0]))cleaned=cleaned.slice(0,start)+cleaned.slice(end);
  const result=await minify(cleaned,{collapseWhitespace:true,conservativeCollapse:true,removeComments:false,removeOptionalTags:false,minifyCSS:false,minifyJS:false});
  before+=Buffer.byteLength(html);after+=Buffer.byteLength(result);count++;
  await fs.writeFile(dst,result);
 }
}
await preflight(root);await fs.mkdir(dest,{recursive:true});await walk(root);
await fs.access(path.join(dest,'index.html'));
const report=['## Static SEO report V1.2','HTML files: '+count,'HTML bytes: '+before+' → '+after,'Warnings: '+warnings.length,'### CSS / JS assets',...Object.entries(assets).map(([k,a])=>'- '+k.toUpperCase()+': '+a.files+' files; '+a.optimized+' optimized; '+a.skipped+' skipped; '+a.failed+' fallback; '+a.before+' → '+a.after+' bytes'),...(uncertainIntegrity?['- Integrity attributes detected: all CSS/JS preserved']:[]),'### Cleanup / observations',...Object.entries(stats).map(([k,v])=>'- '+k+': '+v),'### Warning categories',...Object.entries(categories).map(([k,v])=>'- '+k+': '+v),'### Warning examples (first 100)',...warnings.slice(0,100).map(x=>'- '+x)].join('\n');
console.log(report);
if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,report+'\n');
