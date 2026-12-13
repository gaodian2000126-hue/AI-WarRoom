// Only an explicit desktop confirmation can turn a draft into a client task.
;(()=>{
"use strict";
const $=id=>document.getElementById(id);
const make=(tag,cls,...nodes)=>{
 const n=document.createElement(tag);n.className=cls;
 n.append(...nodes.filter(v=>v!==false&&v!=null));return n;
};
const div=(cls,...nodes)=>make("div",cls,...nodes);
const line=(...nodes)=>div("job-line",...nodes);
const hint=s=>make("p","job-hint",s);
const title=s=>make("h3","",s);
const label=(name,node)=>make("label","job-field",make("b","",name),node);
const text=(type,value="",placeholder="")=>{const a=make(type,"");a.value=value;a.placeholder=placeholder;return a};
const button=(s,fn,c="")=>{
 const b=make("button",c,s);b.type="button";
 b.onclick=async()=>{if(b.disabled)return;b.disabled=true;try{await fn(b)}catch(e){
   const d=b.closest("dialog"); if(d?.open)d.querySelector(".job-status").textContent=e.message;else showToast(e.message)
 }finally{b.disabled=false}};
 return b;
};
const check=(s,v=false)=>{const box=make("input","");box.type="checkbox";box.checked=v;return [make("label","job-check",box,s),box]};
const post=(room,action,data={})=>api("/api/rooms/"+room+"/dispatch",{method:"POST",headers:{"Content-Type":"application/json","X-WarRoom-UI":"1"},body:JSON.stringify({action,...data})});
function modal(heading){
 const d=make("dialog","dispatch-panel"),body=div("job-body"),status=div("job-status"),actions=line();
 d.setAttribute("aria-label",heading);status.setAttribute("role","status");
 const close=button("关闭",()=>d.close());
 d.append(make("header","",make("h2","",heading),close),body,make("footer","",status,actions));
 document.body.append(d);d.onclose=()=>d.remove();d.showModal();
 return {d,body,status,actions,close};
}
const names={Codex:"Codex CLI",DeepSeek:"DeepSeek Harness",Qwen:"Qwen CLI"};
const display=a=>memberOf(a).display_name||a;
const linkText=v=>v.link+" → "+v.target;
const matches=s=>/^(?:\/(?:协作|办公|交办|任务)|【交办】)/.test(s)||
 (/[@＠]/.test(s)&&(/分工|协作|一起做|交办|任务|客户端|工作目录|查找|找到|文件|路径|快捷方式|桌面|代码|运行|调试|修复|测试|核验|执行|整理|制作|编写|写一|帮我做|开发|生成|起草|修改|实现|检查|复核|优化|产出/.test(s)||s.match(/[@＠]/g).length>1));
async function history(){
 const room=state.currentRoomId;
 const {d,body,actions}=modal("本群交办记录");
 async function render(){
  const {runs}=await post(room,"history");if(!d.open)return;
  body.replaceChildren();
  if(!runs.length)body.append(title("还没有交办记录"),hint("在输入框填写目标，点「交办」即可指定一个或多个客户端。"));
  for(const r of runs){
   const stateName={running:"执行中",partial:"部分交付",review:"已提交",cancelled:"已停止",failed:"未交付",interrupted:"中断"}[r.status]||r.status;
   const card=div("job-card",line(title(stateName),hint(r.created.slice(0,16).replace("T"," "))));
   for(const i of r.items)card.append(div("job-task","#"+i.id+"　"+display(i.assignee)+"　"+({doing:"进行中",review:"待验收",todo:"待处理",done:"完成"}[i.status]||i.status)+"　"+i.title));
   card.append(hint(r.folder),line(button("打开交付目录",()=>post(room,"folder",{id:r.id})),button("复制路径",()=>copyText(r.folder,"交付目录已复制")),r.status==="running"&&button("停止任务",async()=>{
     await post(room,"stop",{id:r.id});await render();
   })));
   body.append(card)
  }
 }
 actions.append(button("刷新",render),button("返回群聊",()=>d.close(),"job-go"));
 await render();
}
let pending=false;
async function open(fromSend=false){
 if(pending||state.sending||document.querySelector("dialog.dispatch-panel"))return;
 if($("senderSelect").value!=="User")return showToast("请以群主身份交办。");
 if(state.pendingAttachments.length||state.replyToMsg)return showToast("请先处理引用和聊天附件，交办时可单独选择工作文件。");
 const room=state.currentRoomId,editor=$("msgInput"),goal=editor.value.trim();
 if(!goal){
   const {d,body,actions}=modal("交办新任务");
   const draft=text("textarea","","例如 @Codex 整理功能清单，@DeepSeek 复核遗漏并给出验收步骤");
   body.append(label("希望团队完成什么？",draft),hint("写上 @昵称 可以指定成员。不点名时由你在下一步选择。"));
   actions.append(button("交办记录",()=>{d.close();return history()}),button("选择成员",async()=>{
    if(!draft.value.trim())throw Error("请先填写任务。");
    if(state.currentRoomId!==room||editor.value.trim())throw Error("群聊或草稿已经变化，请重新打开。");
    editor.value=draft.value;editor.dispatchEvent(new Event("input",{bubbles:true}));d.close();d.remove();await open()
   },"job-go"));draft.focus();return;
 }
 let plan;pending=true;
 try{plan=await post(room,"plan",{text:goal})}catch(e){showToast(e.message);return}finally{pending=false}
 if(room!==state.currentRoomId||editor.value.trim()!==goal)return;
 const {d,body,status,actions,close}=modal("交办给客户端");
 const key=plan.key,call=(action,data={})=>post(room,action,{key,...data});
 const cards=div("job-cards"),review=make("select",""),rows=[];
 const rerender=()=>{
   const selected=rows.filter(r=>r.enabled.checked),last=review.value;
   review.replaceChildren(new Option("各自提交 · 同时执行",""));
   if(selected.length>1)for(const r of selected)review.add(new Option(display(r.agent)+" 最后复核汇总",r.agent));
   if(selected.length>1&&selected.some(r=>r.agent===last))review.value=last;
   review.disabled=selected.length<2;review.parentElement.hidden=review.disabled;
   for(const r of rows){r.field.hidden=!r.enabled.checked;r.card.classList.toggle("chosen",r.enabled.checked)}
   original.disabled=selected.length!==1;
   if(original.disabled)original.checked=false;
   start.textContent=selected.length>1?"确认分工并执行":"确认交办";
   start.disabled=!selected.length;
   showScope()
 };
 for(const a of plan.agents){
   const [lbl,enabled]=check(display(a.agent),a.available&&plan.selected.includes(a.agent));
   enabled.disabled=!a.available;enabled.dataset.agent=a.agent;
   const role=text("textarea",plan.roles[a.agent]||"","例如，检查遗漏并给出改进后的完整版本");role.maxLength=2000;role.dataset.role=a.agent;
   const field=label("具体分工",role);
   const card=div("job-card",lbl,hint(names[a.agent]+(a.available?"":" · 未检测到")),field);
   card.title=a.program||"请安装客户端后重新检测";
   enabled.onchange=rerender;rows.push({agent:a.agent,enabled,role,card,field});cards.append(card);
 }
 const [origBox,original]=check("允许这位成员在原目录操作和修改文件");
 const folder=text("input","","输入项目文件夹路径");folder.id="jobRoot";
 const fileList=div("job-files"),count=hint(""),scopeInfo=hint(""),fileBox=div("",count,fileList);
 let scan=null,link="",picking=false;
 function showScope(){
   fileBox.hidden=original.checked||!scan;
   origBox.hidden=!scan;
   scopeInfo.textContent=original.checked?"客户端可直接更改所选目录，修改不会经过项目合并审核。请确认范围并自行备份。":"默认每位成员使用独立工作目录。选中的文本会复制给每位成员，原文件保持不变。";
 }
 original.onchange=showScope;
 const clearScan=()=>{scan=null;fileList.replaceChildren();original.checked=false;showScope()};
 folder.oninput=clearScan;
 const scanNow=async()=>{
   clearScan(); const requested=folder.value.trim();
   const data=await call("scan",{root:requested});if(folder.value.trim()!==requested||!d.open)return;
   scan=data;folder.value=scan.root;
   const update=()=>count.textContent="已选 "+fileList.querySelectorAll("input:checked").length+" / 16 份文本 · 总计上限 96 KiB";
   for(const [i,v] of scan.files.entries()){
     const [line,box]=check(v.path);box.dataset.i=i;box.onchange=update;fileList.append(line);
   }
   update();showScope()
 };
 const bridge=window.chrome?.webview;
 const pick=button("选择文件夹",()=>{picking=true;bridge.postMessage("warroom-pick-project")});
 pick.hidden=!bridge?.postMessage;
 const picked=e=>{
  if(!picking||e.data?.type!=="warroom-project-picked")return;picking=false;
  if(!d.open||!e.data.path)return;folder.value=e.data.path;scanNow().catch(e=>status.textContent=e.message)
 };
 bridge?.addEventListener?.("message",picked);
 d.addEventListener("close",()=>bridge?.removeEventListener?.("message",picked));
 const dirs=make("details","job-section",make("summary","","添加项目文件或指定工作目录"),scopeInfo,line(folder,pick,button("扫描",scanNow)),origBox,fileBox);
 const links=make("select",""),proof=hint(""),linksRow=div("job-section",title("桌面快捷方式"),links,proof);
 const readLink=async()=>{
   const name=links.value;link="";proof.textContent="";
   if(!name)return;
   const info=await call("link",{name});
   if(links.value===name&&d.open){link=name;proof.textContent=linkText(info)+"。确认交办会把这两个路径发给选中的客户端和本群。"}
 };
 links.onchange=()=>readLink().catch(e=>status.textContent=e.message);
 async function lookup(){
   const {names}=await call("links");
   links.replaceChildren(new Option("不提供快捷方式路径",""),...names.map(n=>new Option(n,n)));
   const found=names.filter(n=>goal.toLowerCase().includes(n.slice(0,-4).toLowerCase())).sort((a,b)=>b.length-a.length);
   if(found.length){links.value=found[0];await readLink()}
 }
 const showLinks=button("查询桌面快捷方式",async b=>{linksRow.hidden=false;b.hidden=true;await lookup()});
 linksRow.hidden=true;
 const back=button("仅发聊天",async()=>{if(state.currentRoomId!==room||editor.value.trim()!==goal)throw Error("草稿已变化。");d.close();await sendCurrentMessage(true)});
 const start=button("确认交办",async()=>{
   status.textContent="";
   if(room!==state.currentRoomId||editor.value.trim()!==goal||state.sending||$("senderSelect").value!=="User")throw Error("群聊或草稿有变化，请重新确认。");
   if(links.value!==link)throw Error("请等待快捷方式解析完成或取消选择。");
   if(folder.value.trim()&&!scan)throw Error("请先扫描项目目录或清空路径。");
   const items=rows.filter(r=>r.enabled.checked).map(r=>({agent:r.agent,role:r.role.value.trim()}));
   if(items.some(i=>!i.role)){
     if(items.length===1)items[0].role="独立完成目标，提交成果和核验依据。";
     else throw Error("请填写每位成员的分工。")
   }
   const files=original.checked?[]:[...fileList.querySelectorAll("input:checked")].map(n=>scan.files[+n.dataset.i]);
   if(scan&&!original.checked&&!files.length)throw Error("请选择要复制的文件，或清空文件夹路径。");
   state.sending=true;close.disabled=back.disabled=true;d.oncancel=e=>e.preventDefault();
   try{
     await call("start",{confirmed:true,items,reviewer:review.value,files,root:scan?.root||"",link,direct:original.checked,writeConfirmed:original.checked});
     if(state.currentRoomId===room&&editor.value.trim()===goal){editor.value="";editor.dispatchEvent(new Event("input",{bubbles:true}))}
     d.close();showToast("已交办，进度和交付将回到本群。");
     if(state.currentRoomId===room)loadMessages(room).catch(()=>{});
   }finally{state.sending=false;close.disabled=back.disabled=false;d.oncancel=null}
 },"job-go");
 body.append(div("job-goal",goal),line(title("执行成员"),hint("可多选 · 每人一份任务")),cards,
    label("执行顺序",review),linksRow,showLinks,dirs,
    hint("本次会创建客户端任务，可能消耗额度。目标、分工和成果会在本群显示。客户端可按自身权限使用工具，工作目录不构成安全隔离。请留意客户端的审批提示。"));
 if(plan.unsupported.length)body.prepend(div("job-warning",plan.unsupported.join("、")+" 缺少可执行的本机客户端，请重新检测或改选。"));
 actions.append(back,start);rerender();
 const final=rows.filter(r=>r.enabled.checked&&/汇总|最后复核|整合成果/.test(r.role.value));
 if(!review.disabled&&final.length===1)review.value=final[0].agent;
 if(/桌面|快捷方式|\.lnk/i.test(goal))showLinks.click();
}
const openButton=button("交办",()=>open());openButton.id="jobOpen";openButton.title="让成员在各自的客户端工作";
const log=button("进度",history);log.id="jobLog";log.title="查看交办记录和交付目录";
$("speakPills").after(openButton,log);
$("msgInput").placeholder="输入消息，或 @成员 交办任务…";
window.WarRoomDispatch=Object.freeze({open,matches})
})();
