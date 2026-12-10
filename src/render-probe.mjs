import { chromium } from 'playwright';
import fs from 'node:fs/promises';
export async function probe(url,mode){
 const browser=await chromium.launch({args:['--no-sandbox']});
 try{
 const page=await browser.newPage({viewport:mode==='mobile'?{width:390,height:844}:{width:1350,height:940},isMobile:mode==='mobile',deviceScaleFactor:1});
 await page.addInitScript(()=>{
 const out=window.__seoProbe={shifts:[],samples:[],lcp:[]};
 const name=n=>n?.id?'#'+n.id:n?.tagName||null;
 try{new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)out.shifts.push({time:e.startTime,value:e.value,sources:e.sources.map(s=>({node:name(s.node),previous:s.previousRect.toJSON(),current:s.currentRect.toJSON()}))});}).observe({type:'layout-shift',buffered:true});}catch{}
 try{new PerformanceObserver(l=>{for(const e of l.getEntries())out.lcp.push({time:e.startTime,node:name(e.element),url:e.url});}).observe({type:'largest-contentful-paint',buffered:true});}catch{}
 const timer=setInterval(()=>{const s=document.querySelector('main .splide');if(!s)return;const r=s.getBoundingClientRect(),a=s.querySelector('.splide__slide.is-active')||s.querySelector('.splide__list > *'),b=a?.getBoundingClientRect();let visible=!!b&&b.width>0&&b.height>0&&b.bottom>0&&b.top<innerHeight&&b.right>0&&b.left<innerWidth;for(let n=a;n;n=n.parentElement){const c=getComputedStyle(n);if(c.visibility==='hidden'||c.display==='none'||Number(c.opacity)===0)visible=false;}
 out.samples.push({time:performance.now(),initialized:s.classList.contains('is-initialized'),height:r.height,slideHeight:b?.height,slide:name(a),visible,lazy:!!a?.closest('.bricks-lazy-hidden')});},100);setTimeout(()=>clearInterval(timer),15000);
 });
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000});await page.waitForTimeout(15000);
 return await page.evaluate(()=>window.__seoProbe);
 }finally{await browser.close();}
}
