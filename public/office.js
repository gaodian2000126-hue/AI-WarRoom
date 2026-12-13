// Room-scoped workbench. Task data is shared with MCP and lives on the server.
;(() => {
  "use strict";
  const labels = { todo: "待办", doing: "进行中", review: "待验收", done: "已完成" };
  const fields = { title: "Title", description: "Description", status: "Status", assignee: "Assignee", locked_files: "Files", result_summary: "Result" };
  const field = key => el("office" + fields[key]);
  const board = el("wbTasks");
  const input = el("wbNewTaskTitle");
  const addButton = el("btnAddTask");
  const panel = el("workbenchPanel");
  const drafts = new Map();
  const creating = new Set();
  let room = null;
  let tasks = [];
  let revision = 0;
  let editing = null;
  let saving = false;
  let timer;

  const header = board.previousElementSibling;
  panel.querySelector("h2").textContent = "工作台";
  el("btnCloseWorkbench").setAttribute("aria-label", "关闭工作台");
  el("wbParams").previousElementSibling.textContent = "模型参数";
  header.innerHTML = '<span>任务 <small id="officeSummary" aria-live="polite"></small></span><select id="officeFilter" aria-label="筛选任务状态"><option value="">全部状态</option></select>';
  const filter = el("officeFilter");
  input.setAttribute("aria-label", "新任务标题");
  board.before(input.closest(".wb-newtask"));
  const dialog = document.createElement("dialog");
  dialog.id = "officeDetails";
  dialog.setAttribute("aria-labelledby", "officeHeading");
  dialog.innerHTML = '<form id="officeForm">' +
    '<header><h2 id="officeHeading">任务详情</h2><button type="button" id="officeClose" aria-label="关闭任务详情">×</button></header>' +
    '<fieldset id="officeFields">' +
      '<label>任务标题<input id="officeTitle" type="text" required autocomplete="off"></label>' +
      '<div class="office-pair"><label>负责人<select id="officeAssignee"></select></label>' +
      '<label>状态<select id="officeStatus"></select></label></div>' +
      '<label>任务说明<textarea id="officeDescription" rows="3" placeholder="目标、交付内容与验收要求"></textarea></label>' +
      '<label>约定文件<textarea id="officeFiles" rows="2" placeholder="每行一个相对路径，如 src/main.js"></textarea></label>' +
      '<label>处理结果<textarea id="officeResult" rows="3" placeholder="记录已完成的工作和待确认事项"></textarea></label>' +
      '<div id="officeMeta"></div>' +
    '</fieldset>' +
    '<div id="officeClaim" hidden><span role="status"></span><button type="button" id="officeRelease">回收任务</button></div>' +
    '<div id="officeConflict" hidden><span role="status">其他成员更新了此任务。请确认要保留的内容。</span>' +
      '<button type="button" id="officeReload">载入新版</button><button type="button" id="officeKeep">保留我的修改</button></div>' +
    '<div id="officeError" role="alert"></div>' +
    '<footer><button type="button" id="officeDraft">写入群聊草稿</button><button type="submit" id="officeSave">保存</button></footer>' +
  '</form>';
  document.body.append(dialog);
  for (const [value,label] of Object.entries(labels)) {
    filter.add(new Option(label, value));
    field("status").add(new Option(label, value));
  }
  const current = rid => Number(state.currentRoomId) === rid && room === rid;
  const members = () => state.roomMembers[room] || [];
  const displayName = id => id === "User" ? "我" : (state.members[id]?.display_name || id);
  const latest = () => tasks.find(t => t.id === editing?.id);
  const text = (t,key) => String(t?.[key] ?? "");
  const changed = () => Object.keys(fields).filter(k => field(k).value.trim() !== text(editing,k).replace(/\r\n?/g,"\n").trim());
  const taskOwner = t => t.claim?.label || t.submitted_by || (t.assignee ? displayName(t.assignee) : "未分配");
  const taskUrl = id => "/api/tasks/" + id;
  const patchTask = (task, patch) => api(taskUrl(task.id), {method:"PATCH",body:JSON.stringify({...patch, expected_version:task.version})});
  function notice(message, retry = false) {
    const node = document.createElement("div");
    node.className = "wb-empty";
    node.textContent = message;
    if (retry) {
      const button = document.createElement("button");
      button.className = "btn-ghost";
      button.textContent = "重试";
      button.onclick = render;
      node.append(button);
    }
    board.replaceChildren(node);
  }

  function draw() {
    const done = tasks.filter(t => t.status === "done").length;
    el("officeSummary").textContent = tasks.length ? done + " / " + tasks.length + " 已完成" : "";
    const rows = tasks.filter(t => !filter.value || t.status === filter.value);
    if (!rows.length) return notice(tasks.length ? "此状态下暂无任务" : "还没有任务，在上方输入标题即可添加。");
    const focused = board.contains(document.activeElement) ? document.activeElement.dataset.task : null;
    const items = rows.map(task => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "wb-task";
      button.dataset.task = task.id;
      button.dataset.status = task.status;
      button.innerHTML = '<span class="wb-task-title"></span><span class="wb-task-meta"><span class="wb-task-status"></span><span class="office-owner"></span></span>';
      button.querySelector(".wb-task-title").textContent = button.title = task.title;
      button.querySelector(".wb-task-status").textContent = labels[task.status] || task.status;
      button.querySelector(".office-owner").textContent = (task.claim ? "已认领 · " : task.submitted_by ? "提交人 · " : "") + taskOwner(task);
      button.onclick = () => edit(task);
      return button;
    });
    board.replaceChildren(...items);
    if (focused) (items.find(n => n.dataset.task === focused) || filter).focus({preventScroll:true});
  }

  // Only the task list changes on an event. Do not replace focused model settings or form fields.
  async function refresh() {
    const rid = room;
    const seq = ++revision;
    try {
      const withTeam = parallel.open;
      const data = await api("/api/rooms/" + rid + (withTeam ? "/team" : "/tasks"), {signal: AbortSignal.timeout(15000)});
      if (seq !== revision || !current(rid)) return;
      tasks = data.tasks || [];
      if (withTeam && parallel.open) updateTeam(data);
      draw();
      reconcile();
    } catch (error) {
      if (seq !== revision || !current(rid)) return;
      if (parallel.open) {
        el("parallelRetry").hidden = false;
        el("parallelNetwork").textContent = "同步失败，" + error.message;
        showAccess();
        updateActions();
      } else if (!tasks.length) notice("任务加载失败",true);
      else showToast("任务同步失败，当前显示上一次结果");
    }
  }

  function render() {
    const rid = Number(state.currentRoomId);
    if (room !== rid) {
      if (confirmBox.open) confirmBox.close();
      if (parallel.open) closeTeam();
      if (dialog.open) dialog.close();
      team = null;
      if (room != null) drafts.set(room,input.value);
      room = rid;
      tasks = [];
      filter.value = "";
      input.value = drafts.get(room) || "";
      addButton.disabled = creating.has(room);
      el("officeSummary").textContent = "";
      notice("正在加载任务…");
    }
    renderWbParams();
    return refresh();
  }

  function onEvent(task) {
    if (state.mode !== "workbench" || !current(Number(task?.room_id))) return;
    clearTimeout(timer);
    const rid = room;
    timer = setTimeout(() => {
      if (state.mode === "workbench" && current(rid)) refresh();
    }, 90);
  }

  async function add() {
    const rid = room;
    if (!current(rid) || creating.has(rid)) return;
    const original = input.value;
    const title = original.trim();
    if (!title) { input.focus(); showToast("请填写任务标题"); return; }
    creating.add(rid);
    addButton.disabled = true;
    try {
      await api("/api/rooms/" + rid + "/tasks", {method:"POST",body:JSON.stringify({title,created_by:"User"})});
      if (drafts.get(rid) === original) drafts.delete(rid);
      if (!current(rid)) return;
      if (input.value === original) input.value = "";
      filter.value = "";
      await refresh();
      if (current(rid)) showToast("任务已创建");
    } catch (err) {
      showToast("创建失败，" + err.message);
    } finally {
      creating.delete(rid);
      if (current(rid)) addButton.disabled = false;
    }
  }

  function fillOwners(owner, selected) {
    const options = new Map([["","未分配"]]);
    for (const id of members()) options.set(id, displayName(id));
    for (const s of team?.sessions || []) {
      if (s.kind === "mcp" && !options.has(s.label)) options.set(s.label,s.label + " · 在线会话");
    }
    if (selected && !options.has(selected)) options.set(selected,selected + " · 未在线");
    const signature = JSON.stringify([...options]);
    if (signature !== owner.dataset.choices) {
      owner.replaceChildren(...Array.from(options, ([id,label]) => new Option(label,id)));
      owner.dataset.choices = signature;
    }
    if (owner.value !== selected) owner.value = selected;
  }

  function reconcile() {
    if (!dialog.open || !editing || saving) return;
    const next = latest();
    const claim = next?.claim;
    const locked = Boolean(claim || !next);
    const conflict = next && (next.version !== editing.version ||
      Object.keys(fields).some(k => text(editing,k) !== text(next,k)));
    if (conflict && (claim || editing.claim) && !changed().length) return edit(next);
    el("officeFields").disabled = el("officeSave").disabled = el("officeDraft").disabled = locked;
    el("officeClaim").hidden = !locked;
    el("officeClaim").querySelector("span").textContent = claim
      ? claim.label + " 正在处理，回收前无法编辑。" : "此任务已不可用。";
    el("officeRelease").hidden = !claim;
    el("officeRelease").disabled = acting;
    el("officeConflict").hidden = locked || !conflict;
  }

  function edit(task) {
    editing = task;
    fillOwners(field("assignee"),task.assignee || "");
    for (const key of Object.keys(fields)) field(key).value = text(task,key);
    el("officeHeading").textContent = "任务 #" + task.id;
    const meta = ["创建人 " + displayName(task.created_by), text(task,"updated_at").replace("T"," ").slice(0,16)];
    if (task.submitted_by) meta.push("提交人 " + task.submitted_by);
    el("officeMeta").textContent = meta.join(" · ");
    el("officeConflict").hidden = true;
    el("officeError").textContent = "";
    el("officeDraft").textContent = "写入群聊草稿";
    if (!dialog.open) dialog.showModal();
    reconcile();
  }

  function writeDraft(task) {
    const composer = el("msgInput");
    const mention = task.assignee && task.assignee !== "User" ? "@" + task.assignee + " " : "";
    const body = mention + "任务 #" + task.id + " " + task.title + (task.description ? "\n" + task.description : "");
    composer.value += (composer.value ? "\n" : "") + body;
    composer.dispatchEvent(new Event("input",{bubbles:true}));
    if (matchMedia("(max-width:1100px)").matches) el("btnCloseWorkbench").click();
    composer.focus();
    composer.setSelectionRange(composer.value.length,composer.value.length);
    showToast("已写入群聊草稿，请核对后发送");
  }

  async function commit(draft) {
    if (saving || !editing || !current(Number(editing.room_id)) || latest()?.claim || !latest()) return;
    const err = el("officeError");
    err.textContent = "";
    if (!el("officeConflict").hidden) { err.textContent = "请先处理任务更新。"; return; }
    if (!field("title").value.trim()) { err.textContent = "请填写任务标题。"; field("title").focus(); return; }
    if (draft && field("assignee").value && !members().includes(field("assignee").value)) {
      err.textContent = "会话无法通过群聊提及。请在并行协作中复制接力指令，或改选群成员。"; return;
    }
    const original = editing;
    const patch = Object.fromEntries(changed().map(k => [k,field(k).value.trim()]));
    if ("locked_files" in patch) {
      const error = pathError(patch.locked_files);
      if (error) { err.textContent = error; field("locked_files").focus(); return; }
    }
    const dirty = Object.keys(patch).length > 0;
    saving = true;
    el("officeFields").disabled = el("officeSave").disabled = el("officeDraft").disabled = true;
    try {
      let task = original;
      if (dirty) {
        const response = await patchTask(original,patch);
        task = response.task;
      }
      if (editing !== original || !current(Number(original.room_id))) return;
      dialog.close();
      if (draft) {
        if (parallel.open) closeTeam();
        writeDraft(task);
      } else if (dirty) {
        if (parallel.open) feedback("任务已保存");
        else showToast("任务已保存");
      }
      await refresh();
    } catch (error) {
      err.textContent = "保存失败，" + error.message;
      if (current(Number(original.room_id))) await refresh();
    } finally {
      saving = false;
      el("officeFields").disabled = el("officeSave").disabled = el("officeDraft").disabled = false;
      reconcile();
    }
  }

  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !event.repeat) {
      event.preventDefault(); add();
    }
  });
  filter.onchange = draw;
  el("officeForm").oninput = () => { el("officeDraft").textContent = changed().length ? "保存并写入草稿" : "写入群聊草稿"; };
  el("officeForm").onsubmit = e => { e.preventDefault(); commit(false); };
  el("officeDraft").onclick = () => commit(true);
  el("officeClose").onclick = () => { if (!saving && !acting) dialog.close(); };
  dialog.addEventListener("cancel", e => { if (saving || acting) e.preventDefault(); });
  dialog.addEventListener("keydown", e => { if (e.key === "Escape") e.stopPropagation(); });
  dialog.onclose = () => { editing = null; };
  el("officeReload").onclick = () => { if (latest()) edit(latest()); };
  el("officeKeep").onclick = () => {
    const next = latest();
    if (!next) return;
    const local = changed().map(k => [k,field(k).value]);
    edit(next);
    for (const [key,value] of local) field(key).value = value;
    el("officeForm").oninput();
  };
  // The plan editor stays mounted while the live team snapshot changes.
  const entry = document.createElement("button");
  entry.type = "button";
  entry.id = "officeParallel";
  entry.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <rect x="9" y="2" width="6" height="5" rx="1.5"/><path d="M12 7v5M5 17v-5h14v5"/>
    <rect x="2" y="17" width="6" height="5" rx="1.5"/><rect x="16" y="17" width="6" height="5" rx="1.5"/>
  </svg>并行协作<span aria-hidden="true">›</span>`;
  panel.querySelector(".wb-header").after(entry);

  const parallel = document.createElement("dialog");
  parallel.id = "parallelDialog";
  parallel.setAttribute("aria-labelledby","parallelHeading");
  parallel.innerHTML = `
    <header class="parallel-header">
      <div class="parallel-title"><h2 id="parallelHeading">并行协作</h2><span id="parallelRoom"></span></div>
      <div class="parallel-tabs" role="group" aria-label="协作视图">
        <button id="parallelPlanTab" aria-controls="parallelPlan">拆分目标</button>
        <button id="parallelProgressTab" aria-controls="parallelProgress">协作进度</button>
      </div>
      <button id="parallelClose" aria-label="关闭并行协作">×</button>
    </header>
    <div id="parallelBody">
      <section class="parallel-peers" aria-label="在线会话">
        <div class="parallel-line"><h3 id="parallelOnline">在线会话</h3>
          <button id="parallelJoin" class="parallel-link" aria-describedby="parallelAccessTitle">如何接入会话</button>
        </div>
        <div id="parallelAccess" role="status" aria-atomic="true">
          <strong id="parallelAccessTitle"></strong><span id="parallelAccessTip"></span>
        </div>
        <div id="parallelSessions">正在同步…</div>
      </section>
      <section id="parallelPlan">
        <fieldset id="parallelEditor">
          <label class="parallel-goal">总目标
            <textarea id="parallelGoal" rows="2" maxlength="1800" placeholder="例如，为工作台增加任务搜索，支持按状态筛选"></textarea>
          </label>
          <div class="parallel-line">
            <span class="parallel-note">按本地模板预填分工，可逐项调整。</span>
            <div class="parallel-buttons">
              <select id="parallelCount" aria-label="任务数量">
                <option value="2">2 个任务</option><option value="3" selected>3 个任务</option><option value="4">4 个任务</option>
              </select>
              <button id="parallelSplit" class="parallel-primary">拆分任务</button>
            </div>
          </div>
          <div id="parallelCards"></div>
          <p id="parallelHint" class="parallel-note"></p>
        </fieldset>
      </section>
      <section id="parallelProgress" hidden>
        <div id="parallelEmpty" hidden>
          <h3>还没有任务</h3><p>拆分一个目标，或在工作台添加单个任务。</p>
          <button id="parallelStart">拆分目标</button>
        </div>
        <div id="parallelGroup">
          <div class="parallel-group-head">
            <select id="parallelBatch" aria-label="选择任务组"></select>
            <span id="parallelStats"></span>
          </div>
          <progress id="parallelMeter" value="0" max="1" aria-label="任务组完成进度"></progress>
          <p id="parallelRunner" class="parallel-note"></p>
          <div id="parallelTasks"></div>
        </div>
      </section>
    </div>
    <footer class="parallel-foot">
      <div class="parallel-connection"><span id="parallelNetwork" role="alert"></span><button id="parallelRetry" hidden>重试</button></div>
      <div id="parallelFeedback" role="status"></div>
      <div class="parallel-buttons">
        <button id="parallelAssign" class="parallel-primary">批量分派</button>
        <button id="parallelSummary">复制汇总</button>
        <button id="parallelRun" class="parallel-primary">本地并行运行</button>
      </div>
    </footer>`;

  const confirmBox = document.createElement("dialog");
  confirmBox.id = "parallelConfirm";
  confirmBox.setAttribute("aria-labelledby","parallelConfirmTitle");
  confirmBox.innerHTML = `
    <h2 id="parallelConfirmTitle"></h2>
    <p id="parallelConfirmInfo"></p>
    <textarea readonly id="parallelManual" aria-label="手动复制内容" rows="7" hidden></textarea>
    <div class="parallel-buttons">
      <button id="parallelCancel">取消</button>
      <button id="parallelOK" class="parallel-primary">确认</button>
    </div>`;
  document.body.append(parallel,confirmBox);

  const plans = new Map();
  const selected = new Set();
  let team = null;
  let acting = false;
  let polling;
  let view = "plan";
  let batch = "";
  let lastList = "";
  let lastPeers = "";
  const cards = el("parallelCards");
  const taskList = el("parallelTasks");
  const groupKey = task => task.batch_id || "";
  const groupTasks = () => tasks.filter(t => groupKey(t) === batch).sort((a,b) => a.id-b.id);
  const activeRun = task => team?.runs?.find(run => run.task_id === task.id && run.status === "running");
  const eligible = task => task.status === "todo" && !task.claim && !activeRun(task) && (!task.assignee || task.assignee === "Codex");
  const selectedTasks = () => groupTasks().filter(t => eligible(t) && selected.has(t.id));
  const roomName = () => state.rooms?.find(r => Number(r.id) === room)?.name || "群 #" + room;
  const fileList = task => task.claim?.files?.length ? task.claim.files.join("\n") : task.locked_files || "";
  const make = (tag,cls,content) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (content != null) node.textContent = content;
    return node;
  };

  function feedback(message, error = false) {
    const node = el("parallelFeedback");
    node.textContent = message;
    node.classList.toggle("is-error",error);
  }

  // Scope an approval to a single dialog invocation. Escape always cancels it.
  function ask(title, info, ok, manual = "") {
    if (confirmBox.open) return Promise.resolve(false);
    el("parallelConfirmTitle").textContent = title;
    el("parallelConfirmInfo").textContent = info;
    el("parallelOK").textContent = ok;
    el("parallelCancel").hidden = Boolean(manual);
    const source = el("parallelManual");
    source.hidden = !manual;
    source.value = manual;
    confirmBox.returnValue = "";
    confirmBox.showModal();
    if (manual) { source.focus(); source.select(); }
    else el("parallelCancel").focus();
    return new Promise(resolve => confirmBox.addEventListener("close",() => {
      source.value = "";
      resolve(confirmBox.returnValue === "ok");
    },{once:true}));
  }
  el("parallelOK").onclick = () => confirmBox.close("ok");
  el("parallelCancel").onclick = () => confirmBox.close();
  for (const box of [parallel,confirmBox]) box.addEventListener("keydown", e => {
    if (e.key === "Escape") e.stopPropagation();
  });

  async function copyTeam(content, message) {
    const rid = room;
    try {
      await navigator.clipboard.writeText(content);
      if (current(rid) && parallel.open) feedback(message);
    } catch {
      if (current(rid) && parallel.open) await ask("手动复制","剪贴板不可用，请按 Ctrl+C 复制已选内容。","关闭",content);
    }
  }

  function showView(next) {
    view = next;
    const plan = next === "plan";
    el("parallelPlanTab").setAttribute("aria-pressed",String(plan));
    el("parallelProgressTab").setAttribute("aria-pressed",String(!plan));
    el("parallelProgress").hidden = plan;
    el("parallelPlan").hidden = !plan;
    el("parallelBody").scrollTop = 0;
    feedback("");
    updateActions();
  }

  function updateActions() {
    const planning = view === "plan";
    const unavailable = !team || acting || !el("parallelRetry").hidden;
    const count = selected.size;
    el("parallelEditor").disabled = acting;
    el("parallelClose").disabled = acting;
    el("parallelPlanTab").disabled = el("parallelProgressTab").disabled = acting;
    el("parallelBatch").disabled = acting;
    el("parallelAssign").hidden = !planning || !cards.childElementCount;
    el("parallelAssign").disabled = unavailable;
    el("parallelAssign").textContent = "批量分派 " + cards.childElementCount + " 项";
    el("parallelSummary").hidden = el("parallelRun").hidden = planning || !tasks.length;
    el("parallelSummary").disabled = !team || acting;
    el("parallelRun").disabled = unavailable || !team?.codex?.available || !count;
    el("parallelRun").textContent = "本地并行运行" + (count ? " (" + count + ")" : "");
    for (const box of taskList.querySelectorAll("input[type=checkbox]")) {
      box.disabled = unavailable || !team?.codex?.available || (count >= 4 && !box.checked);
    }
    for (const button of taskList.querySelectorAll("button")) button.disabled = unavailable;
  }

  const roomLabel = () => room + " 号群";
  const approvalStep = () => "在 " + roomLabel() + " 顶部点击「核对申请」，或打开「连接中心 → 连接申请」，核对配对码和协作名后再批准。";
  function accessState() {
    const target = roomLabel();
    const name = target + " · Codex ";
    const data = team?.access;
    if (!el("parallelRetry").hidden) return ["unknown",name + "授权状态同步失败","请重试后确认本群权限。"];
    if (!data) return ["unknown",name + (team ? "授权状态未知" : "正在核对授权…"),""];
    const other = (data.other_rooms || []).filter(id => id !== room).map(id => id + " 号群").join("、");
    const scope = other && !data.writable ? other + " 的授权不适用于 " + target + "。" : "";
    const pending = data.pending > 0 ? data.pending + " 个申请待审核" : "";
    const temporary = data.temporary > 0 ? data.temporary + " 个临时协作" : "";
    const status = data.writable ? "本群可用" : temporary ? "仅已批准的会话可用" : "本群未授权";
    const title = name + [status,temporary,pending].filter(Boolean).join(" · ");
    if (data.codex_member === false) {
      return ["missing",name + "尚未加入本群",scope + "请先在本群添加 Codex 成员，再从目标窗口发起 join。"];
    }
    if (pending) return ["pending",title,scope + approvalStep() + "使用新版接力指令的窗口会自动加入。"];
    if (data.writable) return ["ready",title,"在目标窗口先调用 join，成功后再等待或认领任务。"];
    return ["needed",title,scope + "把接入指令粘贴到目标窗口。需审核时，请" + approvalStep()];
  }
  function showAccess() {
    const [status,title,tip] = accessState();
    const box = el("parallelAccess");
    if (box.dataset.state !== status) box.dataset.state = status;
    if (el("parallelAccessTitle").textContent !== title) el("parallelAccessTitle").textContent = title;
    if (el("parallelAccessTip").textContent !== tip) el("parallelAccessTip").textContent = tip;
  }
  function showPeers() {
    const peers = team.sessions || [];
    const signature = JSON.stringify(peers.map(s => [s.label,s.kind,s.agent,s.status,s.task_id]));
    if (signature === lastPeers) return;
    lastPeers = signature;
    el("parallelOnline").textContent = "在线会话 · " + peers.length;
    const box = el("parallelSessions");
    if (!peers.length) {
      box.textContent = "还没有会话加入。可先分派任务，再复制接力指令。";
    } else {
      const states = {online:"在线",waiting:"等待分工",busy:"处理中"};
      box.replaceChildren(...peers.map(peer => {
        const chip = make("span","parallel-peer");
        const identity = peer.kind === "codex" ? "本地 Codex" : peer.agent;
        chip.append(make("b","",peer.label),make("span","",(identity && identity !== peer.label ? identity + " · " : "") +
          (states[peer.status] || "在线") + (peer.task_id ? " #" + peer.task_id : "")));
        return chip;
      }));
    }
    for (const owner of cards.querySelectorAll("select")) fillOwners(owner,owner.value);
    if (editing && dialog.open) {
      const owner = field("assignee");
      fillOwners(owner,owner.value);
    }
  }

  function updateTeam(data) {
    team = data;
    el("parallelRetry").hidden = true;
    el("parallelNetwork").textContent = "";
    showAccess();
    showPeers();
    showProgress();
    updateActions();
  }

  entry.onclick = () => {
    if (parallel.open || !current(room)) return;
    const plan = plans.get(room);
    team = null;
    lastPeers = lastList = "";
    batch = plan?.batch || "";
    el("parallelRoom").textContent = roomLabel() + " · " + roomName();
    el("parallelOnline").textContent = "在线会话";
    el("parallelSessions").textContent = "正在同步…";
    el("parallelNetwork").textContent = "";
    el("parallelRetry").hidden = true;
    showAccess();
    el("parallelGoal").value = plan?.draftGoal || "";
    el("parallelCount").value = plan?.draftCount || "3";
    el("parallelEmpty").hidden = el("parallelGroup").hidden = true;
    taskList.replaceChildren();
    createCards(plan?.items || []);
    showView(plan?.view || (tasks.some(t => t.batch_id) ? "progress" : "plan"));
    parallel.showModal();
    refresh();
    schedulePoll();
  };
  function closeTeam() {
    clearTimeout(polling);
    selected.clear();
    const plan = plans.get(room) || {};
    plans.set(room,{...plan, view, batch, draftGoal:el("parallelGoal").value, draftCount:el("parallelCount").value, items:readCards()});
    parallel.close();
    revision++;
    if (current(room) && state.mode === "workbench") refresh();
  }
  function schedulePoll() {
    clearTimeout(polling);
    polling = setTimeout(async () => {
      if (!parallel.open) return;
      if (!document.hidden && !acting) await refresh();
      if (parallel.open) schedulePoll();
    }, 5500);
  }
  el("parallelRetry").onclick = refresh;
  el("parallelClose").onclick = closeTeam;
  parallel.addEventListener("cancel",e => { e.preventDefault(); if (!acting) closeTeam(); });
  el("parallelPlanTab").onclick = el("parallelStart").onclick = () => showView("plan");
  el("parallelProgressTab").onclick = () => showView("progress");

  function readCards() {
    return Array.from(cards.children,card => Object.fromEntries(
      Array.from(card.querySelectorAll("[name]"), control => [control.name,control.value.trim()])));
  }
  function createCards(items) {
    cards.replaceChildren(...items.map((item,index) => {
      const card = make("section","parallel-card");
      card.setAttribute("aria-label","任务 " + (index+1));
      card.innerHTML = `
        <div class="parallel-line"><h3></h3><label class="parallel-owner">负责人<select name="assignee"></select></label></div>
        <label>标题<input name="title" autocomplete="off" maxlength="512" required></label>
        <label>说明<textarea name="description" rows="3" maxlength="65536"></textarea></label>
        <label>约定文件<textarea name="locked_files" rows="2" maxlength="16384" placeholder="可选，每行一个相对路径"></textarea></label>`;
      card.querySelector("h3").textContent = "任务 " + (index+1);
      fillOwners(card.querySelector("select"),item.assignee || "");
      for (const control of card.querySelectorAll("[name]")) control.value = item[control.name] || "";
      return card;
    }));
    el("parallelHint").textContent = items.length
      ? "分派后进入本群工作台，不会自动执行。请为各任务约定互不重叠的文件，认领后生效。"
      : "分派后可复制接力指令到已有会话，或选择本地 Codex 只读运行。完成的结果会保存在任务里，等你验收。";
    el("parallelSplit").textContent = items.length ? "重新拆分" : "拆分任务";
    el("parallelSplit").classList.toggle("parallel-primary",!items.length);
    updateActions();
  }
  function templates(goal,count) {
    const parts = [
      ["核心实现","明确输入、输出与异常处理，完成核心逻辑，列出接口和验证方法。"],
      ["界面交互","梳理操作流程与不同窗口尺寸下的布局，完善反馈、空状态和错误提示。"],
      ["测试验证","设计正常、边界和失败用例，记录实际验证范围、复现步骤和遗留风险。"],
      ["集成验收","整理接口依赖、验收清单与回退方案。核对各项交付，标出待确认问题。"]
    ];
    if (count === 2) parts.splice(1,1);
    const compact = goal.replace(/\s+/g," ");
    const chars = Array.from(compact);
    const title = chars.slice(0,40).join("") + (chars.length > 40 ? "…" : "");
    return parts.slice(0,count).map(([name,work]) => ({
      title:name + " · " + title, description:work + "\n共同目标：" + goal,
      assignee:"", locked_files:""
    }));
  }
  el("parallelSplit").onclick = async () => {
    const goal = el("parallelGoal").value.trim();
    const count = Number(el("parallelCount").value);
    if (!goal) {
      feedback("请填写总目标。",true);
      el("parallelGoal").focus();
      return;
    }
    if (cards.childElementCount && !await ask("重新拆分目标","将替换当前未分派的任务卡，已发布的任务不受影响。","重新拆分")) return;
    plans.set(room,{goal,count:String(count)});
    createCards(templates(goal,count));
    feedback("");
    cards.scrollIntoView({block:"start",behavior:"instant"});
  };
  // Validate only new input. Old free-form file notes remain readable and editable.
  function pathError(value, index = 0, seen = new Map()) {
    const paths = new Set();
    const reserved = /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/iu;
    for (const line of value.split(/\r?\n/)) {
      const raw = line.trim().normalize("NFC").replace(/\\/g,"/");
      if (!raw) continue;
      const parts = raw.split("/").filter(p => p && p !== ".");
      if (!parts.length || raw.startsWith("/") || raw.length > 1024 || /[\x00-\x1f\x7f<>:"|?*]/.test(raw) ||
          parts.some(p => p.length > 255 || /[ .]$/.test(p) || reserved.test(p.split(".")[0].trimEnd()))) {
        return "请逐行填写工作区相对路径，不可使用上级目录、保留名称或通配符。";
      }
      const path = parts.join("/").toLowerCase();
      paths.add(path);
      if (paths.size > 128 || value.length > 16384) return "每项任务最多约定 128 个相对路径，共 16,384 字符。";
      for (const [held,slot] of seen) {
        if (slot !== index && (held === path || path.startsWith(held + "/") || held.startsWith(path + "/"))) {
          return "任务 " + (slot+1) + " 和 " + (index+1) + " 约定了相同文件或重叠目录，请先调整。";
        }
      }
      seen.set(path,index);
    }
    return "";
  }
  el("parallelAssign").onclick = async () => {
    if (acting || !cards.childElementCount) return;
    const items = readCards();
    const plan = plans.get(room);
    const report = (control,message) => { feedback(message,true); control.focus(); };
    if (plan?.goal !== el("parallelGoal").value.trim() || plan?.count !== el("parallelCount").value) {
      report(el("parallelSplit"),"目标或数量有变，请先重新拆分，或恢复原值并编辑任务卡。");
      return;
    }
    const paths = new Map();
    for (const [i,item] of items.entries()) {
      const card = cards.children[i];
      if (!item.title) return report(card.querySelector("input"),"请填写任务 " + (i+1) + " 的标题。");
      const error = pathError(item.locked_files,i,paths);
      if (error) return report(card.querySelector("[name=locked_files]"),error);
    }
    // Keep the same key if a reply was lost and this exact plan is retried.
    const signature = JSON.stringify(items);
    if (plan.signature !== signature) {
      plan.signature = signature;
      plan.key = Array.from(crypto.getRandomValues(new Uint8Array(16)),byte => byte.toString(16).padStart(2,"0")).join("");
    }
    await act({action:"plan",items,plan_key:plan.key},"已分派 " + items.length + " 项任务。", response => {
      batch = response.tasks[0].batch_id;
      tasks = response.tasks.concat(tasks.filter(t => groupKey(t) !== batch));
      plans.delete(room);
      el("parallelGoal").value = "";
      createCards([]);
      filter.value = "";
      selected.clear();
      lastList = "";
      showView("progress");
      draw();
      showProgress();
    });
  };

  // Never infer that an MCP session can modify files just because it joined a room.
  function sessionLabel() {
    return "协作-" + Array.from(crypto.getRandomValues(new Uint8Array(5)),
      byte => byte.toString(16).padStart(2,"0")).join("");
  }
  function joinExample(label, taskId) {
    const wait = "warroom_team(action='wait', room_id=" + room +
      (taskId ? ", task_id=" + taskId : "") + ", timeout_seconds=45)";
    return [
      "目标仅限 AI-WarRoom " + roomLabel() + "。所有操作均带上该 room_id，不切换到其他群。先调用",
      "warroom_team(action='join', room_id=" + room + ", label=" + JSON.stringify(label) + ", auto_join=true)",
      "若返回 pending=true，请立即向我展示返回的 6 位配对码和协作名，提醒我" + approvalStep() +
        "然后直接调用 " + wait + " 等待批准和任务，不要让我重输 join。",
      "若仍待批准或等待超时，只可继续相同的 wait。若被拒绝、撤销或发生错误，请停止并告诉我。未批准前不要查询或操作任务。",
      "请沿用服务端返回的协作名。若 routing=connection，该连接只能供一个窗口协作，请勿跨窗口复用。缺少 warroom_team 时，请提醒我在客户端重新加载 MCP 连接。",
      taskId ? "若通过 wait 等待批准，必须确认返回的 task.id 为 " + taskId + " 且尚未认领。" :
        "若 join 直接成功，核对 room_id=" + room + " 后调用 " + wait + " 等待分工。收到任务后告诉我任务编号和标题。"
    ].join("\n");
  }
  el("parallelJoin").onclick = () => {
    const [,title,tip] = accessState();
    const example = joinExample(sessionLabel());
    ask("让已有会话加入 " + roomLabel(),
      title + "\n" + tip + "\n\n把下方指令粘贴到一个目标窗口即可。每次打开都会生成新协作名，已接入的对话沿用原名。其他窗口请重新打开此页获取独立指令。客户端无法区分对话时，每个窗口需独立连接。","关闭",example);
  };
  function handoff(task) {
    const assigned = task.assignee && !members().includes(task.assignee);
    const label = assigned ? task.assignee : sessionLabel();
    const ids = ", room_id=" + room + ", task_id=" + task.id;
    return [
      "请在当前" + (assigned || !task.assignee ? "" : " " + task.assignee + " ") + "窗口接力 AI-WarRoom " + roomLabel() + " 的任务 #" + task.id + "。使用独立 MCP 会话。" +
        (assigned ? "仅限指定会话「" + label + "」，返回名称不符请停止。" : ""),
      joinExample(label, task.id),
      "仅在成功加入、返回 session 且确认 room_id=" + room + " 后，才认领指定任务 #" + task.id +
        "。调用 warroom_team(action='claim'" + ids + ", expected_version=" + task.version + ")。认领成功前不要开始工作。",
      "动工前核对本地工作目录与授权范围。目录不明或权限不足时请暂停并告诉我。",
      "认领失败或任务有更新时，请停止并向我核对。只处理已确认的文件范围。需要增加文件时请先征得同意。",
      "在本窗口完成并回报结果。每 30 分钟内用 warroom_team(action='progress'" + ids + ", result='实际进度') 续期，失去认领即停止。完成后用 warroom_team(action='submit'" + ids + ", result='实际成果、验证记录及遗留问题') 提交验收。无法继续时请释放占用。",
      "", "任务：" + task.title, task.description || "", "约定文件：\n" + (fileList(task) || "尚未约定，修改前请确认。")
    ].join("\n");
  }
  function summary() {
    const rows = groupTasks();
    return [roomName() + " · " + el("parallelStats").textContent,
      ...rows.map(t => [
        "#" + t.id + " " + t.title + " · " + taskOwner(t) + " · " + (labels[t.status] || t.status),
        fileList(t) ? "文件：" + fileList(t) : "",
        "结果：" + (t.result_summary || "尚未提交")
      ].filter(Boolean).join("\n"))
    ].join("\n\n");
  }
  el("parallelSummary").onclick = () => copyTeam(summary(),"已复制当前任务组的汇总");

  function showProgress() {
    const groups = new Map();
    for (const task of tasks) {
      const key = groupKey(task);
      if (!groups.has(key) || groups.get(key).id > task.id) groups.set(key,task);
    }
    if (!groups.has(batch) || (!batch && !lastList && !plans.get(room)?.view && groups.size > 1)) {
      batch = Array.from(groups.keys()).find(Boolean) || "";
      selected.clear();
    }
    el("parallelEmpty").hidden = Boolean(tasks.length);
    el("parallelGroup").hidden = !tasks.length;
    const picker = el("parallelBatch");
    const choices = Array.from(groups, ([key,t]) => [key,key ? "任务组 #" + t.id + " · " +
      t.title.replace(/^(核心实现|界面交互|测试验证|集成验收) · /,"") : "独立任务"]);
    const signature = JSON.stringify(choices);
    if (picker.dataset.choices !== signature) {
      picker.replaceChildren(...choices.map(([key,label]) => new Option(label,key)));
      picker.dataset.choices = signature;
    }
    picker.value = batch;
    const rows = groupTasks();
    const done = rows.filter(t => t.status === "done").length;
    const review = rows.filter(t => t.status === "review").length;
    el("parallelStats").textContent = done + " / " + rows.length + " 已完成" + (review ? " · " + review + " 待验收" : "");
    el("parallelMeter").max = rows.length || 1;
    el("parallelMeter").value = done;
    el("parallelRunner").textContent = team?.codex?.available
      ? "勾选 1 至 4 项未分配或交给 Codex 的待办，可用本地 Codex 只读运行。也可复制接力指令到已有窗口。"
      : "本群暂不可用本地运行。请确认已添加 Codex 成员并配置可用的 CLI，或复制接力指令到已接入的窗口。";
    for (const id of selected) {
      if (!rows.some(t => t.id === id && eligible(t))) selected.delete(id);
    }
    const runs = team?.runs || [];
    const listSignature = JSON.stringify([rows,runs,team?.codex?.available]);
    if (lastList === listSignature) return;
    lastList = listSignature;
    const focus = document.activeElement;
    const keepId = focus?.closest(".parallel-task")?.dataset.id;
    const keepAction = focus?.dataset.action;
    const scroll = el("parallelBody").scrollTop;
    taskList.replaceChildren(...rows.map(progressCard));
    if (keepId) {
      const card = Array.from(taskList.children).find(node => node.dataset.id === keepId);
      const next = Array.from(card?.querySelectorAll("[data-action]") || []).find(node => node.dataset.action === keepAction);
      (next || card?.querySelector("button") || picker).focus({preventScroll:true});
    }
    el("parallelBody").scrollTop = scroll;
  }
  el("parallelBatch").onchange = event => {
    batch = event.target.value;
    selected.clear();
    showProgress();
    updateActions();
    feedback("");
  };

  function progressCard(task) {
    const node = make("article","parallel-task");
    node.dataset.id = task.id;
    const top = make("div","parallel-task-top");
    const title = make("button","parallel-link","#" + task.id + " " + task.title);
    title.dataset.action = "edit";
    title.setAttribute("aria-label","任务详情 #" + task.id + " " + task.title);
    title.onclick = () => edit(task);
    const badge = make("span","parallel-status",labels[task.status] || task.status);
    badge.dataset.status = task.status;
    top.append(title,badge);
    const owner = make("div","parallel-note");
    owner.textContent = task.claim ? taskOwner(task) + " 已认领 · " +
      new Date(task.claim.expires * 1000).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"}) + " 到期" :
      (task.submitted_by ? "提交人 · " : "负责人 · ") + taskOwner(task);
    node.append(top,owner);
    const files = fileList(task);
    if (files) node.append(make("div","parallel-files",(task.claim ? "占用文件" : "约定文件") + "\n" + files));
    if (task.result_summary) node.append(make("p","parallel-result",task.result_summary));

    const worker = activeRun(task);
    const run = worker || team?.runs?.find(r => r.task_id === task.id);
    if (worker) node.append(make("p","parallel-note","本地 Codex 正在只读运行"));
    else if (run && !task.claim && task.status !== "done" && ["failed","cancelled"].includes(run.status)) {
      node.append(make("p",run.status === "failed" ? "is-error" : "parallel-note",
        (run.status === "failed" ? "上次运行失败" : "上次运行已停止") + (run.error ? " · " + run.error : "")));
    }
    const controls = make("div","parallel-buttons");
    const add = (action,label,onclick,cls = "") => {
      const button = make("button",cls,label);
      button.dataset.action = action;
      button.onclick = onclick;
      controls.append(button);
    };
    if (team?.codex?.available && eligible(task)) {
      const select = make("label","parallel-choice");
      const box = make("input");
      box.type = "checkbox";
      box.dataset.action = "select";
      box.setAttribute("aria-label","选择任务 #" + task.id + " 本地运行");
      box.checked = selected.has(task.id);
      box.onchange = () => {
        if (box.checked && selected.size < 4) selected.add(task.id);
        else { selected.delete(task.id); box.checked = false; }
        updateActions();
      };
      select.append(box,"本地运行");
      controls.append(select);
    }
    if (worker || task.claim) {
      add(worker ? "stop" : "release", worker ? "停止运行" : "回收任务",() => release(task));
    } else if (task.status === "review") {
      add("accept","验收完成",() => act({status:"done"},"任务 #" + task.id + " 已验收。",null,task),"parallel-primary");
    } else if (task.status === "todo" && task.assignee !== "User" && task.assignee !== "System") {
      add("copy","复制接力指令",() => copyTeam(handoff(task),"已复制任务 #" + task.id + " 的接力指令，请粘贴到对应会话。"));
    }
    if (controls.children.length) node.append(controls);
    return node;
  }

  async function act(payload,message,after,task) {
    const rid = room;
    if (acting || !current(rid)) return;
    acting = true;
    updateActions();
    const detail = dialog.open;
    if (detail) {
      el("officeRelease").disabled = true;
      el("officeError").textContent = "";
    }
    feedback("正在处理…");
    try {
      const response = task ? await patchTask(task,payload) : await api("/api/rooms/" + rid + "/team",{
        method:"POST", headers:{"Content-Type":"application/json","X-WarRoom-UI":"1"}, body:JSON.stringify(payload)
      });
      if (!current(rid)) return;
      if (after) after(response);
      if (parallel.open) feedback(message);
      else showToast(message);
    } catch (error) {
      if (!current(rid)) return;
      if (detail) el("officeError").textContent = error.message;
      feedback("操作失败，" + error.message,true);
    } finally {
      if (current(rid)) await refresh();
      acting = false;
      updateActions();
      reconcile();
    }
  }

  async function release(task) {
    if (!task?.claim && !activeRun(task)) return;
    const worker = activeRun(task);
    const ok = await ask(worker ? "停止本地运行" : "回收任务 #" + task.id,
      task.title + "\n\n" + (worker ? "将停止该任务的本地 Codex 进程，未提交的结果可能丢失。"
        : "回收将解除 " + taskOwner(task) + " 的认领及文件占用。已有外部窗口不会自动停止，请先确认对方已停止处理。"),
      worker ? "停止运行" : "确认回收");
    if (!ok || !current(Number(task.room_id))) return;
    await act(worker ? {action:"stop",task_id:task.id, session:worker.session}
      : {action:"release",task_id:task.id,expected_version:task.version},worker ? "已停止本地运行。" : "已回收任务。");
  }
  el("officeRelease").onclick = async () => {
    const original = latest();
    if (!original?.claim) return;
    if (!parallel.open) {
      // A bare /tasks response cannot distinguish a local worker from an MCP claim.
      try {
        const data = await api("/api/rooms/" + room + "/team",{signal:AbortSignal.timeout(15000)});
        if (!dialog.open || latest()?.id !== original.id || !current(Number(original.room_id))) return;
        team = data;
        if (!data.tasks.some(t => t.id === original.id && t.version === original.version)) {
          await refresh();
          return;
        }
      } catch (err) {
        el("officeError").textContent = "未能确认占用信息，请重试。" + err.message;
        return;
      }
    }
    await release(original);
  };
  el("parallelRun").onclick = async () => {
    const rid = room;
    const selectedRows = selectedTasks();
    if (!team?.codex?.available || !selectedRows.length || selectedRows.length > 4 || acting) return;
    const {program,pin} = team.codex;
    const items = selectedRows.map(({id,version}) => ({id,version}));
    const ok = await ask("确认启动本地 Codex",
      "程序路径\n" + program + (pin ? "\n程序指纹\n" + pin : "") +
      "\n\n" + selectedRows.map(t => "#" + t.id + " " + t.title).join("\n") +
      "\n\n每项任务启动独立临时只读会话，向 Codex 提交任务标题、说明及约定路径清单，可能消耗账号额度。请先核对是否含有敏感信息。" +
      "\n\n会话在空白临时目录中运行，不读取项目上下文，不会自动写回文件或接管已有聊天窗口。结果保存到任务，等待你验收。",
      "启动 " + items.length + " 个会话");
    if (!ok || !current(rid) || !parallel.open) return;
    if (team?.codex?.program !== program || team?.codex?.pin !== pin || !el("parallelRetry").hidden ||
        items.some(item => !selectedTasks().some(t => t.id === item.id && t.version === item.version))) {
      feedback("程序路径或所选任务已更新，请重新确认。",true);
      return;
    }
    await act({action:"run",tasks:items,confirmed:true,program,pin},"已提交本地运行请求。",() => selected.clear());
  };

  window.WarRoomOffice = {render, add, onEvent};
})();

