import fs from 'node:fs/promises';
import path from 'node:path';
import { minify } from 'html-minifier-terser';
import { transform } from 'lightningcss';
import { minify as minifyJS } from 'terser';
import sharp from 'sharp';
import { optimizeLcp } from './lcp.mjs';
import { audit } from './audit.mjs';
import * as cheerio from 'cheerio';
const [source, output, site] = process.argv.slice(2);
if (!source || !output || !site) throw Error('Usage: node src/index.mjs SOURCE OUTPUT SITE_URL');
const root=path.resolve(source), dest=path.resolve(output), base=new URL(site.endsWith('/')?site:site+'/');
if(root===dest || dest.startsWith(root+path.sep) || root.startsWith(dest+path.sep)) throw Error('Use separate directories');
const lcpMode=process.env.LCP_MODE??'audit';
if(!['off','audit','safe'].includes(lcpMode))throw Error('Invalid LCP_MODE');
const lcpReport=[];
const excluded=new Set(['.git','.github','node_modules']);
let count=0,before=0,after=0; const warnings=[], stats={}, categories={};
const bump=(o,k)=>o[k]=(o[k]||0)+1;
const singleton=new Set(['og:type','og:locale','og:site_name','og:title','og:description','og:url','twitter:card','twitter:title','twitter:description','twitter:site','twitter:creator']);
const assets={css:{files:0,before:0,after:0,optimized:0,skipped:0,failed:0},js:{files:0,before:0,after:0,optimized:0,skipped:0,failed:0}};
let uncertainIntegrity=false;
const protectedPaths=new Set();
const integrityStats={external:0,local:0,unresolved:0};
async function preflight(dir){
 for(const e of await fs.readdir(dir,{withFileTypes:true})){
  if(excluded.has(e.name))continue;
  const src=path.join(dir,e.name);
  if(e.isSymbolicLink())throw Error('Symlink: '+src);
  if(e.isDirectory()){await preflight(src);continue;}
  if(!/\.html?$/i.test(e.name))continue;
  const $=cheerio.load(await fs.readFile(src,'utf8'));
  const page=new URL(path.relative(root,src).split(path.sep).map(encodeURIComponent).join('/'),base);
  for(const el of $('[integrity]').toArray()){
   try{
    const raw=el.name==='script'?$(el).attr('src'):el.name==='link'?$(el).attr('href'):null;
    if(!raw || !raw.trim())throw Error('Missing resource URL');
    const href=$('base[href]').first().attr('href');
    const effective=href===undefined?page:new URL(href,page);
    const u=new URL(raw,effective);
    if(!['http:','https:'].includes(u.protocol))throw Error('Unsupported protocol');
    if(u.origin!==base.origin){integrityStats.external++;continue;}
    if(!u.pathname.startsWith(base.pathname))throw Error('Outside deployment prefix');
    const encoded=u.pathname.slice(base.pathname.length);
    if(/%2f|%5c/i.test(encoded))throw Error('Ambiguous encoded separator');
    const rel=decodeURIComponent(encoded);
    if(!rel || rel.includes('\\') || rel.includes('\0') || rel.split('/').some(x=>x==='..'||x==='.'||!x))throw Error('Ambiguous path');
    const target=path.resolve(root,rel);
    if(!target.startsWith(root+path.sep))throw Error('Outside source');
    if(!(await fs.stat(target)).isFile())throw Error('Not a file');
    protectedPaths.add(path.relative(root,target));integrityStats.local++;
   }catch{uncertainIntegrity=true;integrityStats.unresolved++;}
  }
 }
}
async function optimizeAsset(src,dst,rel){
 const kind=/\.css$/i.test(rel)?'css':'js', a=assets[kind];
 const input=await fs.readFile(src);let output=input;
 a.files++;a.before+=input.length;
 // Preserve vendor minified files, tracking, maps and files with source-map references.
 const name=path.basename(rel);
 if(uncertainIntegrity || protectedPaths.has(rel) || /(?:^|[.-])min\.(?:css|js)$|(?:analytics|gtag|gtm|tracking|pixel|jquery)/i.test(name) ||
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
const imageMode=process.env.IMAGE_MODE??'safe';
const profiles=new Map([
 ['safe',{jpeg:85,png:false,webp:null,avif:null}],
 ['balanced',{jpeg:82,png:false,webp:82,avif:60}],
 ['aggressive',{jpeg:75,png:true,webp:75,avif:45}]
]);
if(!profiles.has(imageMode))throw Error('Invalid IMAGE_MODE: expected safe, balanced or aggressive');
const profile=profiles.get(imageMode);
const images={};
const imageReasons={};
const imageExt=/\.(jpe?g|png|webp|avif|gif|svg)$/i;
async function optimizeImage(src,dst,rel){
 const ext=path.extname(rel).slice(1).toLowerCase().replace(/^jpeg$/,'jpg');
 const a=images[ext]??=( {files:0,before:0,after:0,optimized:0,skipped:0,failed:0} );
 const input=await fs.readFile(src);let output=input;
 a.files++;a.before+=input.length;
 const skip=reason=>{a.skipped++;bump(imageReasons,reason);};
 try{
  if(process.env.OPTIMIZE_IMAGES==='false'||uncertainIntegrity||protectedPaths.has(rel))skip('Disabled or integrity protected');
  else if(['gif','svg'].includes(ext))skip('GIF / SVG preserved');
  else if(input.length<10240)skip('Below 10 KiB');
  else{
   const pipeline=sharp(input,{limitInputPixels:40000000,failOn:'warning'});
   const m=await pipeline.metadata();
   const expected={jpg:'jpeg',png:'png',webp:'webp',avif:'heif'}[ext];
   if(m.format!==expected || (ext==='avif' && m.compression!=='av1'))skip('Format mismatch or unsupported');
   else if((m.pages??1)>1 || m.pageHeight && m.pageHeight!==m.height)skip('Animated / multipage');
   else if(m.orientation && m.orientation!==1 || m.icc || m.exif || m.iptc || m.xmp || m.hasProfile || m.depth!=='uchar' || m.space!=='srgb')skip('Metadata / color / orientation protected');
   else{
    let candidate;
    if(ext==='jpg')candidate=await pipeline.jpeg({quality:profile.jpeg,mozjpeg:true}).toBuffer();
    if(ext==='png')candidate=await pipeline.png({compressionLevel:9,adaptiveFiltering:true,palette:profile.png,...(profile.png?{quality:85,colours:256,dither:0.8}:{})}).toBuffer();
    if(ext==='webp')candidate=await pipeline.webp({lossless:profile.webp===null,quality:profile.webp??100,alphaQuality:100,effort:4}).toBuffer();
    if(ext==='avif')candidate=await pipeline.avif({lossless:profile.avif===null,quality:profile.avif??100,effort:4,chromaSubsampling:'4:4:4'}).toBuffer();
    const n=await sharp(candidate).metadata();
    if(n.width!==m.width||n.height!==m.height||n.format!==m.format||Boolean(n.hasAlpha)!==Boolean(m.hasAlpha))skip('Output validation mismatch');
    else if(candidate.length>=input.length)skip('No size benefit');
    else{output=candidate;a.optimized++;}
   }
  }
 }catch(err){a.failed++;bump(categories,'Image optimization fallback');warnings.push(rel+': '+String(err.message).slice(0,250));}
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
  if(imageExt.test(e.name)){await optimizeImage(src,dst,rel);continue;}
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
  const lcp=await optimizeLcp(cleaned,{root,rel,base,protectedPaths,uncertainIntegrity,mode:lcpMode});
  const {html:lcpHtml,...decision}=lcp;lcpReport.push({page:rel,...decision});bump(stats,'LCP: '+decision.reason);for(const a of decision.renderActions||[])bump(stats,'Render: '+a.split(' ')[0]);
  const result=await minify(lcpHtml,{collapseWhitespace:true,conservativeCollapse:true,removeComments:false,removeOptionalTags:false,minifyCSS:false,minifyJS:false});
  before+=Buffer.byteLength(html);after+=Buffer.byteLength(result);count++;
  await fs.writeFile(dst,result);
 }
}
await preflight(root);await fs.mkdir(dest,{recursive:true});await walk(root);
await fs.access(path.join(dest,'index.html'));
const auditEnabled=process.env.CHECK_SITEMAP!=='false'||process.env.CHECK_LINKS!=='false';
const technical=auditEnabled?await audit(dest,base,{sitemap:process.env.CHECK_SITEMAP!=='false',links:process.env.CHECK_LINKS!=='false'}):{counts:{},issues:[]};
const technicalKinds={};
for(const issue of technical.issues)bump(technicalKinds,issue.kind);
if(process.env.SEO_AUDIT_REPORT)await fs.writeFile(process.env.SEO_AUDIT_REPORT,JSON.stringify(technical,null,2));
if(process.env.LCP_REPORT)await fs.writeFile(process.env.LCP_REPORT,JSON.stringify({mode:lcpMode,pages:lcpReport},null,2));
const report=['## Static SEO report V1.7.2.2','LCP mode: '+lcpMode,'Image mode: '+imageMode,'Optimization switches: CSS='+ (process.env.OPTIMIZE_CSS!=='false')+', JS='+ (process.env.OPTIMIZE_JS!=='false')+', images='+ (process.env.OPTIMIZE_IMAGES!=='false'),'HTML files: '+count,'HTML bytes: '+before+' → '+after,'Warnings: '+warnings.length,'### CSS / JS assets',...Object.entries(assets).map(([k,a])=>'- '+k.toUpperCase()+': '+a.files+' files; '+a.optimized+' optimized; '+a.skipped+' skipped; '+a.failed+' fallback; '+a.before+' → '+a.after+' bytes'),'- SRI external references: '+integrityStats.external,'- SRI local references: '+integrityStats.local,'- SRI protected files: '+protectedPaths.size,'- SRI unresolved references: '+integrityStats.unresolved,...(uncertainIntegrity?['- Unresolved integrity reference: all CSS/JS/images preserved']:[]),'### Image assets',...Object.entries(images).map(([k,a])=>'- '+k.toUpperCase()+': '+a.files+' files; '+a.optimized+' optimized; '+a.skipped+' skipped; '+a.failed+' fallback; '+a.before+' → '+a.after+' bytes'),'- Image total bytes: '+Object.values(images).reduce((n,a)=>n+a.before,0)+' → '+Object.values(images).reduce((n,a)=>n+a.after,0),'### Image skip reasons',...Object.entries(imageReasons).map(([k,v])=>'- '+k+': '+v),'### Cleanup / observations',...Object.entries(stats).map(([k,v])=>'- '+k+': '+v),'### Technical SEO audit','- Enabled: '+auditEnabled,'- Technical issues: '+technical.issues.length,...Object.entries(technical.counts).map(([k,v])=>'- '+k+': '+v),...Object.entries(technicalKinds).map(([k,v])=>'- '+k+': '+v),'### Technical issue examples (first 100)',...technical.issues.slice(0,100).map(x=>'- '+JSON.stringify(x)),'### Warning categories',...Object.entries(categories).map(([k,v])=>'- '+k+': '+v),'### Warning examples (first 100)',...warnings.slice(0,100).map(x=>'- '+x)].join('\n');
console.log(report);
if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,report+'\n');
