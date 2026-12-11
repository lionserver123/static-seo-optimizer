import fs from 'node:fs/promises';
import path from 'node:path';
import {startCssAudit} from './critical-css-audit.mjs';
import { chromium } from 'playwright';
export async function probe(url,mode,screenshotDir){
 const browser=await chromium.launch({args:['--no-sandbox']});
 try{
 const page=await browser.newPage({viewport:mode==='mobile'?{width:390,height:844}:{width:1350,height:940},isMobile:mode==='mobile',deviceScaleFactor:1});
 const throttled=process.env.LH_PROBE_THROTTLE!=='false';
 const settings=mode==='mobile'?{latency:150,downloadThroughput:200000,uploadThroughput:93750,cpu:4}:{latency:40,downloadThroughput:1250000,uploadThroughput:625000,cpu:1};
 const cdp=await page.context().newCDPSession(page);await cdp.send('Network.enable');
 let audit,auditError;try{audit=await startCssAudit(cdp,page);}catch(e){auditError=String(e);}
 if(throttled){await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:settings.latency,downloadThroughput:settings.downloadThroughput,uploadThroughput:settings.uploadThroughput});await cdp.send('Emulation.setCPUThrottlingRate',{rate:settings.cpu});}
 await page.addInitScript(()=>{
 const out=window.__seoProbe={shifts:[],samples:[],lcp:[],slideChanges:[],resources:[],longTasks:[],events:[],geometry:[],styleDiffs:[],backgrounds:[],observerErrors:[]};
 const name=n=>n?.id?'#'+n.id:n?.tagName||null;
 try{new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)out.shifts.push({time:e.startTime,value:e.value,sources:e.sources.map(s=>({node:name(s.node),previous:s.previousRect.toJSON(),current:s.currentRect.toJSON()}))});}).observe({type:'layout-shift',buffered:true});}catch{}
 try{new PerformanceObserver(l=>{for(const e of l.getEntries())out.lcp.push({time:e.startTime,node:name(e.element),url:e.url,size:e.size,renderTime:e.renderTime,loadTime:e.loadTime});}).observe({type:'largest-contentful-paint',buffered:true});}catch{}
 performance.setResourceTimingBufferSize(5000);
 for(const type of ['resource','longtask'])try{new PerformanceObserver(l=>{for(const e of l.getEntries()){const target=type==='resource'?out.resources:out.longTasks;if(target.length<5000)target.push(e.toJSON());}}).observe({type,buffered:true});}catch(e){out.observerErrors.push(type+': '+e);}
 for(const event of ['DOMContentLoaded','load'])window.addEventListener(event,()=>out.events.push({event,time:performance.now()}),{once:true});
 const last=new Map(), backgrounds=new Map();
 const props=['display','visibility','opacity','position','width','height','minHeight','maxHeight','flexDirection','alignItems','justifyContent','alignSelf','padding','margin','gap','transform','overflow','backgroundImage','backgroundSize','backgroundPosition','fontSize','lineHeight'];
 let previous='';
 const timer=setInterval(()=>{const s=document.querySelector('main .splide');if(!s)return;const r=s.getBoundingClientRect(),a=s.querySelector('.splide__slide.is-active')||s.querySelector('.splide__list > *'),b=a?.getBoundingClientRect();let visible=!!b&&b.width>0&&b.height>0&&b.bottom>0&&b.top<innerHeight&&b.right>0&&b.left<innerWidth;for(let n=a;n;n=n.parentElement){const c=getComputedStyle(n);if(c.visibility==='hidden'||c.display==='none'||Number(c.opacity)===0)visible=false;}
 const active=name(a),index=a?.getAttribute('data-splide-index')||a?.getAttribute('data-id')||null,initialized=s.classList.contains('is-initialized'),key=JSON.stringify([active,index,initialized]);
 if(key!==previous){out.slideChanges.push({time:performance.now(),slide:active,index,initialized,visible});previous=key;}
 const nodes=[s,s.querySelector('.splide__track'),s.querySelector('.splide__list'),a,...(a?.querySelectorAll('*')||[])].filter(Boolean).slice(0,40);
 for(const [i,n] of nodes.entries()){const id=n.id?'#'+n.id:'slot:'+i+':'+n.tagName;const css=getComputedStyle(n),rect=n.getBoundingClientRect().toJSON(),style=Object.fromEntries(props.map(k=>[k,css[k]])),old=last.get(id),time=performance.now();
 if(!old||JSON.stringify(old.rect)!==JSON.stringify(rect)||old.initialized!==initialized){if(out.geometry.length<12000)out.geometry.push({time,id,initialized,rect});}
 const diff=Object.fromEntries(props.filter(k=>!old||old.style[k]!==style[k]).map(k=>[k,{before:old?.style[k]??null,after:style[k]}]));
 if(Object.keys(diff).length&&out.styleDiffs.length<12000)out.styleDiffs.push({time,id,initialized,diff});
 if(backgrounds.get(id)!==style.backgroundImage){out.backgrounds.push({time,id,initialized,image:style.backgroundImage});backgrounds.set(id,style.backgroundImage);}
 last.set(id,{rect,style,initialized});}
 out.samples.push({time:performance.now(),initialized:s.classList.contains('is-initialized'),height:r.height,slideHeight:b?.height,slide:name(a),visible,lazy:!!a?.closest('.bricks-lazy-hidden')});},100);setTimeout(()=>clearInterval(timer),45000);
 });
 const screenshots=[];let stop=false;let capture;
 if(screenshotDir){await fs.mkdir(screenshotDir,{recursive:true});capture=(async()=>{for(let i=0;i<18&&!stop;i++){await new Promise(r=>setTimeout(r,1500));if(stop)break;try{const time=await page.evaluate(()=>performance.now());const file='frame-'+String(i).padStart(2,'0')+'.jpg';const {data}=await cdp.send('Page.captureScreenshot',{format:'jpeg',quality:65,fromSurface:true,captureBeyondViewport:false});await fs.writeFile(path.join(screenshotDir,file),Buffer.from(data,'base64'));screenshots.push({time,endTime:await page.evaluate(()=>performance.now()),file});}catch(e){screenshots.push({error:String(e)});}}})();}
 try{await page.goto(url,{waitUntil:'commit',timeout:45000});if(audit)try{await page.waitForSelector('body',{state:'attached',timeout:15000});await audit.snapshot('early-dom');}catch(e){auditError=String(e);}await page.waitForLoadState('domcontentloaded',{timeout:45000});if(audit)try{await audit.snapshot('domcontentloaded');}catch(e){auditError=String(e);}await page.waitForTimeout(20000);}finally{stop=true;await capture;}
 const data=await page.evaluate(()=>({...window.__seoProbe,navigation:performance.getEntriesByType('navigation').map(e=>e.toJSON())}));
 let criticalCss;try{if(audit){await audit.snapshot('settled');criticalCss=await audit.finish();}}catch(e){auditError=String(e);}
 const groups=new Map();for(const r of data.resources){if(!groups.has(r.name))groups.set(r.name,[]);groups.get(r.name).push({startTime:r.startTime,requestStart:r.requestStart,responseEnd:r.responseEnd,initiatorType:r.initiatorType,transferSize:r.transferSize});}
 const duplicates=[...groups].filter(([,v])=>v.length>1).map(([url,entries])=>({url,entries}));
 let cls=0,session=0,first=-Infinity,prev=-Infinity;for(const s of [...data.shifts].sort((a,b)=>a.time-b.time)){if(s.time-prev>=1000||s.time-first>=5000){session=0;first=s.time;}session+=s.value;prev=s.time;cls=Math.max(cls,session);}
 return {...data,criticalCss,auditError,duplicates,screenshots,cls,throttled,settings:throttled?settings:null};
 }finally{await browser.close();}
}
