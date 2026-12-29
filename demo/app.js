const $=id=>document.getElementById(id)
const stamp=t=>new Date(t*1000).toISOString().slice(0,19).replace('T',' ')+' UTC'
let csrf, socket, selected, ticket=0, ideaTicket=0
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
  for(const source of analysis.sources||[])sourceLink(card,source)
}
function sourceLink(parent,source){
  let url
  try{url=new URL(source.url)}catch{return}
  if(url.protocol!=='https:')return
  const link=el(parent,'a',source.title||url.hostname)
  link.href=url.href
  link.rel='noopener noreferrer'
  link.target='_blank'
  return link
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
  for(const s of h.strategies) btn(lib,s.thesis+' · '+s.status,()=>{
    clearIdea()
    $('thought').value=s.original_idea
    return load(s.strategy_id)
  })
  el(lib,'h3','Ideas')
  for(const i of h.ideas.slice(0,6))btn(lib,i.text,()=>review(i))
  el(lib,'h3','Activity')
  const log=el(lib,'div');log.id='activity'
  for(const e of (await api('activity')).events.slice(-6).reverse())el(log,'p',stamp(e.time)+' · '+e.type+' '+(e.mode||''))
  if(!socket){
    socket=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/events')
    socket.onmessage=e=>{const event=JSON.parse(e.data);if(event.time>Date.now()/1000-5)el($('activity'),'p',stamp(event.time)+' · '+event.type)}
  }
}
home().catch(()=>{})
const examples={
  Biotech:'Biotech is going to be massive.',
  Valuation:'Anthropic is overvalued.',
  Risk:'I’m nervous about the market this month.',
  'Falling knife':'以太坊接飞刀',
  'Interest rates':'Interest rates will fall next year.',
  'AI power':'AI needs more electricity to power data centers.',
  'ETH now':'Buy $20 of ETH now',
  Dip:'If ETH drops 3% today, buy $100 of it.'
}
function clearIdea(){
  ++ideaTicket
  ++ticket
  selected=null
  $('answer').inert=false
  $('result').inert=false
  for(const id of ['answer','plans','result'])$(id).replaceChildren()
}
for(const [name,text] of Object.entries(examples)){
  const option=btn($('samples'),name,()=>{
    clearIdea()
    $('thought').value=text
    $('thought').focus()
  })
  option.title=text
}
$('thought').oninput=clearIdea
$('analyze').onclick=()=>run(async()=>{
  const text=$('thought').value.trim()
  if(!text)throw Error('Write an idea or choose an example first.')
  clearIdea()
  const current=ideaTicket
  const idea=await api('ideas',{text})
  if(current===ideaTicket)review(idea)
},$('analyze'))

function fields(parent,entries){
  const list=el(parent,'dl','','facts')
  for(const [label,value] of Object.entries(entries)){
    if(value==null || value==='')continue
    const pair=el(list,'div')
    el(pair,'dt',label)
    el(pair,'dd',value)
  }
  if(!list.childElementCount)list.remove()
}
const dollars=value=>value==null?'—':String(value).startsWith('-')?'−$'+String(value).slice(1):'$'+value
const percent=value=>value==null?'—':Number(value).toLocaleString('en-US',{maximumFractionDigits:5})+'%'
const date=t=>stamp(t).slice(0,10)
function understood(root,idea){
  const u=idea.understood,a=idea.answers||{}
  el(root,'small',['What I heard',idea.intent,u.source].filter(Boolean).join(' · '))
  el(root,'p',u.thesis||idea.text,'thesis')
  fields(root,{
    Focus:a.focus,Asset:a.symbol||u.symbol,Direction:a.side||u.side,
    Amount:a.amount||(u.amount&&dollars(u.amount)),Entry:a.entry||(u.drop_pct&&percent(u.drop_pct)+' drop'),
    Reference:a.basis,Timing:a.timing||(u.today?'Today · UTC':a.horizon),Exit:a.exit,Mode:a.mode,
    Risk:a.risk,Frequency:a.frequency
  })
}

