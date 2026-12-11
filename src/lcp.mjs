import fs from 'node:fs/promises';
import path from 'node:path';
import postcss from 'postcss';
import * as cheerio from 'cheerio';
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
export async function optimizeLcp(html,{root,rel,base,protectedPaths,uncertainIntegrity,mode}){
 const experiment=process.env.RENDER_EXPERIMENT||'preload';
 if(!['preload','reveal','first-paint','autoplay'].includes(experiment))throw Error('Invalid render experiment');
 const skip=reason=>({html,reason,experiment});
 if(mode==='off')return skip('Disabled');
 if(uncertainIntegrity||protectedPaths.has(rel))return skip('Integrity protected');
 const $=cheerio.load(html,{sourceCodeLocationInfo:true});
 if($('base[href]').length||$('meta[http-equiv="Content-Security-Policy" i]').length)return skip('Base or CSP present');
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
 const renderActions=[];
 const renderNotes=[];
 const renderEdits=[];
 const replaceAttr=(el,key,value)=>{const a=el.sourceCodeLocation?.startTag?.attrs?.[key];if(!a)return false;renderEdits.push([a.startOffset,a.endOffset,value===null?'':key+'="'+esc(value)+'"']);return true;};
 const sliders=section.find('.splide,.swiper').toArray();
 let slide=null,sliderKind=null;
 if(sliders.length===1){
  const n=$(sliders[0]);sliderKind=n.hasClass('splide')?'splide':'swiper';
  try{
   const raw=n.attr(sliderKind==='splide'?'data-splide':'data-swiper');
   if(!raw)throw Error('Unknown slider configuration');
   const cfg=JSON.parse(raw);
   const key=sliderKind==='splide'?'start':'initialSlide',per=sliderKind==='splide'?'perPage':'slidesPerView';
   if((cfg[key]??0)!==0||(cfg[per]??1)!==1||cfg.random||cfg.shuffle||Object.values(cfg.breakpoints||{}).some(b=>(b[key]??0)!==0||(b[per]??1)!==1))throw Error('Ambiguous slider');
   const list=n.find(sliderKind==='splide'?'.splide__list':'.swiper-wrapper');
   if(list.length!==1)throw Error('Ambiguous slide list');
   slide=list.children().not('.splide__slide--clone,.swiper-slide-duplicate').first()[0];
   if(!slide)throw Error('Missing slide');
  }catch{return skip('Unknown slider configuration');}
 }else if(sliders.length>1)return skip('Multiple first-section sliders');
 const scope=slide?$(slide):section;
 const eligible=n=>!n.closest('picture,[hidden],[aria-hidden="true"]').length&&(!n.closest('.splide,.swiper').length||Boolean(slide&&(n[0]===slide||n.parents().toArray().includes(slide))));
 const cssSources=[];
 for(const el of $('style,link[rel~="stylesheet"]').toArray()){
  const n=$(el),media=n.attr('media')||'all';
  if(el.name==='style'){cssSources.push({text:n.text(),url:page,media});continue;}
  try{const u=new URL(n.attr('href'),page);if(u.origin!==base.origin||!u.pathname.startsWith(base.pathname)||/%2f|%5c/i.test(u.pathname))continue;
   const f=path.resolve(root,decodeURIComponent(u.pathname.slice(base.pathname.length)));if(!f.startsWith(root+path.sep)||!f.endsWith('.css'))continue;
   const st=await fs.stat(f);if(st.size>2000000)continue;
   cssSources.push({text:await fs.readFile(f,'utf8'),url:u,media});
  }catch{}
 }
 const cssRules=[];
 for(const source of cssSources){try{postcss.parse(source.text).walkRules(rule=>{
  const ds=rule.nodes.filter(d=>d.type==='decl'&&['background','background-image'].includes(d.prop.toLowerCase()));
  if(!ds.length)return;
  const media=[];if(source.media!=='all')media.push(source.media);
  for(let p=rule.parent;p&&p.type!=='root';p=p.parent){if(p.type==='atrule'&&p.name==='media')media.push(p.params);else if(p.type!=='atrule'||p.name!=='layer')media.push('unsupported');}
  cssRules.push({selectors:rule.selectors,ds,media,url:source.url});
 });}catch{}}
 const simpleMedia=m=>/^\(\s*(?:min|max)-width\s*:\s*\d+(?:\.\d+)?px\s*\)$/i.test(m);
 async function background(el){
  const n=$(el),id=n.attr('id');if(!id||!/^brxe-[a-z0-9]+$/i.test(id))return [];
  const matches=[];
  for(const r of cssRules){
   const exact=r.selectors.some(s=>s.trim()==='#'+id||(slide===el&&sliderKind==='splide'&&[ '[data-id="'+id+'"].splide__slide',"[data-id='"+id+"'].splide__slide"].includes(s.trim())));
   if(!exact)continue;
   for(const d of r.ds){const m=d.value.match(/^url\(\s*(['"]?)([^'")]+)\1\s*\)$/i);
    if(!m||d.important||r.media.length>1||r.media.some(x=>!simpleMedia(x)))return [];
    let src;try{src=new URL(m[2].trim(),r.url).href;}catch{return [];}if(!await local(src))return [];
    matches.push({src,media:r.media[0]||''});
   }
  }
  const unique=[...new Map(matches.map(x=>[JSON.stringify(x),x])).values()];
  if(unique.length===1&&!unique[0].media)return unique;
  if(unique.length===2){
   const plain=unique.find(x=>!x.media),conditional=unique.find(x=>x.media);
   if(plain&&conditional&&matches.findIndex(x=>x.media)>matches.findLastIndex(x=>!x.media)){const m=conditional.media.match(/(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px/i);if(m)return [{...plain,media:m[1]==='max'?'(width > '+m[2]+'px)':'(width < '+m[2]+'px)'},conditional];}
  }
  return [];
 }
 for(const el of scope.find('img').toArray()){
  const n=$(el),lazy=n.hasClass('bricks-lazy-hidden')&&n.attr('data-type')==='string'&&/^data:image\/svg\+xml,/i.test(n.attr('src')||'')&&!!n.attr('data-src')&&!n.attr('srcset')&&!n.attr('sizes'),src=lazy?n.attr('data-src'):n.attr('src'),w=Number(n.attr('width')),h=Number(n.attr('height'));
  if(!src||w<640||h<240||!Number.isFinite(w*h)||!eligible(n)||(!lazy&&n.closest('[data-src],[data-lazy-src]').length)||n.attr('integrity')!==undefined||n.attr('crossorigin')!==undefined||n.attr('referrerpolicy')!==undefined||(!lazy&&n.attr('data-srcset')!==undefined))continue;
  if(!await local(src))continue;
  const ss=lazy?n.attr('data-srcset'):n.attr('srcset'),sizes=lazy?n.attr('data-sizes'):n.attr('sizes');if(lazy&&Boolean(ss)!==Boolean(sizes))continue;
  if(ss!==undefined){if(!sizes||!ss.trim()||ss.includes('data:'))continue;let ok=true;for(const part of ss.split(',')){const m=part.trim().match(/^(\S+)\s+([1-9]\d*)w$/);if(!m||!await local(m[1])){ok=false;break;}}if(!ok)continue;}
  candidates.push({el,src,ss,sizes,lazy,kind:'img'});
 }
 if(!candidates.length){
  for(const el of [scope[0],...scope.find('[id],[style]').toArray()]){
   const n=$(el);if(!eligible(n))continue;
   const style=n.attr('style')||'';const m=style.match(/(?:^|;)\s*background-image\s*:\s*url\(\s*(['"]?)([^'")]+)\1\s*\)\s*(?:;|$)/i);
   if(m&&await local(m[2].trim()))candidates.push({el,src:m[2].trim(),kind:'background'});
   else if(!style.match(/background\s*:/i)){const variants=await background(el);if(variants.length)candidates.push({el,src:variants[0].src,variants,kind:'css-background'});}
  }
 }
 if(!candidates.length)return skip('No confident candidate');
 const ranked=candidates.map((c,i)=>({c,score:(c.el===slide?100:0)+($(c.el).attr('fetchpriority')==='high'?40:0)+(c.kind==='img'?Math.min(30,Math.log2(Number($(c.el).attr('width'))*Number($(c.el).attr('height'))||1)):0),order:i})).sort((a,b)=>b.score-a.score||a.order-b.order);
 if(ranked.length>1&&(experiment!=='reveal'||ranked[0].score-ranked[1].score<25))return {...skip('Ambiguous candidates'),ranking:ranked.map(x=>({src:x.c.src,score:x.score}))};
 candidates.splice(0,candidates.length,ranked[0].c);
 const c=candidates[0];const head=$('head')[0]?.sourceCodeLocation?.endTag?.startOffset;
 const loc=c.el.sourceCodeLocation?.startTag;if(!Number.isInteger(head)||!loc)return skip('Missing source offsets');
 const existing=$('link[rel~="preload"][as="image" i]').toArray();
 const variants=c.variants||[{src:c.src,media:''}];
 const norm=(s)=>{try{return new URL(s,page).href}catch{return ''}};
 const matching=existing.filter(el=>{const n=$(el);return variants.some(v=>norm(n.attr('href'))===norm(v.src)&&!n.attr('imagesrcset')&&!c.ss&&(n.attr('media')||'')===v.media)||Boolean(c.ss&&n.attr('imagesrcset')===c.ss&&n.attr('imagesizes')===c.sizes&&!n.attr('media'));});
 if(existing.length!==matching.length)return skip('Conflicting existing image preload');
 if(matching.length&&matching.length!==variants.length)return skip('Partial existing preload');
 const otherHigh=$('img[fetchpriority="high" i]').toArray().filter(el=>el!==c.el);
 if(otherHigh.some(el=>!$(el).attr('data-src')&&section.find('img').toArray().includes(el)))return skip('Competing first-section priority');
 // Only alter the chosen element and its ancestor chain within the first section.
 const chain=[c.el,...$(c.el).parents().toArray()];
 if(experiment==='reveal')for(const el of chain){
  const n=$(el);
  if(n.hasClass('bricks-lazy-hidden')&&!n.is('[data-src],[data-srcset],[data-lazy-src]')&&!n.is('[hidden],[aria-hidden="true"]')){
   if(replaceAttr(el,'class',(n.attr('class')||'').split(/\s+/).filter(x=>x!=='bricks-lazy-hidden').join(' ')))renderActions.push('Reveal '+(n.attr('id')||el.name));
  }
  if(el===section[0])break;
 }
 if(c.lazy&&experiment==='reveal'){
  const n=$(c.el);
  if(!replaceAttr(c.el,'src',c.src))return skip('Missing lazy source offsets');
  for(const [from,to] of [['data-srcset','srcset'],['data-sizes','sizes']]){
   const a=loc.attrs?.[from];if(a)renderEdits.push([a.startOffset,a.endOffset,to+'="'+esc(n.attr(from))+'"']);
  }
  for(const k of ['data-src','data-type'])replaceAttr(c.el,k,null);
  replaceAttr(c.el,'class',(n.attr('class')||'').split(/\s+/).filter(x=>x!=='bricks-lazy-hidden').join(' '));
  renderActions.push('Restore Bricks image source');
 }
 // Explicit fixed-height single-slide Splide only. CSS fallback stops at initialization.
 let fallback='';
 if(experiment==='first-paint'&&sliderKind==='splide'&&slide===c.el){
  const slider=$(sliders[0]),id=slider.attr('id'),sid=$(slide).attr('id');
  const cfg=JSON.parse(slider.attr('data-splide'));
  const bp=Object.entries(cfg.breakpoints||{}),direction=cfg.mediaQuery||'max';
  const validHeight=h=>typeof h==='string'&&/^\d+px$/.test(h)&&parseInt(h)>0&&parseInt(h)<=1200;
  const valid=validHeight(cfg.height)&&['min','max'].includes(direction)&&cfg.direction!=='ttb'&&!cfg.heightRatio&&!cfg.fixedHeight&&bp.every(([k,b])=>/^\d+$/.test(k)&&(!('height'in b)||validHeight(b.height))&&!b.heightRatio&&!b.fixedHeight&&b.direction!=='ttb'&&!b.destroy);
  if(/^brxe-[a-z0-9]+$/i.test(id||'')&&/^brxe-[a-z0-9]+$/i.test(sid||'')&&valid){
   const sel='#'+id+':not(.is-initialized)',heightRules=h=>sel+'{height:'+h+';min-height:'+h+';visibility:visible}'+sel+' .splide__track{height:'+h+';overflow:hidden}'+sel+' .splide__list{display:flex;height:'+h+'}'+sel+' #'+sid+'{flex:0 0 100%;height:'+h+';visibility:visible}';
   let rules=heightRules(cfg.height);
   for(const [k,b] of bp.sort((a,b)=>direction==='max'?Number(b[0])-Number(a[0]):Number(a[0])-Number(b[0])))if(b.height)rules+='@media ('+direction+'-width:'+k+'px){'+heightRules(b.height)+'}';
   if(c.kind==='css-background')rules+=variants.map(v=>{const rule=sel+' #'+sid+'{background-image:url('+JSON.stringify(v.src).replaceAll('<','%3C')+');background-size:cover;background-position:center}';return v.media?'@media '+v.media+'{'+rule+'}':rule;}).join('');
   fallback='<style data-seo-first-paint>'+rules+'</style>';
   renderActions.push('Responsive Splide first paint');
   renderNotes.push('Experimental explicit height reservation; autoHeight remains unchanged; verify CLS and visual geometry');
  }else renderNotes.push('Splide fallback skipped: unsupported geometry');

 }
 if(experiment==='autoplay'&&sliderKind==='splide'){
 const el=sliders[0],cfg=JSON.parse($(el).attr('data-splide'));
 if(cfg.autoplay===true||cfg.autoplay==='pause'||Object.values(cfg.breakpoints||{}).some(b=>b.autoplay===true||b.autoplay==='pause')){cfg.autoplay=false;for(const b of Object.values(cfg.breakpoints||{}))if('autoplay' in b)b.autoplay=false;if(replaceAttr(el,'data-splide',JSON.stringify(cfg)))renderActions.push('Disable autoplay including breakpoint overrides');}
 }
 const details={experiment,ranking:ranked.map(x=>({src:x.c.src,score:x.score})),renderActions,renderNotes,candidate:c.src,kind:c.kind,variants,slider:sliderKind,existingPriority:$(c.el).attr('fetchpriority')||null,existingPreloads:matching.length};
 if(mode==='audit')return {html,reason:'Audit candidate',...details};
 let link='<link rel="preload" as="image" fetchpriority="high" '+(c.ss?'imagesrcset="'+esc(c.ss)+'" imagesizes="'+esc(c.sizes)+'"':'href="'+esc(c.src)+'"')+'>';
 if(c.variants)link=variants.map(v=>'<link rel="preload" as="image" fetchpriority="high" href="'+esc(v.src)+'"'+(v.media?' media="'+esc(v.media)+'"':'')+'>').join('');
 const edits=[...renderEdits];if(!matching.length||fallback)edits.push([head,head,(matching.length?'':link)+fallback]);
 if(c.kind==='img'&&(!c.lazy||experiment==='reveal')){
  const loading=loc.attrs?.loading;
  if(loading&&$(c.el).attr('loading')==='lazy')edits.push([loading.startOffset,loading.endOffset,'loading="eager"']);
  const priority=loc.attrs?.fetchpriority;
  if($(c.el).attr('fetchpriority')!=='high'){if(priority)edits.push([priority.startOffset,priority.endOffset,'fetchpriority="high"']);else edits.push([loc.endOffset-1,loc.endOffset-1,' fetchpriority="high"']);}
  if(html[loc.endOffset-2]==='/')return skip('Self-closing syntax');
 }
 let out=html;for(const [a,b,v] of edits.sort((a,b)=>b[0]-a[0]))out=out.slice(0,a)+v+out.slice(b);
 return {html:out,reason:edits.length?'Applied':'Already optimized',...details,preloadsAdded:matching.length?0:variants.length};
}
