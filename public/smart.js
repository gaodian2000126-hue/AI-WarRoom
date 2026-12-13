// Room-scoped collaboration. The original chat, member drawer and workbench stay mounted.
;(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const pane = document.querySelector(".wr-chat-pane");
  const bar = pane.querySelector(".chat-topbar");
  const node = (tag,cls,value) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value != null) n.textContent = value;
    return n;
  };
  const nav = node("nav");
  nav.id = "smartNav";
  nav.setAttribute("aria-label","主导航");
  nav.innerHTML = `
    <button id="smartChat" aria-current="page"><svg viewBox="0 0 24 24"><path d="M4 19l1-4a8 8 0 1 1 4 4z"/><path d="M9 11h6"/></svg>群聊</button>
    <button id="smartStart" title="启动团队协作"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 5a3.5 3.5 0 0 1 0 7m1.5 2a6 6 0 0 1 4 6"/></svg>协作</button>
    <button id="smartProjects" title="查看进度、结果和项目历史"><svg viewBox="0 0 24 24"><path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18"/></svg>项目<span id="smartActive" hidden></span></button>`;
  for (const icon of nav.querySelectorAll("svg")) icon.setAttribute("aria-hidden","true");
  bar.querySelector(".chat-topbar-actions").before(nav);

  const stage = node("section");
  stage.id = "smartStage";
  stage.hidden = true;
  stage.innerHTML = `
    <div class="sm-wrap">
      <div class="sm-line sm-heading">
        <h2 id="smartTitle">启动协作</h2>
        <div class="sm-actions">
          <button id="smartRefresh" class="sm-plain">刷新检测</button>
          <button id="smartNew" class="sm-primary">新建协作</button>
        </div>
      </div>
      <div id="smartNetwork" role="alert"></div>
      <div id="smartSetup">
        <section id="smartStatus" class="sm-box">
          <div class="sm-line">
            <h3 id="smartReady">正在检测本群环境…</h3>
            <button id="smartConnect" class="sm-link">连接中心</button>
          </div>
          <p id="smartLogin" class="sm-muted"></p>
          <button id="smartMembers" hidden>管理群成员</button>
          <details id="smartClients">
            <summary id="smartDetected">客户端与在线会话</summary>
            <div id="smartClientList"></div>
          </details>
        </section>
        <fieldset id="smartDraft">
          <div class="sm-line"><label for="smartGoal">希望团队完成什么？</label><button id="smartImport" class="sm-link" hidden>填入群聊草稿</button></div>
          <textarea id="smartGoal" rows="4" maxlength="4000" placeholder="例如，为新功能准备一份实施计划，并给出风险清单和验收用例。"></textarea>
          <div class="sm-controls">
            <label>团队人数<select id="smartCount"><option value="2">2 人</option><option value="3" selected>3 人</option><option value="4">4 人</option></select></label>
            <label>文件权限<select id="smartMode"><option value="text">只读 · 不提供文件</option><option value="project">允许提议修改 · 人工合并</option></select></label>
          </div>
          <section id="smartScope" class="sm-box" hidden>
            <label for="smartRoot">本地项目目录</label>
            <div class="sm-path">
              <input id="smartRoot" placeholder="输入完整路径或选择文件夹" autocomplete="off" spellcheck="false">
              <button id="smartPick">选择目录</button>
              <button id="smartScan">扫描文件</button>
            </div>
            <p id="smartPickTip" class="sm-muted"></p>
            <p class="sm-muted">扫描只列出本地文本文件。启动后，每个会话都能读取勾选的全部内容。请排除密钥、隐私和无权分享的内容。</p>
            <div id="smartPicker" hidden>
              <div class="sm-line"><h3>可交给 Codex 的文本文件</h3><button id="smartClear" class="sm-link">清空选择</button></div>
              <input id="smartSearch" type="search" placeholder="按文件名或相对路径筛选" aria-label="筛选项目文件">
              <div id="smartFiles" role="group" aria-label="允许提供给 Codex 的文件"></div>
              <div id="smartFileCount" role="status"></div>
              <p class="sm-muted" id="smartTruncated" hidden>只显示部分文件。可改选更具体的子目录。</p>
            </div>
          </section>
          <div class="sm-line sm-tail">
            <p class="sm-muted">先在本机预览分工，确认后才会调用 Codex。</p>
            <button id="smartPlan" class="sm-primary">预览分工</button>
          </div>
        </fieldset>
        <fieldset id="smartPreview" hidden>
          <div class="sm-line"><h3 id="smartPreviewHeading">确认分工</h3><button id="smartBack">修改目标与范围</button></div>
          <p id="smartPreviewGoal" class="sm-pre"></p>
          <div id="smartItems"></div>
          <section id="smartAssign" class="sm-box" hidden>
            <h3>文件分工</h3>
            <p class="sm-muted">全部勾选文件会共享给每个会话。每个现有文件仅由一个会话提议修改，新增文本文件另行审核。</p>
            <div id="smartOwnership"></div>
          </section>
          <label class="sm-check sm-lead">
            <input id="smartLead" type="checkbox" aria-describedby="smartLeadHint">
            <span>让 AI 复核团队成果<small id="smartLeadHint">交付后额外调用 1 次 Codex，可能多消耗额度。</small></span>
          </label>
          <div class="sm-line sm-tail">
            <p class="sm-muted" id="smartLimit"></p>
            <button id="smartLaunch" class="sm-primary">启动团队</button>
          </div>
        </fieldset>
      </div>
      <div id="smartHistory" hidden>
        <section id="smartEmpty" hidden>
          <h3>本群还没有协作记录</h3>
          <p class="sm-muted">从一句话开始分工。启动后，进度和成果都会保存在这里。</p>
          <button id="smartFirst" class="sm-primary">启动协作</button>
        </section>
        <section id="smartDetail" hidden>
          <label>本群历史<select id="smartRun"></select></label>
          <div class="sm-box sm-overview">
            <div class="sm-line"><h3 id="smartRunState"></h3><button id="smartStop" class="sm-danger">停止团队</button></div>
            <progress id="smartProgress" max="1" value="0" aria-label="团队进度"></progress>
            <p id="smartRunGoal" class="sm-pre"></p>
            <p id="smartRunMeta" class="sm-muted"></p>
          </div>
          <div class="sm-line"><h3>成果汇总</h3><button id="smartCopy" class="sm-link">复制汇总</button></div>
          <div id="smartSummary" class="sm-pre"></div>
          <div id="smartResults"></div>
          <section class="sm-box" id="smartChanges" hidden>
            <div class="sm-line"><h3 id="smartChangesTitle">文件修改</h3><button id="smartReview">查看差异</button></div>
            <p id="smartReviewTip" class="sm-muted"></p>
            <p id="smartBackup" class="sm-muted" hidden></p>
            <div id="smartDiffs"></div>
            <div class="sm-line sm-tail" id="smartMergeRow" hidden>
              <span id="smartSelection"></span><button id="smartMerge" class="sm-primary">合并选中文件</button>
            </div>
          </section>
          <div class="sm-line sm-tail" id="smartFinish">
            <p class="sm-muted">验收后本次记录将保留，未合并的文件将不能再合并。</p>
            <button id="smartAccept" class="sm-primary">验收完成</button>
          </div>
        </section>
      </div>
    </div>
    <div id="smartNotice" role="status" hidden></div>`;
  pane.append(stage);

  const modal = node("dialog");
  modal.id = "smartConfirm";
  modal.setAttribute("aria-labelledby","smartConfirmHeading");
  modal.innerHTML = `
    <h2 id="smartConfirmHeading"></h2>
    <div id="smartFacts"></div>
    <footer class="sm-actions"><button id="smartCancel">取消</button><button class="sm-primary" id="smartOK">确认</button></footer>`;
  document.body.append(modal);

  const tabs = {chat:"smartChat",start:"smartStart",projects:"smartProjects"};
  const labels = {running:"运行中", review:"待验收", partial:"部分完成", failed:"运行失败", cancelled:"已停止", done:"已验收"};
  const bridge = window.chrome?.webview;
  const models = new Map();
  let view = "chat";
  let active = null;
  let pickedFor = null;
  let scroll = null;
  let timer;
  let tipTimer;
  const currentRoom = () => Number(state.currentRoomId);
  const present = m => m === active && m.room === currentRoom() && view !== "chat";
  const dataFor = room => {
    if (!models.has(room)) models.set(room,{
      room, goal:"", count:3, mode:"text", lead:false, root:"", scan:null, selected:new Set(),
      items:null, runId:null, review:null, busy:false, data:null, reading:0, error:""
    });
    return models.get(room);
  };
  const selectedFiles = m => (m.scan?.files || []).filter(f => m.selected.has(f.path));
  const runs = m => m.data?.runs || [];
  const running = m => runs(m).reduce((n,r) => n + (r.status !== "running" ? 0 :
    Math.max(1,r.tasks.filter(t => t.status === "running").length)),0);
  const currentRun = m => runs(m).find(r => r.id === m.runId) || runs(m)[0];
  const filesFor = run => run.tasks.flatMap(t => (t.files || []).map(f => ({...f, task_id:t.task_id})));
  const size = bytes => bytes < 1024 ? bytes + " B" : (bytes/1024).toFixed(1) + " KiB";
  const stamp = run => String(run.created_at || "").replace("T"," ").slice(0,16);
  const endpoint = m => "/api/rooms/" + m.room + "/smart";
  const post = (m,action,body) => api(endpoint(m),{
    method:"POST",headers:{"Content-Type":"application/json","X-WarRoom-UI":"1"},
    body:JSON.stringify({action,...body}), signal:AbortSignal.timeout(45000)
  });

  function notice(message = "",error = false) {
    const tip = $("smartNotice");
    clearTimeout(tipTimer);
    tip.textContent = message;
    tip.hidden = !message;
    tip.classList.toggle("sm-error",error);
    if (message) tipTimer = setTimeout(() => { tip.hidden = true; },error ? 12000 : 4500);
  }
  function confirmAction(heading,ok,content) {
    if (modal.open) return Promise.resolve(false);
    $("smartConfirmHeading").textContent = heading;
    $("smartFacts").replaceChildren(...content);
    $("smartOK").textContent = ok;
    modal.returnValue = "";
    modal.showModal();
    $("smartFacts").scrollTop = 0;
    $("smartCancel").focus();
    return new Promise(resolve => modal.addEventListener("close",() => {
      $("smartFacts").replaceChildren();
      resolve(modal.returnValue === "ok");
    },{once:true}));
  }
  $("smartOK").onclick = () => modal.close("ok");
  $("smartCancel").onclick = () => modal.close();
  function listOf(values) {
    const list = node("ul");
    for (const text of values) list.append(node("li","",text));
    return list;
  }
  const note = text => node("p","",text);
  const heading = text => node("h3","",text);

  function busy(m) {
    if (!present(m)) return;
    $("smartDraft").disabled = $("smartPreview").disabled = m.busy;
    for (const id of ["smartReview","smartStop","smartAccept","smartRun","smartRefresh"]) $(id).disabled = m.busy;
    $("smartStage").setAttribute("aria-busy",String(m.busy));
    updateReady(m);
    updateMerge();
  }
  async function perform(m,work) {
    if (!present(m) || m.busy) return;
    m.busy = true;
    m.reading++;
    busy(m);
    notice();
    try { await work(); }
    catch (err) {
      if (present(m)) notice(err.name === "TimeoutError" ? "请求超时，请刷新项目记录后再试。" : err.message,true);
    } finally {
      m.busy = false;
      busy(m);
      if (present(m)) refresh(m);
    }
  }


  function switchView(next) {
    const rid = currentRoom();
    if (next !== "chat" && !rid) { showToast("请先选择群聊"); return; }
    if (modal.open) modal.close();
    const feed = $("messagesWrap");
    if (view === "chat" && next !== "chat") {
      scroll = {room:rid,y:feed.scrollTop,bottom:feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60};
    }
    if (next !== "chat" && state.mode === "workbench") $("btnCloseWorkbench").click();
    if (next !== "chat" && !pane.closest(".wr-shell").classList.contains("drawer-collapsed")) $("gaClose").click();
    clearTimeout(timer);
    pickedFor = null;
    view = next;
    active = rid ? dataFor(rid) : null;
    if (active) active.reading++;
    stage.hidden = next === "chat";
    pane.classList.toggle("sm-visible",!stage.hidden);
    notice();
    for (const [name,id] of Object.entries(tabs)) {
      if (next === name) $(id).setAttribute("aria-current","page");
      else $(id).removeAttribute("aria-current");
    }
    if (stage.hidden) {
      $("smartActive").hidden = true;
      if (scroll?.room === rid) feed.scrollTop = scroll.bottom ? feed.scrollHeight : scroll.y;
      scroll = null;
      return;
    }
    const planning = view === "start";
    if (!planning && running(active)) active.runId = runs(active).find(r => r.status === "running")?.id;
    $("smartSetup").hidden = !planning;
    $("smartHistory").hidden = $("smartNew").hidden = planning;
    $("smartTitle").textContent = planning ? "启动协作" : "项目中心";
    $("smartRefresh").textContent = planning ? "刷新检测" : "刷新进度";
    $("smartNetwork").textContent = active.error;
    stage.scrollTop = 0;
    if (planning) restoreDraft(active);
    else renderProject(active,true);
    busy(active);
    refresh(active);
  }
  for (const [key,id] of Object.entries(tabs)) $(id).onclick = () => switchView(key);
  $("smartFirst").onclick = $("smartNew").onclick = () => switchView("start");
  for (const id of ["btnModeToggle","navChats"]) $(id).addEventListener("click",() => {
    if (view !== "chat") switchView("chat");
  },true);
  $("smartConnect").onclick = () => $("connectionButton").click();
  $("smartMembers").onclick = () => $("btnManageMembers").click();
  $("smartRefresh").onclick = () => refresh(active);
  const transfer = node("button","","多会话");
  transfer.id = "smartHandoff";
  transfer.type = "button";
  transfer.title = "用未发送的文字预览只读分工，不发送群消息";
  $("btnSend").before(transfer);
  transfer.onclick = () => {
    const text = $("msgInput").value.trim();
    if (!text || state.sending || !currentRoom()) return;
    switchView("start");
    const m = active;
    if (m.busy || m.items || m.goal.trim() || m.root || m.mode !== "text" || m.previous) {
      notice("本群已有协作草稿，已保留。输入的文字仍在群聊中，未发送。");
      return;
    }
    m.goal = $("smartGoal").value = text;
    $("smartImport").hidden = true;
    if (text.length > 4000) {
      notice("请将协作目标缩短至 4,000 字以内后预览。原群聊草稿已保留。",true);
      return;
    }
    $("smartPlan").click();
  };
  $("smartImport").onclick = () => {
    if (!active.goal.trim()) {
      active.goal = $("smartGoal").value = $("msgInput").value.trim();
      $("smartImport").hidden = true;
      $("smartGoal").focus();
    }
  };
  // Keep drag-and-drop on a project from silently attaching files to a hidden chat.
  for (const event of ["dragenter","dragover","drop"]) pane.addEventListener(event,e => {
    if (view === "chat" || !Array.from(e.dataTransfer?.types || []).includes("Files")) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (event === "drop") notice("请使用「选择目录」指定项目，文件没有上传。");
  },true);
  new MutationObserver(() => {
    if (active?.room === currentRoom()) return;
    $("smartActive").hidden = true;
    if (view !== "chat") switchView(currentRoom() ? view : "chat");
  }).observe($("roomList"),{childList:true});
  document.addEventListener("visibilitychange",() => {
    if (!document.hidden && view !== "chat") refresh(active);
  });

  function updateReady(m) {
    const codex = m.data?.codex;
    const ready = codex?.member && codex.available && codex.program && codex.pin;
    const title = !codex ? (m.error ? "暂时无法检测" : "正在检测本群环境…")
      : !codex.member ? "本群还没有 Codex 成员"
      : ready ? "已检测到本地 Codex CLI" : "未检测到可用的 Codex CLI";
    $("smartReady").textContent = title;
    $("smartReady").classList.toggle("sm-ok",Boolean(ready));
    $("smartMembers").hidden = !codex || codex.member;
    $("smartLogin").textContent = !codex ? "" : !codex.member
      ? "请在群成员中添加 Codex，然后刷新检测。"
      : !ready ? "请安装或更新 Codex CLI，在客户端完成登录，再刷新检测。可在连接中心检查客户端配置。"
      : "自动协作仅使用 Codex CLI。无法在这里确认登录状态，请先在客户端登录。每次启动都需要你确认。";
    if (m.data) {
      const clients = m.data.clients || [];
      const sessions = m.data.sessions || [];
      $("smartDetected").textContent = "MCP 配置 " + clients.filter(c => c.detected).length + " 份 · 本群 " + sessions.length + " 个在线会话";
      const panel = $("smartClientList");
      const signature = JSON.stringify([m.room,clients,sessions.map(s => [s.label,s.agent,s.status])]);
      if (panel.dataset.signature !== signature) {
        panel.dataset.signature = signature;
        panel.replaceChildren(note("配置后，请在对应客户端启用或重载 MCP，再到连接中心核对本群授权。"));
        for (const client of clients.filter(c => c.detected || c.registered)) {
          const row = node("div","sm-line sm-client");
          row.append(node("span","",client.name + (client.detected ? " · 已检测" : " · 未检测到") +
            (client.registered ? " · 已配置 MCP" : " · 未配置 MCP")));
          if (client.detected && client.editable && !client.registered) {
            const request = node("button","","申请连接");
            request.dataset.client = client.id;
            request.onclick = () => {
              if (!present(m)) return;
              if (window.WarRoomConnections?.request) window.WarRoomConnections.request(client.id);
              else $("smartConnect").click();
            };
            row.append(request);
          }
          panel.append(row);
        }
        for (const s of sessions) panel.append(node("div","sm-client",s.label + " · " + s.agent + " · " +
          ({waiting:"等待分工",busy:"处理中",online:"在线",listening:"正在守候",connected:"已连接"}[s.status] || s.status)));
      }
    }
    $("smartClients").hidden = !m.data;
    const capacity = running(m) + m.count > 4;
    $("smartLimit").textContent = m.error ? "检测失败，请先刷新。" : !ready ? title
      : capacity ? "已有任务运行，最多同时启动 4 个会话。请等待或减少人数。"
      : "将启动 " + m.count + " 个独立会话。下一步确认范围及额度。";
    $("smartLaunch").disabled = !ready || capacity || Boolean(m.error) || m.busy;
    $("smartActive").hidden = !running(m);
    $("smartActive").textContent = String(running(m));
  }

  async function refresh(m) {
    if (!m || !present(m) || m.busy) return;
    clearTimeout(timer);
    const serial = ++m.reading;
    try {
      const data = await api(endpoint(m),{signal:AbortSignal.timeout(18000)});
      if (serial !== m.reading || !present(m)) return;
      m.error = "";
      m.data = data;
      if (view === "projects") renderProject(m);
    } catch (e) {
      if (serial !== m.reading || !present(m)) return;
      m.error = "同步失败，请点击刷新。" + e.message;
    } finally {
      if (serial === m.reading && present(m)) {
        $("smartNetwork").textContent = m.error;
        busy(m);
        if (!document.hidden) timer = setTimeout(() => refresh(m),running(m) ? 3200 : 12000);
      }
    }
  }

  function restoreDraft(m) {
    $("smartGoal").value = m.goal;
    $("smartCount").value = String(m.count);
    $("smartMode").value = m.mode;
    $("smartLead").checked = m.lead;
    $("smartRoot").value = m.root;
    $("smartImport").hidden = Boolean(m.goal.trim()) || !$("msgInput").value.trim();
    $("smartScope").hidden = m.mode !== "project";
    $("smartDraft").hidden = Boolean(m.items);
    $("smartPreview").hidden = !m.items;
    $("smartPick").hidden = !bridge?.postMessage;
    $("smartPickTip").textContent = bridge?.postMessage ? "" : "当前窗口不支持选择目录，请手动输入路径后扫描。";
    renderScan(m);
    if (m.items) renderPreview(m);
  }
  $("smartGoal").oninput = e => {
    active.goal = e.target.value;
    $("smartImport").hidden = Boolean(active.goal.trim()) || !$("msgInput").value.trim();
  };
  $("smartCount").onchange = e => { active.count = Number(e.target.value); updateReady(active); };
  $("smartLead").onchange = e => { active.lead = e.target.checked; };
  $("smartMode").onchange = e => {
    active.mode = e.target.value;
    $("smartScope").hidden = active.mode !== "project";
    notice();
  };
  function changeRoot(m,path) {
    if (m.root !== path) {
      m.root = path;
      m.scan = null;
      m.selected.clear();
      renderScan(m);
    }
  }
  $("smartRoot").oninput = e => changeRoot(active,e.target.value);
  $("smartPick").onclick = () => {
    pickedFor = active;
    try { bridge.postMessage("warroom-pick-project"); }
    catch { pickedFor = null; notice("无法打开目录选择器，请手动输入路径。",true); }
  };
  bridge?.addEventListener?.("message",e => {
    if (e.data?.type !== "warroom-project-picked") return;
    const m = pickedFor;
    pickedFor = null;
    if (!m || !present(m) || view !== "start" || m.mode !== "project" || m.items || m.busy || !e.data.path) return;
    $("smartRoot").value = e.data.path;
    changeRoot(m,e.data.path);
    scan(m);
  });
  function scan(m) {
    const root = m.root.trim();
    if (!root) { notice("请选择或输入本地项目目录。",true); $("smartRoot").focus(); return; }
    perform(m,async () => {
      notice("正在本地扫描文件…");
      const data = await post(m,"scan",{root});
      m.root = data.root;
      m.scan = data;
      m.selected.clear();
      if (!present(m) || view !== "start") return;
      $("smartRoot").value = m.root;
      renderScan(m);
      notice();
      $("smartPicker").scrollIntoView({block:"nearest"});
    });
  }
  $("smartScan").onclick = () => scan(active);

  function countFiles(m) {
    const chosen = selectedFiles(m);
    const bytes = chosen.reduce((n,x) => n + x.size,0);
    $("smartFileCount").textContent = "已选 " + chosen.length + " / 16 个文件 · " + size(bytes) + " / 96 KiB";
    $("smartClear").disabled = !chosen.length;
  }
  function renderScan(m) {
    $("smartPicker").hidden = !m.scan;
    $("smartSearch").value = "";
    const files = $("smartFiles");
    files.replaceChildren();
    files.classList.remove("sm-no-match");
    if (!m.scan) return;
    $("smartTruncated").hidden = !m.scan.truncated;
    for (const f of m.scan.files) {
      const row = node("label","sm-file");
      const box = node("input");
      box.type = "checkbox";
      box.checked = m.selected.has(f.path);
      box.onchange = () => {
        if (box.checked) {
          if (m.selected.size >= 16 || selectedFiles(m).reduce((n,item) => n+item.size,0) + f.size > 96*1024) {
            box.checked = false;
            notice("最多选择 16 个文件，总大小不能超过 96 KiB。",true);
            return;
          }
          m.selected.add(f.path);
        } else m.selected.delete(f.path);
        notice();
        countFiles(m);
      };
      row.append(box,node("span","",f.path),node("small","",size(f.size)));
      files.append(row);
    }
    if (!files.childElementCount) files.textContent = "未找到可用的文本文件，请换一个目录。";
    countFiles(m);
  }
  $("smartClear").onclick = () => {
    active.selected.clear();
    for (const box of $("smartFiles").querySelectorAll("input")) box.checked = false;
    countFiles(active);
  };
  $("smartSearch").oninput = e => {
    const keyword = e.target.value.trim().toLowerCase();
    const rows = Array.from($("smartFiles").children);
    for (const row of rows) row.hidden = !row.querySelector("span").textContent.toLowerCase().includes(keyword);
    $("smartFiles").classList.toggle("sm-no-match",Boolean(rows.length) && rows.every(row => row.hidden));
  };


  function planBody(m) {
    return {goal:m.goal.trim(),count:m.count,mode:m.mode,
      files:m.mode === "project" ? selectedFiles(m).map(({path,sha256}) => ({path,sha256})) : []};
  }
  $("smartPlan").onclick = () => {
    const m = active;
    if (!m.goal.trim()) { $("smartGoal").focus(); notice("先用一句话说明目标。",true); return; }
    if (m.mode === "project" && (!m.scan || m.root !== m.scan.root)) {
      notice("请先选择项目目录并扫描文件。",true);
      $("smartRoot").focus();
      return;
    }
    const body = planBody(m);
    const signature = JSON.stringify([body,m.root]);
    perform(m,async () => {
      const items = m.previous?.signature === signature ? m.previous.items : (await post(m,"plan",body)).items;
      m.items = items;
      m.previous = {signature,items};
      if (!present(m) || view !== "start") return;
      restoreDraft(m);
      $("smartPreviewHeading").scrollIntoView({block:"start"});
    });
  };
  $("smartBack").onclick = () => {
    active.items = null;
    restoreDraft(active);
    $("smartGoal").focus();
  };

  function renderPreview(m) {
    $("smartPreviewHeading").textContent = "分工预览 · " + m.items.length + " 人";
    $("smartPreviewGoal").textContent = m.goal.trim();
    $("smartItems").replaceChildren(...m.items.map((item,index) => {
      const box = node("section","smart-item sm-box");
      const role = node("label","","任务 " + (index+1));
      const title = node("input");
      title.name = "title";
      title.maxLength = 512;
      title.value = item.title;
      title.oninput = () => { item.title = title.value; };
      const detail = node("label","","说明与交付要求");
      const description = node("textarea");
      description.name = "description";
      description.maxLength = 8000;
      description.rows = 4;
      description.value = item.description;
      description.oninput = () => { item.description = description.value; };
      role.append(title);
      detail.append(description);
      box.append(role,detail);
      return box;
    }));
    $("smartAssign").hidden = m.mode !== "project";
    const files = planBody(m).files;
    const assignments = $("smartOwnership");
    assignments.replaceChildren(...files.map(f => {
      const label = node("label","sm-owner");
      const owner = node("select");
      let index = m.items.findIndex(task => task.paths.includes(f.path));
      if (index < 0) {
        index = 0;
        m.items[0].paths.push(f.path);
      }
      for (let i=0; i < m.items.length; i++) owner.add(new Option("任务 " + (i+1),String(i)));
      owner.value = String(index);
      owner.onchange = () => {
        for (const item of m.items) item.paths = item.paths.filter(path => path !== f.path);
        m.items[Number(owner.value)].paths.push(f.path);
      };
      label.append(node("span","",f.path),owner);
      return label;
    }));
    if (!files.length) assignments.textContent = "未选择已有文件。";
    updateReady(m);
  }

  function saveResult(m,run) {
    m.runId = run.id;
    m.review = null;
    if (m.data) m.data.runs = [run,...runs(m).filter(r => r.id !== run.id)];
    if (present(m) && view === "projects") renderProject(m,true);
  }
  $("smartLaunch").onclick = async () => {
    const m = active;
    const code = m.data?.codex;
    if (!code?.member || !code.available || !code.program || !code.pin || m.busy || !m.items) return;
    const invalid = m.items.findIndex(t => !t.title.trim() || !t.description.trim());
    if (invalid >= 0) {
      notice("请补充任务 " + (invalid+1) + " 的标题和说明。",true);
      const card = $("smartItems").children[invalid];
      card.querySelector(m.items[invalid].title.trim() ? "textarea" : "input").focus();
      return;
    }
    const {goal,mode,files} = planBody(m);
    const root = mode === "project" ? m.root : "";
    const items = m.items.map(t => ({title:t.title.trim(),description:t.description.trim(),paths:t.paths.slice()}));
    const payload = {goal,mode,root,files,items,confirmed:true,program:code.program,pin:code.pin};
    if (m.lead) payload.lead = true;
    const facts = [
      note("将调用 " + items.length + " 个独立 Codex CLI 会话，可能消耗当前登录账号的额度。"),
      note("每个执行会话接收总目标和各自分工" + (root ? "，以及下列全部文件的内容。" : "，不提供项目文件。") +
        "将在 " + m.room + " 号群创建任务，获授权的成员可以查看结果。"),
      heading("总目标"), note(goal), listOf(items.map((t,i) => "任务 " + (i+1) + " · " + t.title))
    ];
    if (m.lead) facts.push(heading("已选择 AI 复核"),
      note("所有执行会话结束后，将额外调用 1 次 Codex，根据目标、任务标题、交付文本和修改文件名生成复核报告，可能额外消耗额度。"));
    if (root) facts.push(heading("共享给每个会话的文件 · " + files.length),note(root),
      listOf(files.map(f => f.path + "  ·  任务 " + (1 + items.findIndex(t => t.paths.includes(f.path))) + " 负责")),
      note("会话可以提出修改和新增文本文件。结果仅暂存，不执行代码。审核差异并确认合并后才会写入项目。"));
    facts.push(heading("本地程序"),note(code.program),node("p","sm-muted","程序指纹 " + code.pin));
    if (!await confirmAction("确认启动团队","确认启动",facts) || !present(m) || view !== "start") return;
    if (m.error || m.data?.codex?.pin !== code.pin || m.data?.codex?.program !== code.program ||
        !m.data?.codex?.member || !m.data?.codex?.available || running(m) + items.length > 4) {
      notice("运行条件已变化，请刷新后重新确认。",true);
      return;
    }
    // Retrying an identical request after a lost response must not launch duplicate workers.
    const signature = JSON.stringify(payload);
    if (m.request?.signature !== signature) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),v => v.toString(16).padStart(2,"0")).join("");
      m.request = {signature,id};
    }
    perform(m,async () => {
      notice("正在启动团队…");
      const {run} = await post(m,"start",{...payload,request_id:m.request.id});
      saveResult(m,run);
      Object.assign(m,{goal:"",mode:"text",lead:false,root:"",selected:new Set(),scan:null,items:null,previous:null,request:null});
      if (present(m)) {
        switchView("projects");
        notice("团队已启动，可随时从「项目」查看进度。");
      }
    });
  };

  let shown = "";
  function renderProject(m,force = false) {
    const all = runs(m);
    const run = currentRun(m);
    $("smartEmpty").hidden = Boolean(run) || !m.data;
    $("smartDetail").hidden = !run;
    if (!run) {
      if (!m.data && !m.error) $("smartNetwork").textContent = "正在读取本群项目…";
      shown = "";
      return;
    }
    m.runId = run.id;
    const choices = all.map(r => [r.id,stamp(r) + " · " + (labels[r.status] || r.status) + " · " + r.goal.replace(/\s+/g," ").slice(0,85)]);
    const selector = $("smartRun");
    const options = JSON.stringify(choices);
    if (selector.dataset.options !== options) {
      selector.replaceChildren(...choices.map(([value,text]) => new Option(text,value)));
      selector.dataset.options = options;
    }
    selector.value = run.id;
    const signature = JSON.stringify([m.room,run]);
    if (!force && shown === signature) return;
    shown = signature;
    const complete = run.tasks.filter(t => t.status !== "running").length;
    const runningNow = run.status === "running";
    const canReview = ["review","partial"].includes(run.status);
    $("smartRunState").textContent = (runningNow && run.reconciling ? "正在复核团队成果" : labels[run.status] || run.status) +
      " · " + complete + " / " + run.tasks.length + " 已结束";
    $("smartStop").hidden = !runningNow;
    $("smartProgress").max = run.tasks.length || 1;
    $("smartProgress").value = complete;
    $("smartRunGoal").textContent = run.goal;
    $("smartRunMeta").textContent = stamp(run) + " · " + (run.mode === "project" ? "项目修改 · " + run.root : "只读 · 未提供项目文件");
    $("smartCopy").disabled = !run.summary;
    $("smartSummary").textContent = run.summary || (runningNow ? "会话结束后将在此汇总成果。" : "没有可汇总的结果。");
    const old = $("smartResults");
    const expanded = force ? [] : Array.from(old.querySelectorAll("details[open]"),n => n.dataset.task);
    old.replaceChildren(...run.tasks.map(t => {
      const details = node("details","sm-result");
      details.dataset.task = String(t.task_id);
      details.open = expanded.includes(details.dataset.task);
      const summary = node("summary");
      summary.append(node("span","","#" + t.task_id + " " + t.title),node("small","sm-tag",labels[t.status] || t.status));
      details.append(summary,node("p","sm-muted sm-pre",t.description));
      if (t.error) details.append(node("p","sm-error sm-pre",t.error));
      if (t.result) details.append(node("p","sm-pre",t.result));
      return details;
    }));
    const files = filesFor(run);
    const remaining = files.filter(f => !f.merged);
    $("smartChanges").hidden = run.mode !== "project";
    $("smartChangesTitle").textContent = "文件修改 · " + (files.length - remaining.length) + " / " + files.length + " 已合并";
    $("smartReview").hidden = !remaining.length || !canReview;
    $("smartReviewTip").textContent = runningNow ? "完成后可审核文件差异。"
      : !files.length ? "本次没有文件修改。" : !remaining.length ? "所有文件均已合并。"
      : canReview ? "修改仅暂存。先查看差异，再勾选要写入项目的文件。" : "本次协作已结束，不能再合并其余修改。";
    $("smartFinish").hidden = !canReview;
    if (m.review && m.review.signature !== signature) m.review = null;
    renderDiffs(m);
  }
  $("smartRun").onchange = e => {
    active.runId = e.target.value;
    active.review = null;
    notice();
    renderProject(active,true);
  };
  $("smartCopy").onclick = async () => {
    const m = active;
    const text = currentRun(m).summary;
    try { await navigator.clipboard.writeText(text); if (present(m)) notice("已复制成果汇总"); }
    catch {
      if (!present(m)) return;
      const field = node("textarea");
      field.readOnly = true;
      field.rows = 8;
      field.value = text;
      field.setAttribute("aria-label","成果汇总");
      confirmAction("手动复制汇总","关闭",[note("无法访问剪贴板。按 Ctrl+C 复制选中的文本。"),field]);
      field.focus(); field.select();
    }
  };


  function drawDiff(source) {
    const diff = node("pre","sm-diff");
    diff.tabIndex = 0;
    diff.setAttribute("aria-label","文件差异");
    const chunk = document.createDocumentFragment();
    for (const line of source.split("\n")) {
      const type = line.startsWith("+") ? "sm-added" : line.startsWith("-") ? "sm-removed" : line.startsWith("@@") ? "sm-hunk" : "";
      chunk.append(node("span",type,line + "\n"));
    }
    diff.append(chunk);
    return diff;
  }
  function updateMerge() {
    const boxes = $("smartDiffs").querySelectorAll("input");
    const count = Array.from(boxes).filter(b => b.checked).length;
    $("smartMergeRow").hidden = !boxes.length;
    $("smartSelection").textContent = "已选 " + count + " 份修改";
    $("smartMerge").disabled = !count || Boolean(active?.busy);
    for (const box of boxes) box.disabled = Boolean(active?.busy);
  }
  function renderDiffs(m) {
    const list = $("smartDiffs");
    list.replaceChildren();
    const review = m.review?.run;
    const run = currentRun(m);
    const files = filesFor(review || run);
    const chosen = new Map();
    for (const f of files) {
      const label = "任务 #" + f.task_id + " · " + (f.kind === "new" ? "新增 " : "修改 ") + f.path;
      if (!review || f.merged || !f.diff) {
        list.append(node("div","sm-proposal",label + (f.merged ? " · 已合并" : "")));
        continue;
      }
      const article = node("section","sm-change");
      const toggle = node("label","sm-check");
      const box = node("input");
      box.type = "checkbox";
      box.dataset.task = f.task_id;
      box.dataset.path = f.path;
      box.dataset.sha256 = f.sha256;
      const key = f.path.normalize("NFC").toLowerCase();
      const same = files.filter(item => !item.merged && item.path.normalize("NFC").toLowerCase() === key);
      if (same.length > 1) article.append(node("p","sm-muted","此路径有多个提议，只能选择一份。"));
      box.onchange = () => {
        if (box.checked) {
          const previous = chosen.get(key);
          if (previous) {
            previous.checked = false;
            notice("已切换该路径采用的提议，仅合并新选择的版本。");
          }
          chosen.set(key,box);
        } else chosen.delete(key);
        updateMerge();
      };
      toggle.append(box,node("span","","选择此提议 · " + label));
      article.append(node("h4","",label),drawDiff(f.diff),toggle);
      list.append(article);
    }
    const backup = run.backup || m.backups?.get(run.id);
    $("smartBackup").hidden = !backup;
    $("smartBackup").textContent = backup ? "上次备份目录 · " + backup : "";
    updateMerge();
  }
  $("smartReview").onclick = () => {
    const m = active;
    const {id} = currentRun(m);
    perform(m,async () => {
      notice("正在核对项目文件…");
      const {run} = await post(m,"review",{id});
      if (!present(m) || view !== "projects" || id !== currentRun(m)?.id || run.id !== id) return;
      m.review = {signature:shown,run};
      renderDiffs(m);
      notice();
      $("smartChangesTitle").scrollIntoView({block:"start"});
    });
  };
  function canAct(m,run,signature) {
    if (!present(m) || view !== "projects" || currentRun(m)?.id !== run.id || m.busy) return false;
    if (signature !== shown || m.error) {
      notice("项目或同步状态已变化，请刷新并重新确认。",true);
      return false;
    }
    return true;
  }
  $("smartMerge").onclick = async () => {
    const m = active;
    const run = currentRun(m);
    const signature = shown;
    const files = Array.from($("smartDiffs").querySelectorAll("input:checked"),box =>
      ({task_id:Number(box.dataset.task),path:box.dataset.path,sha256:box.dataset.sha256}));
    if (!files.length || m.review?.run.id !== run.id || m.review?.signature !== signature) return;
    const facts = [note("将以下文件写入本地项目。未勾选的提议不会写入。"),heading("目标目录"),
      note(run.root),heading("写入 " + files.length + " 份修改"),listOf(files.map(f => "任务 #" + f.task_id + " · " + f.path))];
    if (!await confirmAction("确认合并到项目","确认合并",facts) || !canAct(m,run,signature)) return;
    perform(m,async () => {
      const data = await post(m,"merge",{id:run.id,confirmed:true,files});
      if (data.backup) {
        if (!m.backups) m.backups = new Map();
        m.backups.set(run.id,data.backup);
      }
      saveResult(m,data.run);
      if (!present(m) || view !== "projects") return;
      notice("已合并 " + data.merged.length + " 个文件。" + (data.backup ? "备份目录已列在文件修改下方。" : ""));
      $("smartChangesTitle").scrollIntoView({block:"start"});
    });
  };
  async function finish(action) {
    const m = active;
    const run = currentRun(m);
    const signature = shown;
    const stop = action === "stop";
    const pending = filesFor(run).filter(f => !f.merged);
    const facts = [note(run.goal),note(stop ? "将停止本次仍在运行的会话。已产生的额度消耗无法撤回。"
      : pending.length ? "确认验收后，下列未合并的提议将不能再写入项目。"
      : "确认后，本次协作将标记为已验收，结果仍可从项目历史查看。")];
    if (!stop && pending.length) facts.push(listOf(pending.map(f => "任务 #" + f.task_id + " · " + f.path)));
    if (!await confirmAction(stop ? "停止本次协作" : "验收本次协作",stop ? "确认停止" : "确认验收",facts) ||
        !canAct(m,run,signature)) return;
    perform(m,async () => {
      const data = await post(m,action,stop ? {id:run.id} : {id:run.id,confirmed:true});
      if (data.run) saveResult(m,data.run);
      if (present(m)) notice(stop ? "停止请求已提交。" : "已验收本次协作。");
    });
  }
  $("smartStop").onclick = () => finish("stop");
  $("smartAccept").onclick = () => finish("accept");
})();