function research(root,data){
  root.replaceChildren()
  el(root,'h3','Research notes')
  for(const asset of data.assets||[]){
    const block=el(root,'div','','research-item')
    const plan=asset.plan
    el(block,'strong',[plan.symbol,asset.title,plan.mode].join(' · '))
    el(block,'p',asset.rationale)
    const limit=asset.limitation||asset.limitations||asset.proxy_limit
    if(limit)el(block,'p',Array.isArray(limit)?limit.join(' '):limit,'note')
    const coverage=asset.coverage?.length===2
      ? asset.coverage.map(date).join(' – ')+' UTC' : 'History unavailable'
    const exchange=asset.testnet_enabled?'Testnet supported'
      : asset.market_listed==null?'Listing unverified'
      : asset.market_listed?'Listed · execution unavailable':'No testnet listing'
    el(block,'div',[asset.source,coverage,exchange].filter(Boolean).join(' · '),'note')
  }
  if(!data.assets?.length)el(root,'p','No related assets were found.')
  const news=el(root,'div','','headlines')
  el(news,'small','Related news')
  for(const article of data.news||[]){
    const line=el(news,'div')
    if(!sourceLink(line,article))el(line,'span',article.title)
    el(line,'div',[article.source,article.published_at&&stamp(article.published_at)].filter(Boolean).join(' · '),'note')
  }
  if(!data.news?.length)el(news,'p','No recent headlines available.','note')
}

function review(idea){
  clearIdea()
  const current=ideaTicket
  $('thought').value=idea.text
  const root=$('answer'),base='ideas/'+idea.idea_id+'/'
  understood(root,idea)
  const q=idea.question
  if(q){
    el(root,'h3',q.question)
    const row=el(root,'div','','row')
    async function answer(value){
      if(!value.trim())throw Error('Choose an option or enter your answer.')
      root.inert=true
      try{
        const next=await api(base+'answers',{field:q.field,answer:value.trim()})
        if(current===ideaTicket)review(next)
      }finally{if(current===ideaTicket)root.inert=false}
    }
    for(const option of q.options)btn(row,option,()=>answer(option))
    const input=el(row,'input');input.placeholder='Other';input.maxLength=200
    input.setAttribute('aria-label','Your answer')
    const save=btn(row,'Save',()=>answer(input.value))
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)save.click()}
  }
  const insight=document.createElement('div'),notes=document.createElement('div')
  btn(root,'See proposals →',async()=>{
    const {strategies}=await api(base+'strategies',{})
    if(current!==ideaTicket)return
    if(!strategies?.length)throw Error('No proposals yet. Try another answer.')
    const first=strategies[0]
    const compare=strategies.length>1
    if(compare)showChoices(strategies,base)
    else $('plans').replaceChildren()
    await load(first.strategy_id,compare?'plans':'result')
  },'primary')
  btn(root,'Research',async()=>{
    const data=await api(base+'research',{})
    if(current!==ideaTicket)return
    renderAnalysis(insight,data.analysis)
    research(notes,data)
    notes.scrollIntoView({block:'nearest'})
  })
  root.append(insight,notes)
  renderAnalysis(insight,idea.analysis)
}

function stressTable(root,exposure){
  if(!exposure?.scenarios?.length)return
  const block=el(root,'section','','stress')
  el(block,'small','What if the market falls?')
  el(block,'p',[exposure.basis,exposure.positions+' positions',dollars(exposure.amount)+' exposure'].join(' · '),'note')
  el(block,'p','Negative losses indicate gains.','note')
  const table=el(block,'table')
  const labels=el(table,'tr')
  for(const label of ['Market drop','Estimated loss','Half exposure loss'])el(labels,'th',label)
  for(const row of exposure.scenarios){
    const tr=el(table,'tr')
    for(const value of [percent(row.drop_pct),dollars(row.loss),dollars(row.half_loss)])el(tr,'td',value)
  }
}

function showChoices(strategies,base){
  const root=$('plans')
  root.replaceChildren()
  el(root,'h3','Compare the proposals')
  el(root,'p','Select a plan to inspect or edit it. This 30-day comparison uses the original proposals.','note')
  const list=el(root,'div','','choices')
  const targets=strategies.map(s=>{
    const choice=btn(list,'',()=>load(s.strategy_id),'choice')
    choice.dataset.id=s.strategy_id
    const heading=el(choice,'span','','choice-title')
    el(heading,'strong',s.thesis)
    el(heading,'span',[s.plan.symbol,s.plan.mode,s.plan.mode==='Watch'?null:dollars(s.plan.amount)].filter(Boolean).join(' · '))
    el(choice,'span',s.assumptions[0],'reason')
    const stats=el(choice,'span','Loading history…','stats')
    return stats
  })
  const extras=el(root,'div')
  root.insertBefore(extras,list)
  // The cards and the first strategy stay usable while price histories load.
  api(base+'comparison',{strategy_ids:strategies.map(s=>s.strategy_id)}).then(data=>{
    if(!list.isConnected)return
    targets.forEach((stats,i)=>{
      const row=data.rows?.[i],s=strategies[i]
      if(!row||row.symbol!==s.plan.symbol||row.mode!==s.plan.mode||row.title!==s.thesis||
        (row.strategy_id&&row.strategy_id!==s.strategy_id)||(row.version&&row.version!==s.version)){
        stats.textContent='Comparison unavailable for this version.'
      }else if(row.error){
        stats.textContent='History unavailable · '+row.error
      }else{
        stats.textContent=[
          percent(row.total_return_pct)+' return',percent(row.max_drawdown_pct)+' max drawdown',
          row.trigger_days+' trigger days',row.trade_count+' trades',row.source
        ].filter(Boolean).join(' · ')
      }
    })
    stressTable(extras,data.exposure)
  }).catch(()=>{
    for(const stats of targets)stats.textContent='Comparison unavailable. Open the plan to replay it separately.'
  })
}

