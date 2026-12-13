// A client registration, a live MCP session and a ready reply route are distinct states.
;(() => {
  'use strict'
  const panel=el('configModal'), main=el('cxBody'), entry=el('connectionButton')
  const tip=el('cxTip'), tabs=el('cxTabs'), esc=escapeHtml
  const notice=document.createElement('button')
  notice.id='cxTeamRequest'
  notice.type='button'
  notice.hidden=true
  notice.setAttribute('aria-haspopup','dialog')
  notice.setAttribute('aria-live','polite')
  entry.closest('.chat-topbar').after(notice)
  let snapshot={clients:[],sessions:[],bridges:[],team_requests:[],room:0}, tab='local', connected=false
  let version=0, loading=false, review=null
  const statuses={connected:'已连接',pending:'待授权',initializing:'初始化中',listening:'正在守候',offline:'已离线'}
  const badge=(s,ok=false)=>'<span class="cx-tag'+(ok?' good':'')+'">'+esc(s)+'</span>'
  const action=(text,id,act,style='')=>'<button type="button" class="cx-action '+style+'" data-action="'+act+'" data-id="'+esc(id)+'">'+esc(text)+'</button>'
  const card=(name,detail,options,mark,tail='')=>'<section class="cx-row"><div class="cx-line"><div><div class="cx-name">'+esc(name)+' '+mark+'</div><p>'+esc(detail)+'</p></div><div class="cx-actions">'+options+'</div></div>'+tail+'</section>'
  const current=()=>state.rooms.find(r=>r.id===state.currentRoomId)?.name || '当前群'
  const inRoom=()=>state.roomMembers[state.currentRoomId]||[]
  const members=()=>inRoom().filter(id=>id!=='User' && id!=='System')
  const count=()=>snapshot.sessions.filter(s=>s.status==='pending').length+snapshot.team_requests.filter(r=>r.status==='pending').length
  const teamKey=r=>JSON.stringify([r.id,r.room,r.base_room,r.code,r.status,r.label,r.agent,r.name,r.routing,r.auto_join])
  const teamById=id=>snapshot.team_requests.find(r=>r.id===id&&r.until>Date.now())
  const roomTitle=id=>'群 #'+id+(state.rooms.find(r=>r.id===id)?.name?' · '+state.rooms.find(r=>r.id===id).name:'')
  function teamReviewValid(){
    if(!review?.team)return true
    const r=teamById(review.id)
    return r&&teamKey(r)===review.team&&review.room===state.currentRoomId
      &&(review.type!=='team_approve'||(r.status==='pending'&&r.room===state.currentRoomId))
  }
  function invalidateTeamReview(){
    review=null
    tip.textContent='临时申请已变更或到期，请重新核对。'
  }
  function status(agent){
    if (!connected || snapshot.room!==state.currentRoomId) return ''
    const peers=snapshot.sessions.filter(p=>p.agent===agent && p.room===state.currentRoomId)
    if(peers.some(p=>p.status==='listening')) return 'MCP 正在守候'
    if(snapshot.bridges.some(b=>b.agent===agent && b.enabled))return '本群已启用接话'
    if(peers.some(p=>p.status==='connected'))return 'MCP 已连接'
    return ''
  }
  function indicator(){
    const n=count(), active=snapshot.sessions.filter(s=>['connected','listening'].includes(s.status)).length
    const b=entry.querySelector('b')
    b.hidden=connected&&!n&&!active
    b.textContent=connected?(n||active||''):'!'
    entry.dataset.status=!connected?'lost':n?'pending':'ready'
    entry.title=!connected?'本地服务已断开，正在重连':n?n+' 个连接申请待处理':'连接中心 · '+active+' 个 MCP 会话在线'
    entry.setAttribute('aria-label',entry.title)
    tabs.querySelector('[data-tab="sessions"]').textContent='连接申请'+(n?' ('+n+')':'')
    const pending=snapshot.team_requests.filter(r=>r.status==='pending'&&r.room===state.currentRoomId&&r.until>Date.now())
    notice.hidden=!connected||!pending.length
    if(!notice.hidden){
      const r=pending[0]
      notice.dataset.id=r.id
      const text='<span><strong>本群有 '+pending.length+' 个协作申请</strong><bdi>'+esc(r.label)+'</bdi> · 配对码 '+esc(r.code)+'</span><em>核对申请 →</em>'
      if(notice.innerHTML!==text)notice.innerHTML=text
    }else delete notice.dataset.id
  }
  function online(ok){
    connected=ok
    indicator()
    if(!ok){tip.textContent='本机服务已断开，正在重连…';renderMembers()}
    else {tip.textContent='';refresh()}
  }
  async function refresh(){
    const room=state.currentRoomId, serial=++version
    if(room!==snapshot.room)notice.hidden=true
    try{
      const res=await api('/api/connections?room='+encodeURIComponent(room))
      if(room!==state.currentRoomId||serial!==version)return
      const old=snapshot
      const now=Date.now()
      res.team_requests=(res.team_requests||[]).filter(r=>r.seconds>0&&['pending','active'].includes(r.status))
        .map(r=>({...r,until:now+r.seconds*1000}))
      snapshot=res
      indicator()
      const teamChanged=JSON.stringify(old.team_requests.map(teamKey))!==JSON.stringify(res.team_requests.map(teamKey))
      const changed=JSON.stringify(old.sessions.map(p=>[p.id,p.status,p.room,p.agent]))!==JSON.stringify(res.sessions.map(p=>[p.id,p.status,p.room,p.agent]))
        || JSON.stringify(old.bridges)!==JSON.stringify(res.bridges) || old.room!==room
      if(changed && !el('memberList').contains(document.activeElement))renderMembers()
      if(panel.open && (changed || teamChanged || old.port!==res.port || JSON.stringify(old.clients)!==JSON.stringify(res.clients))){
        if(review && review.type==='approve' && !res.sessions.some(s=>s.id===review.id && s.status==='pending'))review=null
        if(!teamReviewValid())invalidateTeamReview()
        if(!review)paint()
      }
      return true
    }catch(e){if(panel.open)tip.textContent='无法读取连接状态，请检查本机服务。'}
  }
  const command=(action,params={})=>api('/api/connections',{method:'POST',
    headers:{'Content-Type':'application/json','X-WarRoom-UI':'1'},
    body:JSON.stringify({action,room:state.currentRoomId,...params})})
  function local(){
    const rows=[...snapshot.clients].sort((a,b)=>Number(b.registered)-Number(a.registered)||Number(b.detected)-Number(a.detected))
    const found=rows.filter(c=>c.detected)
    function row(c){
      const bits=[]
      if(c.stdio_count)bits.push(c.stdio_count+' 个标准输入输出服务')
      if(c.ports.length)bits.push('本机端口 '+c.ports.join('、'))
      const info=c.registered?'在对应客户端启用 AI-WarRoom 并重载 MCP。':c.editable?'可添加 AI-WarRoom 工具。':c.reason
      const act=c.owned && c.editable?action('移除配置',c.id,'remove'):c.editable&&!c.registered?action('申请连接',c.id,'register','primary'):''
      return card(c.name,[bits.join(' · '),info].filter(Boolean).join('。'),act+action('查看配置',c.id,'snippet'),badge(c.registered?'已配置':c.detected?'已发现':'未发现',c.registered))
    }
    const missing=rows.filter(c=>!c.detected)
    return '<h3>本机发现 '+found.length+' 份客户端配置</h3><p class="cx-lead">只读取支持的 MCP 配置。端口来自已登记的本机服务。通过标准输入输出连接的客户端无需开放端口。</p>'+
      found.map(row).join('')+(missing.length?'<details'+(!found.length?' open':'')+'><summary>其他客户端 · '+missing.length+'</summary>'+missing.map(row).join('')+'</details>':'')+
      '<div class="cx-explain">添加配置后，由客户端发起握手。请在「连接申请」中选择可访问的群聊和权限。支持 HTTP 的客户端也可使用上方地址。</div>'
  }
  function timeLeft(r){
    const seconds=Math.max(0,Math.ceil((r.until-Date.now())/1000))
    const clock=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
    return (r.status==='pending'?'申请':'授权')+'剩余 '+clock.map(n=>String(n).padStart(2,'0')).join(':')
  }
  function tickTeam(){
    const rows=snapshot.team_requests
    if(!rows.length)return
    const now=Date.now()
    if(rows.some(r=>r.until<=now)){
      snapshot.team_requests=rows.filter(r=>r.until>now)
      indicator()
      if(!teamReviewValid())invalidateTeamReview()
      if(panel.open&&tab==='sessions'&&!review)paint()
      refresh()
    }
    if(panel.open&&tab==='sessions'){
      for(const node of main.querySelectorAll('[data-team-time]')){
        const r=teamById(node.dataset.teamTime)
        if(r)node.textContent=timeLeft(r)
      }
    }
  }
  function teamFacts(r){
    return '<div class="cx-team-head"><strong>配对码 <bdi class="cx-team-code">'+esc(r.code)+'</bdi></strong>'+
      '<span data-team-time="'+esc(r.id)+'">'+timeLeft(r)+'</span></div>'+
      '<dl class="cx-team-facts">'+
      [['目标群',roomTitle(r.room)],['原授权群',roomTitle(r.base_room)],['协作名',r.label],
        ['客户端',r.name],['成员',r.agent]].map(([k,v])=>'<dt>'+k+'</dt><dd><bdi>'+esc(v)+'</bdi></dd>').join('')+'</dl>'
  }
  function teamRequests(){
    if(!snapshot.team_requests.length)return ''
    const rank=r=>(r.status==='pending'?0:2)+(r.room===state.currentRoomId?0:1)
    const rows=[...snapshot.team_requests].sort((a,b)=>rank(a)-rank(b))
    return '<h3>临时协作授权</h3><p class="cx-lead">当前在 '+esc(roomTitle(state.currentRoomId))+'。请切换到目标群，核对原窗口的 6 位配对码和协作名后再批准。原授权保持不变。</p>'+
      rows.map(r=>{
        const pending=r.status==='pending', here=r.room===state.currentRoomId
        const primary=here?action('审核并批准',r.id,'team_approve','primary'):action('切换到群 #'+r.room,r.id,'team_switch','primary')
        return '<section class="cx-team-card">'+teamFacts(r)+
          (!pending?'<p>仅限目标群任务。'+(r.auto_join?'已自动加入，无需重试。':'请在原窗口用相同协作名重试 join。')+'</p>':
            r.auto_join?'<p>核对并批准后，原窗口将自动加入协作。</p>':'')+
          '<div class="cx-line">'+badge(pending?'待批准':'临时授权中',!pending)+
          '<div class="cx-actions">'+(pending?primary:'')+action(pending?'拒绝':'撤销临时授权',r.id,'team_revoke')+'</div></div></section>'
      }).join('')
  }
  function sessions(){
    const rows=[...snapshot.sessions].sort((a,b)=>Number(b.status==='pending')-Number(a.status==='pending'))
    return teamRequests()+'<h3>授权与会话</h3><p class="cx-lead">客户端名称由对方提供，请只批准你刚发起的连接。授权限于选定的一个群聊。</p>'+
      (!rows.length&&!snapshot.team_requests.length?'<div class="cx-empty">还没有连接申请<p>在客户端启用 AI-WarRoom 工具并重载 MCP，申请会自动出现在这里。</p>'+action('查看本机客户端','','local')+'</div>':'')+
      rows.map(s=>{
        const pending=s.status==='pending'
        let desc=[s.transport,s.client,s.id.slice(-6)].filter(Boolean).join(' · ')
        if(!pending)desc+=' · '+(state.rooms.find(r=>r.id===s.room)?.name||'群 #'+s.room)+' / '+s.agent+' · '+(s.write?'群聊与任务':'只读')+(s.remembered?' · 已记住':'')
        const controls=pending?action('审核',s.id,'approve','primary')+action('拒绝',s.id,'revoke'):action('撤销授权',s.id,'revoke')
        return card(s.name,desc,controls,badge(statuses[s.status],['connected','listening'].includes(s.status)))
      }).join('')+
      '<div class="cx-explain">连接成功后，客户端可按授权调用群聊与任务工具。要实时收到 @，请让客户端持续调用 warroom_wait_mention，或在「自动接话」中启用本群的客户端程序。</div>'
  }
  function answers(){
    const active=snapshot.bridges.filter(b=>inRoom().includes(b.agent))
    return '<h3>'+esc(current())+'</h3><p class="cx-lead">仅对本群生效。启用后，发给成员的 @ 和「立即接话」会调用已登录的本机程序。首次请求可能需要客户端登录或消耗额度。</p>'+
      active.map(b=>card(b.agent,b.busy?'正在处理请求':b.enabled?'已允许本群使用本机程序':b.available?'已找到程序，登录状态以实际回复为准。':'未找到受支持的命令行程序。可在成员设置中改用 API。',
      b.available?action(b.enabled?'停用':'启用接话',b.agent,b.enabled?'disable':'enable',b.enabled?'':'primary'):'',
      badge(b.busy?'处理中':b.enabled?'已启用':b.available?'可启用':'不可用',b.enabled))).join('')+
      (!active.length?'<div class="cx-empty">本群还没有支持本机自动接话的成员。</div>':'')+
      '<div class="cx-explain">优先交给正在守候的 MCP 客户端，然后使用本群启用的程序，最后按成员设置调用 API。只会选择一个通道。</div>'+
      action('管理群成员与 API','','members')
  }
  async function securityLog(){
    const revision=++securityRevision
    try {
      const {events,warning,key_warnings=[]}=await api('/api/security-events')
      if(tab!=='security'||revision!==securityRevision)return
      const labels={approve:'批准连接',revoke:'撤销或拒绝连接',warroom_post:'发送消息',warroom_task_create:'创建任务',warroom_task_update:'更新任务',warroom_team:'并行协作'}
      const causes={member_removed:'成员已移出',room_removed:'群聊已删除',scope_changed:'授权范围变更',team_only:'临时任务权限'}
      main.innerHTML='<h3>最近的 MCP 操作</h3><p class="cx-lead">仅保存在本机。显示最近 50 次授权、撤销和写入操作，记录不包含消息正文或密钥。</p>'+
        key_warnings.map(s=>'<div class="cx-explain">'+esc(s)+'</div>').join('')+
        (warning?'<div class="cx-explain">部分记录暂时无法保存，请检查数据目录权限。</div>':'')+
        (events.length?events.map(row=>{
          const room=state.rooms.find(r=>r.id===row.room)?.name||('群 #'+row.room)
          const details=[new Date(row.ts).toLocaleString('zh-CN',{hour12:false}),row.room&&room,row.agent,causes[row.cause],row.remembered?'已记住':'']
          return card(labels[row.action]||'连接变更',details.filter(Boolean).join(' · '),'',row.action==='approve'?badge(row.write?'可写':'只读',true):'')
        }).join(''):'<div class="cx-empty">暂无安全记录</div>')
    } catch(e) {
      if(tab==='security'&&revision===securityRevision)main.textContent='无法读取安全记录，请稍后刷新。'
    }
  }
  let securityRevision=0
  function paint(){
    el('cxEndpoint').textContent='http://127.0.0.1:'+(snapshot.port||location.port)+'/mcp'
    for(const b of tabs.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.tab===tab))
    if(tab==='security'){main.textContent='正在读取安全记录…';securityLog()}
    else main.innerHTML=({local,sessions,answers})[tab]()
    main.scrollTop=0
    el('cxRefresh').disabled=false
  }
  function setTab(key){
    review=null
    tab=key
    tip.textContent=''
    paint()
  }
  function open(){
    setTab(count()?'sessions':'local')
    if(!panel.open)panel.showModal()
    refresh()
  }
  async function request(id){
    return run(async()=>{
      setTab('local')
      if(!panel.open)panel.showModal()
      const fresh=await refresh()
      if(!panel.open||tab!=='local')return
      if(!fresh)throw Error('无法确认客户端当前状态，请稍后重试。')
      const client=snapshot.clients.find(c=>c.id===id)
      if(!client?.detected||!client.editable||client.registered)
        throw Error('当前客户端已配置或无法自动添加。请核对本机客户端列表。')
      await inspect('register',id)
    })
  }
  async function inspect(type,id){
    if(type==='team_switch'){
      const r=teamById(id)
      if(!r||!state.rooms.some(room=>room.id===r.room))throw Error('请刷新后核对目标群和配对码。')
      await selectRoom(r.room)
      await refresh()
      setTab('sessions')
      return
    }
    const c=snapshot.clients.find(v=>v.id===id)
    const s=snapshot.sessions.find(v=>v.id===id)
    const bridge=snapshot.bridges.find(v=>v.agent===id)
    const prev={type,id,room:state.currentRoomId}
    review=prev
    let heading='',content='',label='确认'
    if(type==='team_approve'||type==='team_revoke'){
      const r=teamById(id)
      if(!r){invalidateTeamReview();paint();return}
      prev.team=teamKey(r)
      if(!teamReviewValid()){invalidateTeamReview();paint();return}
      if(type==='team_approve'){
        heading='核对临时协作权限'
        content=teamFacts(r)+
          '<p>请核对原窗口显示的配对码。批准后，该连接可以查看目标群的全部任务、认领、汇报、交还和提交任务。群聊读写权限保持不变。</p>'+
          (r.routing==='connection'?'<p>客户端未区分对话，共享此连接的窗口可能共用任务权限。</p>':'')+
          '<p>最长 2 小时，断开即失效，不记住此授权。'+
          (r.auto_join?'批准后原窗口将自动加入，无需重新输入指令。':'批准后请回到原窗口，用相同名称重试 join。')+'</p>'
        label='批准临时协作'
      }else{
        heading=r.status==='pending'?'拒绝协作申请':'撤销临时协作'
        content=teamFacts(r)+'<p>将取消本次协作并交还该会话在目标群认领的任务。原授权保持不变。</p>'
        label=r.status==='pending'?'确认拒绝':'确认撤销'
      }
    }else if(type==='approve'){
      heading='批准 '+s.name+' 的申请'
      const suggestion=members().find(m=>(s.client+' '+s.name).toLowerCase().includes(m.toLowerCase()))
      content='<p>授权群聊　<strong>'+esc(current())+'</strong></p>'+
        '<label>以哪个成员的身份连接<select id="cxMember"><option value="">选择本群的 AI 成员</option>'+members().map(m=>'<option value="'+esc(m)+'" '+(suggestion===m?'selected':'')+'>'+esc(memberOf(m).display_name)+' · '+esc(m)+'</option>').join('')+'</select></label>'+
        '<p>批准后可读取本群聊天、附件信息和任务。请核对客户端及群聊。</p>'+
        '<label><input id="cxWrite" type="checkbox"> 允许发言、守候 @ 和修改任务</label>'+
        (s.transport==='stdio'?'<label><input id="cxRemember" type="checkbox"> 记住此客户端在本机的授权</label>':'')
      label='批准连接'
    }else if(type==='revoke'){
      heading=(s.status==='pending'?'拒绝申请':'撤销授权')+' · '+s.name
      content='<p>会话将断开，相关的本机授权会被移除。客户端配置和历史消息保留。</p>'
      label='确认断开'
    }else if(type==='enable'||type==='disable'){
      heading=(type==='enable'?'允许接话':'停用接话')+' · '+id
      content='<p>适用群聊　<strong>'+esc(current())+'</strong></p><pre>'+esc(bridge.program)+'</pre>'+
        (type==='enable'?'<p>收到请求后会把本群最近 20 条消息、公告和相关附件预览交给上述程序处理。它可能调用云端模型，并按该客户端已有权限运行。请确认程序来源及群聊内容适合分享。</p>':'<p>停止新的自动接话请求。已提交的请求仍可能完成。</p>')
      label=type==='enable'?'允许本群接话':'确认停用'
    }else{
      const {snippet}=await command('snippet',{id})
      if(prev!==review)return
      heading=c.name+' · '+(type==='snippet'?'配置片段':type==='remove'?'移除配置':'申请连接')
      content='<p>'+(type==='snippet'?'在客户端 MCP 设置中合并以下条目，请保留其余配置。':type==='remove'?'只移除 AI-WarRoom 添加的条目。要立即停止已授权的会话，请在「连接申请」撤销授权。':'会先备份该客户端的本机配置，再添加以下条目。客户端可能需要重新加载，申请不会自动获得群聊权限。')+'</p><pre id="cxCode">'+esc(snippet)+'</pre>'
      label=type==='snippet'?'复制配置':type==='remove'?'确认移除':'备份并添加'
    }
    main.innerHTML='<div class="cx-review"><h3>'+esc(heading)+'</h3>'+content+'<div class="cx-actions">'+action('返回','','back')+action(label,id,'confirm','primary')+'</div></div>'
    main.scrollTop=0
    el('cxRefresh').disabled=true
    main.querySelector('select,button')?.focus()
  }
  async function confirmReview(){
    const {id,type,room}=review
    if(room!==state.currentRoomId)throw Error('当前群已切换，请返回后重试。')
    if(type==='snippet'){
      await navigator.clipboard.writeText(el('cxCode').textContent)
      tip.textContent='已复制配置片段。'
      return
    }
    let act=type, opts={id,confirmed:true}
    if(review.team){
      if(!teamReviewValid()){invalidateTeamReview();paint();return}
      const r=teamById(id)
      Object.assign(opts,{room:r.room,code:r.code,base_room:r.base_room,label:r.label,routing:r.routing,auto_join:!!r.auto_join})
    }
    if(type==='approve'){
      if(!el('cxMember').value)throw Error('请先选择本群成员。')
      Object.assign(opts,{agent:el('cxMember').value,write:el('cxWrite').checked,remember:!!el('cxRemember')?.checked})
    }
    if(type==='enable'||type==='disable'){act='bridge';Object.assign(opts,{agent:id,enabled:type==='enable'})}
    await command(act,opts)
    review=null
    await refresh()
    paint()
    tip.textContent=type==='team_approve'?(opts.auto_join?'已批准，原窗口已自动加入。':'已批准。请在原窗口用相同名称重试 join。'):
      type==='register'?'已添加。请在客户端重载 MCP 并批准连接。':'已更新。'
  }
  async function run(fn){
    if(loading)return
    loading=true
    tip.textContent='正在处理…'
    try{await fn();if(tip.textContent==='正在处理…')tip.textContent=''}
    catch(e){tip.textContent=e.message}
    finally{loading=false}
  }
  entry.onclick=open
  notice.onclick=()=>run(async()=>{
    const id=notice.dataset.id, r=teamById(id)
    if(!r||r.status!=='pending'||r.room!==state.currentRoomId)return refresh()
    setTab('sessions')
    if(!panel.open)panel.showModal()
    await inspect('team_approve',id)
    await refresh()
  })
  el('cxClose').onclick=()=>panel.close()
  panel.onclose=()=>{review=null}
  tabs.onclick=e=>{if(e.target.dataset.tab&&!loading)setTab(e.target.dataset.tab)}
  el('cxRefresh').onclick=()=>run(async()=>{await command('discover');await refresh();paint();tip.textContent='检测完成。'})
  main.onclick=e=>{
    const b=e.target.closest('button[data-action]')
    if(!b)return
    const {action:act,id}=b.dataset
    if(act==='members'){panel.close();el('navAgents').click();return}
    if(act==='back'||act==='local'){setTab(act==='local'?'local':tab);return}
    run(()=>act==='confirm'?confirmReview():inspect(act,id))
  }
  window.WarRoomConnections={open,refresh,status,online,request}
  setInterval(tickTeam,1000)
  setInterval(()=>{if(!document.hidden && (panel.open || snapshot.sessions.length)) refresh()},12000)
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()})
})()

