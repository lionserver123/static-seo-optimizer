import fs from 'node:fs/promises';
import path from 'node:path';
import { minify } from 'html-minifier-terser';
import * as cheerio from 'cheerio';
const [source, output, site] = process.argv.slice(2);
if (!source || !output || !site) throw Error('Usage: node src/index.mjs SOURCE OUTPUT SITE_URL');
const root=path.resolve(source), dest=path.resolve(output), base=new URL(site);
if(root===dest || dest.startsWith(root+path.sep) || root.startsWith(dest+path.sep)) throw Error('Use separate directories');
const excluded=new Set(['.git','.github','node_modules']);
let count=0,before=0,after=0; const warnings=[];
async function walk(dir){
 for(const e of await fs.readdir(dir,{withFileTypes:true})){
  if(excluded.has(e.name)) continue;
  const src=path.join(dir,e.name), rel=path.relative(root,src), dst=path.join(dest,rel);
  if(e.isSymbolicLink()) throw Error('Symlink: '+rel);
  if(e.isDirectory()){await walk(src);continue;}
  await fs.mkdir(path.dirname(dst),{recursive:true});
  if(!e.name.endsWith('.html')){await fs.copyFile(src,dst);continue;}
  const html=await fs.readFile(src,'utf8'), $=cheerio.load(html);
  const warn=m=>warnings.push(rel+': '+m);
  if(!$('title').text().trim()) warn('Missing title');
  if(!$('meta[name="description"]').attr('content')) warn('Missing description');
  const canon=$('link[rel="canonical"]');
  if(canon.length!==1) warn('Expected one canonical');
  else {try {const u=new URL(canon.attr('href'),base);if(u.origin!==base.origin||!u.pathname.startsWith(base.pathname))warn('Canonical outside site');}catch{warn('Invalid canonical');}}
  const seen=new Set(); $('meta[property^="og:"]').each((_,el)=>{const p=$(el).attr('property');if(seen.has(p))warn('Repeated '+p);seen.add(p);});
  $('script[type="application/ld+json"]').each((_,el)=>{try{JSON.parse($(el).text());}catch{warn('Invalid JSON-LD');}});
  const cleaned=html.replace(/<meta\b[^>]*\bname\s*=\s*["']generator["'][^>]*>/gi,'');
  const result=await minify(cleaned,{collapseWhitespace:true,conservativeCollapse:true,removeComments:false,removeOptionalTags:false,minifyCSS:false,minifyJS:false});
  before+=Buffer.byteLength(html);after+=Buffer.byteLength(result);count++;
  await fs.writeFile(dst,result);
 }
}
await fs.mkdir(dest,{recursive:true});await walk(root);
await fs.access(path.join(dest,'index.html'));
const report=['## Static SEO report','HTML files: '+count,'HTML bytes: '+before+' → '+after,'Warnings: '+warnings.length,...warnings.slice(0,100).map(x=>'- '+x)].join('\n');
console.log(report);
if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,report+'\n');
