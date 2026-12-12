// Read-only CDP audit; coverage is cumulative, not proof of criticality.
export async function startCssAudit(cdp,page){
 const sheets=new Map(),requests=new Map(),errors=[],snapshots=[];
 cdp.on('CSS.styleSheetAdded',({header})=>sheets.set(header.styleSheetId,header));
 cdp.on('Network.requestWillBeSent',e=>requests.set(e.requestId,{url:e.request.url,type:e.type,initiator:e.initiator,priority:e.request.initialPriority,start:e.timestamp,redirect:!!e.redirectResponse}));
 cdp.on('Network.responseReceived',e=>Object.assign(requests.get(e.requestId)||{},{status:e.response.status,mime:e.response.mimeType,timing:e.response.timing}));
 cdp.on('Network.loadingFinished',e=>Object.assign(requests.get(e.requestId)||{},{end:e.timestamp,bytes:e.encodedDataLength}));
 cdp.on('Network.loadingFailed',e=>Object.assign(requests.get(e.requestId)||{},{error:e.errorText,end:e.timestamp}));
 await cdp.send('DOM.enable');await cdp.send('CSS.enable');await cdp.send('CSS.startRuleUsageTracking');
 async function attempt(label){
  const timing=await page.evaluate(()=>({time:performance.now(),ready:document.readyState,viewport:[innerWidth,innerHeight],fonts:document.fonts.status}));
  const {result}=await cdp.send('Runtime.evaluate',{expression:'Array.from(document.querySelectorAll("body, body *")).filter(n=>{const r=n.getBoundingClientRect();if(r.width<=0||r.height<=0||r.bottom<=0||r.right<=0||r.top>=innerHeight||r.left>=innerWidth)return false;for(let p=n;p;p=p.parentElement){const s=getComputedStyle(p);if(s.display==="none"||s.visibility==="hidden"||Number(s.opacity)===0)return false;}return true;})',objectGroup:'css-audit'});
  const matches=[];let total=0;
  try{const props=await cdp.send('Runtime.getProperties',{objectId:result.objectId,ownProperties:true});const nodes=props.result.filter(p=>/^\d+$/.test(p.name)&&p.value?.objectId);total=nodes.length;await cdp.send('DOM.getDocument');
  for(const p of nodes.slice(0,100)){try{const {nodeId}=await cdp.send('DOM.requestNode',{objectId:p.value.objectId});if(!nodeId)throw Error('detached node');const {result:meta}=await cdp.send('Runtime.callFunctionOn',{objectId:p.value.objectId,functionDeclaration:'function(){return {id:this.id,tag:this.tagName,rect:this.getBoundingClientRect().toJSON(),font:getComputedStyle(this).fontFamily,connected:this.isConnected}}',returnByValue:true});if(!meta.value.connected)throw Error('detached node');const {node}=await cdp.send('DOM.describeNode',{nodeId});const m=await cdp.send('CSS.getMatchedStylesForNode',{nodeId});meta.value.backendNodeId=node.backendNodeId;const rule=x=>({sheet:x.rule.styleSheetId,selector:x.rule.selectorList?.text,range:x.rule.style?.range,selectorRange:x.rule.selectorList?.range,media:x.rule.media,origin:x.rule.origin});matches.push({...meta.value,rules:(m.matchedCSSRules||[]).map(rule),inherited:(m.inherited||[]).map(x=>(x.matchedCSSRules||[]).map(rule)),pseudo:(m.pseudoElements||[]).map(x=>({type:x.pseudoType,rules:(x.matches||[]).map(rule)}))});}catch(e){errors.push(String(e));}}
  }finally{await cdp.send('Runtime.releaseObjectGroup',{objectGroup:'css-audit'});}
  const visible={total};
  return {label,...timing,endTime:await page.evaluate(()=>performance.now()),totalVisible:visible.total,matched:matches,complete:visible.total>0&&visible.total<=100&&matches.length===visible.total};
 }
 async function snapshot(label){
 const attempts=[];let best;
 for(let i=0;i<3;i++){try{const s=await attempt(label);attempts.push({time:s.time,endTime:s.endTime,total:s.totalVisible,matched:s.matched.length,complete:s.complete});if(!best||s.complete||s.matched.length/Math.max(1,s.totalVisible)>best.matched.length/Math.max(1,best.totalVisible))best=s;if(s.complete)break;}catch(e){errors.push(String(e));attempts.push({error:String(e)});}}
 snapshots.push({...best,label,matched:best?.matched||[],complete:best?.complete===true,attempts});
 }
 async function finish(){
  const {ruleUsage}=await cdp.send('CSS.stopRuleUsageTracking');const stylesheets=[];
  for(const [id,h] of sheets){try{const {text}=await cdp.send('CSS.getStyleSheetText',{styleSheetId:id});const ranges=ruleUsage.filter(r=>r.styleSheetId===id&&r.used).map(r=>[r.startOffset,r.endOffset]).sort((a,b)=>a[0]-b[0]);let used=0,end=0;for(const [a,b] of ranges){used+=Math.max(0,b-Math.max(a,end));end=Math.max(end,b);}let httpText=null;const req=[...requests.entries()].reverse().find(([k,v])=>v.url===h.sourceURL&&v.status===200&&v.end&&!v.error);if(req)try{const b=await cdp.send('Network.getResponseBody',{requestId:req[0]});httpText=b.base64Encoded?Buffer.from(b.body,'base64').toString('utf8'):b.body;}catch(e){errors.push('HTTP body '+h.sourceURL+': '+String(e));}stylesheets.push({httpText,id,url:h.sourceURL,origin:h.origin,inline:h.isInline,text,characters:text.length,usedCharacters:used,imports:[...text.matchAll(/@import\s+([^;]+);/gi)].map(m=>m[1]),fontFaces:[...text.matchAll(/@font-face\s*\{([^}]+)\}/gi)].map(m=>m[1]),ranges});}catch(e){errors.push(String(e));}}
  const dependencies=await page.evaluate(()=>({navigation:performance.getEntriesByType('navigation').map(e=>e.toJSON()),resources:performance.getEntriesByType('resource').filter(e=>['link','css','script'].includes(e.initiatorType)||/\.(woff2?|ttf|otf)(\?|$)/i.test(e.name)).map(e=>e.toJSON()),links:[...document.querySelectorAll('link[rel],style,script[src]')].map(n=>({tag:n.tagName,url:n.href||n.src||null,rel:n.rel||null,media:n.media||null,async:n.async||false,defer:n.defer||false,disabled:n.disabled||false})),fonts:[...document.fonts].map(f=>({family:f.family,status:f.status,weight:f.weight,style:f.style,display:f.display}))}));
  return {snapshots,stylesheets,ruleUsage,dependencies,network:[...requests.values()],errors,limitations:['Coverage is cumulative across the probe, not critical CSS.','Geometry is sampled, capped at 100 nodes; matching rules are candidates, not cascade winners.','Import and font-face text scans are heuristic.','Network timestamps use CDP monotonic clock; resource timing uses navigation-relative milliseconds.']};
 }
 return {snapshot,finish};
}
