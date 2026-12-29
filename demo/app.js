const $=id=>document.getElementById(id)
const stamp=t=>new Date(t*1000).toISOString().slice(0,19).replace('T',' ')+' UTC'
let csrf, socket, selected, ticket=0
function el(parent,tag,text,cls){
  const n=document.createElement(tag)
  n.textContent=text??''
  if(cls)n.className=cls
  parent.append(n)
  return n
}
function btn(parent,label,fn,cls='light'){
  const b=el(parent,'button',label,cls)
  b.onclick=()=>run(fn,b)
  return b
}
async function run(fn,b){
  if(b)b.disabled=true
  $('status').textContent='Working…'
  try{await fn();$('status').textContent=''}
  catch(e){$('status').textContent=e.message}
  finally{if(b)b.disabled=false}
}
async function api(path,body,method='POST'){
  const res=await fetch('/api/'+path,body?{method,body:JSON.stringify(method==='PUT'?body:{request_id:crypto.randomUUID(),...body}),headers:{'Content-Type':'application/json','X-CSRF-Token':csrf||''}}:{})
  if(!res.ok){
    const error=await res.json().catch(()=>({}))
    throw Error(error.detail?.execution_readiness?.reason_code || (typeof error.detail==='string'?error.detail:'Check the form or retry later. HTTP '+res.status))
  }
  return res.json()
}
const lens=$('investor'), philosophy=$('philosophy'), saveLens=$('save-lens')
let savedProfile={}, savingLens=false
function lensChanged(){
  return lens.value!==(savedProfile.investor||'') ||
    (lens.value==='Custom' && philosophy.value.trim()!==(savedProfile.philosophy||''))
}
function showLens(message){
  const custom=lens.value==='Custom'
  $('custom-lens').hidden=!custom
  philosophy.required=custom
  lens.disabled=philosophy.disabled=savingLens
  saveLens.disabled=savingLens || !lensChanged()
  $('analyze').disabled=savingLens || lensChanged()
  $('lens-hint').textContent=message || (lensChanged()
    ? 'Save this lens before exploring another idea.'
    : 'Choose a perspective to guide research. Your trading rules stay the same.')
}
function restoreLens(profile){
  savedProfile=profile||{}
  lens.value=savedProfile.investor||''
  philosophy.value=savedProfile.philosophy||''
  showLens()
}
$('perspective').oninput=()=>showLens()
$('perspective').onsubmit=e=>{
  e.preventDefault()
  if(savingLens || !lensChanged())return
  const patch={investor:lens.value||null}
  if(lens.value==='Custom'){
    patch.philosophy=philosophy.value.trim()
    if(!patch.philosophy){philosophy.focus();return showLens('Write your investing philosophy first.')}
  }
  run(async()=>{
    savingLens=true
    showLens('Saving…')
    try{
      const profile=await api('me/profile',patch,'PUT')
      savingLens=false
      restoreLens(profile)
      showLens('Saved. Previously displayed analysis stays with its original lens.')
    }catch(error){
      savingLens=false
      showLens('Could not save. Try again or return to your previous selection.')
      throw error
    }
  })
}
function renderAnalysis(root,analysis){
  root.replaceChildren()
  if(!analysis)return
  const card=el(root,'section','','analysis')
  el(card,'small',[analysis.investor,analysis.lens,analysis.source].filter(Boolean).join(' · '))
  if(analysis.summary)el(card,'p',analysis.summary)
  if(analysis.question)el(card,'strong',analysis.question)
  if(analysis.checks?.length){
    const list=el(card,'ul')
    for(const check of analysis.checks)el(list,'li',check)
  }
  if(analysis.indicators?.length)el(card,'p','Indicators to check · '+analysis.indicators.join(' · '))
  if(analysis.counterargument){
    el(card,'small','Counterpoint')
    el(card,'p',analysis.counterargument)
  }
  for(const source of analysis.sources||[]){
    let url
    try{url=new URL(source.url)}catch{continue}
    if(url.protocol!=='https:')continue
    const link=el(card,'a',source.title||url.hostname)
    link.href=url.href
    link.rel='noopener noreferrer'
    link.target='_blank'
  }
}
function chart(root,values){
  const lo=Math.min(...values),hi=Math.max(...values)
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('viewBox','0 0 500 180')
  const line=document.createElementNS(svg.namespaceURI,'polyline')
  line.setAttribute('points',values.map((v,i)=>[i*500/(values.length-1),165-(v-lo)*150/(hi-lo||1)]).join(' '))
  for(const [k,v] of Object.entries({fill:'none',stroke:'#b44520','stroke-width':'2.2'}))line.setAttribute(k,v)
  svg.append(line);root.append(svg)
}
api('preview').then(p=>{
  $('quote').textContent='$'+p.price
  chart($('plot'),p.bars.map(b=>b.close))
  $('time').textContent=p.source+' · 24 hours ending '+stamp(p.as_of)
}).catch(()=>{$('quote').textContent='Quote unavailable'})
$('auth').onsubmit=e=>{
  e.preventDefault()
  run(async()=>{await api('auth/'+e.submitter.value,Object.fromEntries(new FormData(e.target)));e.target.reset();await home()},e.submitter)
}
async function home(){
  const h=await api('me/home')
  csrf=h.csrf_token
  if(!savingLens && !lensChanged())restoreLens(h.profile)
  $('welcome').hidden=$('tape').hidden=true
  $('desk').hidden=$('library').hidden=false
  $('account').textContent=h.user.username+'  '
  btn($('account'),'Sign out',async()=>{await api('auth/logout',{});location.reload()})
  const lib=$('library');lib.replaceChildren()
  el(lib,'small','SIMULATION · CASH')
  el(lib,'h2','$'+Number(h.portfolio.accounts.find(a=>a.mode==='Simulation').cash).toFixed(2))
  el(lib,'h3','Saved plans')
  for(const s of h.strategies) btn(lib,s.thesis+' · '+s.status,()=>load(s.strategy_id))
  el(lib,'h3','Ideas')
  for(const i of h.ideas.slice(0,6))btn(lib,i.text,()=>review(i))
  el(lib,'h3','Activity')
  const log=el(lib,'div')
  for(const e of (await api('activity')).events.slice(-6).reverse())el(log,'p',stamp(e.time)+' · '+e.type+' '+(e.mode||''))
  if(!socket){
    socket=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/events')
    socket.onmessage=e=>{const event=JSON.parse(e.data);if(event.time>Date.now()/1000-5)el(log,'p',stamp(event.time)+' · '+event.type)}
  }
}
home().catch(()=>{})
for(const [name,text] of Object.entries({'ETH now':'Buy $20 of ETH now','Dip':'If ETH drops 3% today, buy $100 of it.','Biotech':'Biotech is going to be massive.','Valuation':'Anthropic is overvalued.','Risk':'I’m nervous about the market this month.'})){
  btn($('samples'),name,()=>{$('thought').value=text})
}
$('analyze').onclick=()=>run(async()=>review(await api('ideas',{text:$('thought').value})), $('analyze'))
function review(idea){
  ++ticket
  $('thought').value=idea.text
  const root=$('answer');root.replaceChildren();$('plans').replaceChildren();$('result').replaceChildren()
  const base='ideas/'+idea.idea_id+'/'
  el(root,'small',idea.intent+' · '+idea.understood.source)
  const q=idea.question
  if(q){
    el(root,'h3',q.question)
    const row=el(root,'div','','row')
    const answer=async value=>review(await api(base+'answers',{field:q.field,answer:value}))
    for(const option of q.options)btn(row,option,()=>answer(option))
    const input=el(row,'input');input.placeholder='Other'
    btn(row,'Save',()=>answer(input.value))
  }
  btn(root,'See proposals →',async()=>{
    const data=await api(base+'strategies',{})
    $('plans').replaceChildren()
    for(const s of data.strategies)btn($('plans'),s.thesis+' · '+s.plan.mode,()=>load(s.strategy_id))
    await load(data.strategies[0].strategy_id)
  },'primary')
  const insight=document.createElement('div')
  btn(root,'Research',async()=>{
    const data=await api(base+'research',{})
    renderAnalysis(insight,data.analysis)
    if(!data.analysis)el(insight,'p','No additional analysis is available for this idea.')
  })
  root.append(insight)
  renderAnalysis(insight,idea.analysis)
}
async function load(id){
  const t=++ticket
  const {strategy:s,backtest}=await api('strategies/'+id)
  if(t!==ticket)return
  selected=id
  const p=s.plan,root=$('result');root.replaceChildren()
  const base='strategies/'+id+'/',body={version:s.version,strategy_id:id}
  el(root,'small',p.mode+' · V'+s.version+' · '+s.status)
  el(root,'h3',p.side.toUpperCase()+' $'+p.amount+' of '+p.symbol)
  el(root,'p',s.assumptions.join(' '))
  el(root,'pre',JSON.stringify(p,null,2))
  if(s.analysis)renderAnalysis(el(root,'div'),s.analysis)
  const row=el(root,'div','','row')
  if(['READY','AWAITING_CONFIRMATION'].includes(s.status)){
    const amt=el(row,'input');amt.value=p.amount;amt.setAttribute('aria-label','Amount')
    btn(row,'Save amount',async()=>{await api(base+'versions',{...body,patch:{amount:amt.value}});await load(id)})
    btn(row,'Replay 30 days',async()=>{await api(base+'backtest',body);await load(id)},'primary')
  }
  if(backtest){
    el(root,'h3','30-day historical replay')
    el(root,'p',backtest.source+' · P&L $'+backtest.profit_loss+' · Drawdown '+backtest.max_drawdown_pct+'% · '+backtest.trigger_days+' trigger days')
    chart(root,backtest.curve.map(x=>+x.equity))
    el(root,'p',backtest.assumptions.join(' '))
    if(s.status==='AWAITING_CONFIRMATION'){
      if(s.execution_readiness)el(root,'p','Testnet · '+s.execution_readiness.reason_code+' · 1× required')
      if(p.mode!=='Testnet'||s.execution_readiness?.ready)btn(root,'Confirm '+p.mode+' · v'+s.version,async()=>{
        await api(base+'activate',{...body,confirmed_version:s.version,idempotency_key:crypto.randomUUID()});await load(id);await home()
      },'primary')
    }
  }
  for(const cmd of ({ACTIVE:['pause','cancel'],PAUSED:['resume','cancel'],MONITORING:['close']}[s.status]||[]))
    btn(root,cmd,async()=>{await api(base+cmd,body);await load(id);await home()})
  const explanation=document.createElement('div')
  btn(root,'Ask why',async()=>{
    const d=await api(base+'explain',body)
    if(selected!==id || t!==ticket)return
    explanation.replaceChildren()
    el(explanation,'p',d.summary)
    renderAnalysis(el(explanation,'div'),d.analysis)
    el(explanation,'pre',JSON.stringify({fills:d.fills,last_check:d.last_check,events:d.events},null,2))
  })
  btn(root,'Refresh',async()=>{await load(id);await home()})
  root.append(explanation)
  root.scrollIntoView({block:'start'})
}
