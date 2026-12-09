import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

export async function audit(root, base, {sitemap=true, links=true}={}){
 const counts={}, issues=[], seen=new Set(), files=new Set(), pages=new Map();
 const inc=k=>counts[k]=(counts[k]||0)+1;
 const warn=(kind,from,target)=>{const key=JSON.stringify([kind,from,target]);if(!seen.has(key)){seen.add(key);issues.push({kind,from,target});}};
 async function scan(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())await scan(p);else if(e.isFile())files.add(path.relative(root,p).split(path.sep).join('/'));}}
 await scan(root);
 const urlFor=f=>new URL(f.split('/').map(encodeURIComponent).join('/').replace(/(^|\/)index\.html$/,'$1'),base);
 function resolve(raw,context){
  try{const u=new URL(raw,context);if(!['http:','https:'].includes(u.protocol))return {kind:'ignored',u};
   if(u.origin!==base.origin)return {kind:'external',u};
   if(!u.pathname.startsWith(base.pathname)&&u.pathname!==base.pathname.slice(0,-1))return {kind:'outside',u};
   if(/%2f|%5c/i.test(u.pathname))return {kind:'invalid',u};
   const rel=decodeURIComponent(u.pathname.slice(base.pathname.length));
   if(rel.includes('\\')||rel.includes('\0')||rel.split('/').some(x=>x==='..'||x==='.' ))return {kind:'invalid',u};
   const candidates=rel.endsWith('/')||!rel?[rel+'index.html']:[rel,rel+'/index.html',...(!path.posix.extname(rel)?[rel+'.html']:[])];
   const file=candidates.find(f=>files.has(f));
   return {kind:file?'local':'missing',u,file};
  }catch{return {kind:'invalid'};}
 }
 for(const f of files){if(!/\.html?$/i.test(f))continue;const $=cheerio.load(await fs.readFile(path.join(root,f),'utf8'));const page=urlFor(f);let context=page;try{const b=$('base[href]').first().attr('href');if(b!==undefined)context=new URL(b,page);}catch{warn('Invalid base URL',f,'base href');}
  const ids=new Set($('[id],a[name]').toArray().flatMap(e=>[$(e).attr('id'),$(e).attr('name')]).filter(Boolean));
  const noindex=$('meta[name]').toArray().some(e=>/^(robots|googlebot)$/i.test($(e).attr('name')||'')&&/\b(noindex|none)\b/i.test($(e).attr('content')||''));
  pages.set(f,{$,context,ids,noindex});
 }
 counts['HTML pages scanned']=pages.size;
 if(sitemap){
  const roots=new Set([...files].filter(f=>/^sitemap[^/]*\.xml$/i.test(f)));
  if(files.has('robots.txt')){const robots=await fs.readFile(path.join(root,'robots.txt'),'utf8');for(const m of robots.matchAll(/^\s*Sitemap:\s*(\S+)/gim)){const r=resolve(m[1],base);if(r.kind==='local')roots.add(r.file);else warn('Robots sitemap unavailable','robots.txt',m[1]);}}
  else warn('Missing robots.txt','site','robots.txt');
  if(!roots.size)warn('No sitemap discovered','site','sitemap.xml');
  const visited=new Set(), listed=new Set();
  async function visit(f,ancestors=new Set()){
   if(ancestors.has(f)){warn('Sitemap cycle',f,f);return;}
   if(visited.has(f))return;visited.add(f);inc('Sitemap files scanned');
   const xml=await fs.readFile(path.join(root,f),'utf8');
   if(/<!DOCTYPE/i.test(xml)){warn('Unsupported sitemap DOCTYPE',f,f);return;}
   const $=cheerio.load(xml,{xmlMode:true});const top=$.root().children().filter((_,e)=>e.type==='tag').first();const tag=top[0]?.name?.split(':').pop();
   if(!['urlset','sitemapindex'].includes(tag)){warn('Invalid sitemap root',f,tag||'(empty)');return;}
   const entry=tag==='urlset'?'url':'sitemap';
   const entries=top.children().filter((_,e)=>e.name?.split(':').pop()===entry);
   for(const e of entries.toArray()){
    const loc=$(e).children().filter((_,n)=>n.name?.split(':').pop()==='loc').first().text().trim();
    inc(tag==='urlset'?'Sitemap URL entries':'Sitemap index entries');
    if(!/^https?:\/\//i.test(loc)){warn('Invalid sitemap absolute URL',f,loc||'(empty)');continue;}
    const r=resolve(loc,base);
    if(r.kind!=='local'){warn('Sitemap '+r.kind+' URL',f,loc);continue;}
    if(tag==='sitemapindex'){if(!/\.xml$/i.test(r.file)){warn('Unsupported sitemap child',f,loc);continue;}await visit(r.file,new Set([...ancestors,f]));continue;}
    if(r.u.hash)warn('Sitemap URL contains fragment',f,loc);
    const key=r.u.origin+r.u.pathname+r.u.search;
    if(listed.has(key))warn('Duplicate sitemap URL',f,loc);listed.add(key);
    const p=pages.get(r.file);
    if(p?.noindex)warn('Sitemap noindex page',f,loc);
    if(/^(404\.html|404_not_found\/index\.html)$/.test(r.file))warn('Sitemap error page',f,loc);
    const canonical=p?.$('link[rel="canonical"]').first().attr('href');
    if(canonical){try{const c=new URL(canonical,p.context);if(c.origin+c.pathname+c.search!==key)warn('Sitemap canonical mismatch',f,loc+' -> '+c.href);}catch{warn('Invalid sitemap page canonical',f,loc);}}
   }
  }
  for(const f of roots)await visit(f);
  counts['Unique resolved sitemap URLs']=listed.size;
 }
 if(links){
  for(const [f,p] of pages){const {$,context}=p;
   for(const [selector,attr,kind] of [['a[href],area[href]','href','Link'],['img[src],script[src],iframe[src],source[src],video[src],audio[src]','src','Asset'],['link[rel="stylesheet"][href],link[rel="canonical"][href]','href','Asset']]){
    for(const e of $(selector).toArray()){
     const raw=$(e).attr(attr)?.trim();if(!raw)continue;const r=resolve(raw,context);inc(kind+' references');
     if(r.kind==='external'){inc('External references not fetched');continue;}
     if(r.kind==='ignored')continue;
     if(r.kind!=='local'){warn(kind+' '+r.kind,f,raw);continue;}
     if(kind==='Link'&&r.u.hash&&pages.has(r.file)&&!r.u.hash.startsWith('#:~:text=')){try{const id=decodeURIComponent(r.u.hash.slice(1));if(id&&!pages.get(r.file).ids.has(id)&&id.toLowerCase()!=='top')warn('Anchor not found',f,raw);}catch{warn('Invalid anchor',f,raw);}}
    }
   }
  }
 }
 return {counts,issues};
}