function condition(c){
  if(!c)return 'None'
  if(c.op==='not')return 'Not ('+condition(c.children[0])+')'
  if(c.op==='all'||c.op==='any')return c.children.map(condition).join(c.op==='all'?' and ':' or ')
  return {
    now:'Immediately',friday:'Fridays only',drop:percent(c.value)+' drop',
    below:'At or below '+dollars(c.value),above:'At or above '+dollars(c.value),
    rsi_below:'RSI('+c.period+') below '+c.value,rsi_recovery:'RSI('+c.period+') crosses above '+c.value,
    bounce:'Recover '+percent(c.value)+' from the '+c.period+'-bar low',
    above_sma:'Above the '+c.period+'-bar moving average',
    volume:'Volume above '+c.value+'× the '+c.period+'-bar average',
    breakout:'Above the previous '+c.period+' highs'
  }[c.op]||c.op
}
function duration(minutes){
  if(minutes%1440===0)return minutes/1440+' days'
  if(minutes%60===0)return minutes/60+' hours'
  return minutes+' minutes'
}
function hasDrop(entry){
  return entry?.op==='drop'||entry?.children?.some(hasDrop)
}
function planOverview(root,s){
  const p=s.plan
  const reference=p.basis==='instruction'
    ? 'Instruction quote · '+dollars(p.reference)+(p.reference_time?' · '+stamp(p.reference_time):'')
    : 'UTC day open'
  const watch=p.mode==='Watch'
  el(root,'small',p.mode+' · V'+s.version+' · '+s.status)
  el(root,'h3',watch?'Watch '+p.symbol:p.side.toUpperCase()+' $'+p.amount+' of '+p.symbol)
  el(root,'p',s.assumptions[0])
  fields(root,{
    [watch?'Alert':'Entry']:condition(p.entry),
    Reference:hasDrop(p.entry)?reference:null,
    Schedule:p.installments>1?p.installments+' parts · every '+p.interval_days+' days':null,
    Exit:!watch&&p.exit_minutes?duration(p.exit_minutes):null,
    Stop:!watch&&p.stop_pct?percent(p.stop_pct):null,
    Target:!watch&&p.take_pct?percent(p.take_pct):null,
    Deadline:p.expires_at?stamp(p.expires_at):null
  })
  const details=el(root,'details')
  el(details,'summary','Full rules and assumptions')
  for(const line of s.assumptions.slice(1))el(details,'p',line)
  el(details,'pre',JSON.stringify(p,null,2))
}
function renderDiff(root,versions,version){
  const previous=versions?.find(s=>s.version===version-1)?.plan
  const current=versions?.find(s=>s.version===version)?.plan
  if(!previous||!current)return
  const changes=el(root,'section','','changes')
  el(changes,'small','Changes · V'+(version-1)+' → V'+version)
  const format=(key,value)=>{
    if(value==null)return 'None'
    if(key==='entry')return condition(value)
    if(key==='amount')return dollars(value)
    if(key==='exit_minutes')return duration(value)
    if(key.endsWith('_pct'))return percent(value)
    return String(value)
  }
  for(const [key,value] of Object.entries(current)){
    if(JSON.stringify(previous[key])===JSON.stringify(value))continue
    const line=el(changes,'div')
    el(line,'strong',key.replaceAll('_',' ')+' ')
    el(line,'span',format(key,previous[key])+' → '+format(key,value))
  }
  if(changes.childElementCount===1)el(changes,'div','No rules changed. Try another instruction.')
}
function editor(root,save,replay,p){
  const box=el(root,'div','','editor')
  el(box,'small','Edit a copy of this version')
  const suggestions=el(box,'div','','row')
  const edit=el(box,'div','','row')
  const input=el(edit,'input')
  input.placeholder='Describe a change'
  input.setAttribute('aria-label','Edit instruction')
  input.maxLength=300
  for(const prompt of ['Make it safer','Double the amount','Add a stop loss','Show the opposite','Only on Fridays']){
    btn(suggestions,prompt,()=>{input.value=prompt;input.focus()})
  }
  const apply=btn(edit,'Edit & replay',()=>{
    if(!input.value.trim())throw Error('Choose a change or describe one.')
    return save({instruction:input.value.trim()},true)
  },'primary')
  input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)apply.click()}
  const row=el(box,'div','','row')
  if(p.mode!=='Watch'){
    const amt=el(row,'input')
    amt.value=p.amount
    amt.setAttribute('aria-label','Amount')
    amt.inputMode='decimal'
    btn(row,'Save amount',()=>save({patch:{amount:amt.value.trim()}}))
  }
  btn(row,'Replay 30 days',replay,'primary')
}

