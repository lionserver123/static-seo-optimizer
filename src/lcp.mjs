import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
export async function optimizeLcp(html,{root,rel,base,protectedPaths,uncertainIntegrity,mode}){
 const skip=reason=>({html,reason});
 if(mode==='off')return skip('Disabled');
 if(uncertainIntegrity||protectedPaths.has(rel))return skip('Integrity protected');
 const $=cheerio.load(html,{sourceCodeLocationInfo:true});
 if($('base[href]').length||$('meta[http-equiv="Content-Security-Policy" i]').length)return skip('Base or CSP present');
 if($('link[rel~="preload"][as="image" i],img[fetchpriority="high" i]').length)return skip('Existing image priority');
 const page=new URL(rel.split(path.sep).map(encodeURIComponent).join('/').replace(/index\.html$/,''),base);
 async function local(raw){
  try{const u=new URL(raw,page);if(u.origin!==base.origin||!u.pathname.startsWith(base.pathname)||u.hash||/%2f|%5c/i.test(u.pathname))return false;
   const r=decodeURIComponent(u.pathname.slice(base.pathname.length));const f=path.resolve(root,r);
   return f.startsWith(root+path.sep)&&/\.(png|jpe?g|webp|avif)$/i.test(f)&&!protectedPaths.has(path.relative(root,f))&&(await fs.stat(f)).isFile();
  }catch{return false;}
 }
 const main=$('main').first();if(!main.length)return skip('No main');
 const section=main.find('section').first();if(!section.length)return skip('No first section');
 const candidates=[];
 for(const el of section.find('img').toArray()){
  const n=$(el),src=n.attr('src'),w=Number(n.attr('width')),h=Number(n.attr('height'));
  if(!src||w<640||h<240||!Number.isFinite(w*h)||n.closest('picture,[hidden],[aria-hidden="true"],.splide,.swiper,[data-src],[data-lazy-src]').length||n.attr('integrity')!==undefined||n.attr('fetchpriority')!==undefined||n.attr('crossorigin')!==undefined||n.attr('referrerpolicy')!==undefined||n.attr('data-srcset')!==undefined)continue;
  if(!await local(src))continue;
  const ss=n.attr('srcset'),sizes=n.attr('sizes');
  if(ss!==undefined){if(!sizes||!ss.trim()||ss.includes('data:'))continue;let ok=true;for(const part of ss.split(',')){const m=part.trim().match(/^(\S+)\s+([1-9]\d*)w$/);if(!m||!await local(m[1])){ok=false;break;}}if(!ok)continue;}
  candidates.push({el,src,ss,sizes,kind:'img'});
 }
 if(!candidates.length){
  for(const el of [section[0],...section.find('[style]').toArray()]){
   const n=$(el);if(n.closest('.splide,.swiper,[hidden],[aria-hidden="true"]').length)continue;
   const style=n.attr('style')||'';const m=style.match(/(?:^|;)\s*background-image\s*:\s*url\(\s*(['"]?)([^'")]+)\1\s*\)\s*(?:;|$)/i);
   if(m&&await local(m[2].trim()))candidates.push({el,src:m[2].trim(),kind:'background'});
  }
 }
 if(candidates.length!==1)return skip(candidates.length?'Ambiguous candidates':'No confident candidate');
 const c=candidates[0];const head=$('head')[0]?.sourceCodeLocation?.endTag?.startOffset;
 const loc=c.el.sourceCodeLocation?.startTag;if(!Number.isInteger(head)||!loc)return skip('Missing source offsets');
 if(mode==='audit')return {html,reason:'Audit candidate',candidate:c.src,kind:c.kind};
 let link='<link rel="preload" as="image" fetchpriority="high" '+(c.ss?'imagesrcset="'+esc(c.ss)+'" imagesizes="'+esc(c.sizes)+'"':'href="'+esc(c.src)+'"')+'>';
 const edits=[[head,head,link]];
 if(c.kind==='img'){
  const loading=loc.attrs?.loading;
  if(loading&&$(c.el).attr('loading')==='lazy')edits.push([loading.startOffset,loading.endOffset,'loading="eager"']);
  edits.push([loc.endOffset-1,loc.endOffset-1,' fetchpriority="high"']);
  if(html[loc.endOffset-2]==='/')return skip('Self-closing syntax');
 }
 let out=html;for(const [a,b,v] of edits.sort((a,b)=>b[0]-a[0]))out=out.slice(0,a)+v+out.slice(b);
 return {html:out,reason:'Applied',candidate:c.src,kind:c.kind};
}