async function load(id,scrollTo='result',warning=''){
  const t=++ticket,root=$('result')
  selected=id
  root.inert=false
  root.replaceChildren()
  el(root,'p','Opening plan…','note')
  for(const b of $('plans').querySelectorAll('.choice'))b.setAttribute('aria-pressed',String(b.dataset.id===id))
  const base='strategies/'+id+'/'
  let data
  try{data=await api('strategies/'+id)}
  catch(e){
    if(t!==ticket)return
    root.replaceChildren()
    el(root,'p','Plan unavailable. '+e.message)
    btn(root,'Retry',()=>load(id))
    return
  }
  if(t!==ticket)return
  const {strategy:s,backtest,versions}=data,p=s.plan
  const body={version:s.version,strategy_id:id}
  root.replaceChildren()
  planOverview(root,s)
  renderDiff(root,versions,s.version)
  if(warning)el(root,'p',warning,'warning')
  if(s.analysis)renderAnalysis(el(root,'div'),s.analysis)

  // A write is always bound to the version the user inspected, even across tab switches.
  async function write(action,payload={},rerun=false){
    if(t!==ticket||root.inert)return
    root.inert=true
    const key=action==='activate'?{confirmed_version:s.version,idempotency_key:crypto.randomUUID()}:{}
    let next,notice=''
    try{
      next=await api(base+action,{...body,...payload,...key})
      if(rerun&&t===ticket){
        try{await api(base+'backtest',{strategy_id:id,version:next.version})}
        catch(e){notice='Version saved. Replay unavailable. '+e.message}
      }
    }finally{if(t===ticket)root.inert=false}
    if(t!==ticket)return
    await load(id,'result',notice)
    if(!['versions','backtest'].includes(action))await home()
  }
  if(['READY','AWAITING_CONFIRMATION'].includes(s.status)){
    editor(root,(patch,rerun)=>write('versions',patch,rerun),()=>write('backtest'),p)
  }
  if(backtest){
    el(root,'h3','30-day historical replay')
    fields(root,{
      Return:percent(backtest.total_return_pct),'P&L':dollars(backtest.profit_loss),
      'Max drawdown':percent(backtest.max_drawdown_pct),'Trigger days':backtest.trigger_days,Trades:backtest.trade_count
    })
    if(backtest.curve?.length>1)chart(root,backtest.curve.map(x=>+x.equity))
    el(root,'p',[backtest.source,backtest.interval,'Historical account equity'].filter(Boolean).join(' · '),'note')
    const notes=el(root,'details')
    el(notes,'summary','Replay assumptions')
    for(const line of backtest.assumptions)el(notes,'p',line)
    if(s.status==='AWAITING_CONFIRMATION'){
      if(s.execution_readiness)el(root,'p','Testnet · '+s.execution_readiness.reason_code+' · 1× required')
      if(p.mode!=='Testnet'||s.execution_readiness?.ready)
        btn(root,'Confirm '+p.mode+' · v'+s.version,()=>write('activate'),'primary')
    }
  }
  for(const cmd of ({ACTIVE:['pause','cancel'],PAUSED:['resume','cancel'],MONITORING:['close']}[s.status]||[]))
    btn(root,cmd,()=>write(cmd))
  const explanation=document.createElement('div')
  btn(root,'Ask why',async()=>{
    const d=await api(base+'explain',body)
    if(selected!==id || t!==ticket)return
    explanation.replaceChildren()
    el(explanation,'p',d.summary)
    renderAnalysis(el(explanation,'div'),d.analysis)
    const details=el(explanation,'details')
    el(details,'summary','Fills, checks and events')
    el(details,'pre',JSON.stringify({fills:d.fills,last_check:d.last_check,events:d.events},null,2))
    explanation.scrollIntoView({block:'nearest'})
  })
  btn(root,'Refresh',async()=>{await load(id);await home()})
  root.append(explanation)
  $(scrollTo).scrollIntoView({block:'start'})
}
