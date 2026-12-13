const EMOJIS = ["😀", "😂", "🥰", "🤔", "👀", "👍", "👏", "🔥", "⚡", "✨", "🎉", "💡", "🛠️", "📌", "🤝", "❤️"];

const MODEL_PRESETS = {
  DeepSeek: [
    { value: "deepseek-flash", label: "deepseek-flash" },
    { value: "deepseek-v4-pro", label: "deepseek-v4-pro" },
    { value: "deepseek-reasoner", label: "deepseek-reasoner" },
  ],
  Antigravity: [], Codex: [{value:"codex-default",label:"跟随 Codex 客户端"}],
  Qwen: [
    { value: "qwen-plus", label: "qwen-plus" },
    { value: "qwen-max", label: "qwen-max" },
    { value: "qwen3-coder-plus", label: "qwen3-coder-plus" },
    { value: "qwen-turbo", label: "qwen-turbo" },
  ],
};

const state = {
  rooms: [],
  currentRoomId: 1,
  messages: [],
  members: {},
  roomMembers: {},
  agentState: {},
  mode: "chat",
  agentsConfig: {},
  typingAgents: new Set(),
  replyToMsg: null,
  editingMemberId: null,
  tempAvatarUrl: null,
  pendingAttachments: [],
  uploadingCount: 0,
};

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fileIcon(name) {
  const ext = String(name || "").split(".").pop().toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) return "🖼️";
  if (["js", "mjs", "ts", "py", "cs", "html", "css", "json", "yml", "yaml"].includes(ext)) return "💻";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return "📦";
  if (["md", "txt", "log", "csv"].includes(ext)) return "📄";
  return "📎";
}

const el = (id) => document.getElementById(id);

function showToast(text) {
  const t = el("toast");
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add("hidden"), 2500);
}

async function copyText(text, success) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(success);
  } catch {
    showToast("无法写入剪贴板，请切回 AI-WarRoom 窗口并检查剪贴板权限。");
  }
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const oldNames = { Antigravity:["Gemini"], DeepSeek:[], Codex:["GPT"], Qwen:["千问"] };
function formatContent(str, mentions = []) {
  const plain = s => escapeHtml(s).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const names = new Set();
  for (const id of mentions) {
    if (typeof id !== "string" || !Object.hasOwn(state.members, id)) continue;
    for (const name of [id, state.members[id].display_name, ...(Object.hasOwn(oldNames,id) ? oldNames[id] : [])]) {
      if (name) names.add(name);
    }
  }
  if (!names.size) return plain(str);
  const tokens = Array.from(names).sort((a,b)=>b.length-a.length).map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
  const pattern = new RegExp("(?<![a-z0-9_.%+\\-])[@＠](?:"+tokens.join("|")+")(?![a-z0-9_-])","gi");
  let html = "", offset = 0;
  for (const hit of str.matchAll(pattern)) {
    html += plain(str.slice(offset,hit.index)) + '<span class="mention-hl">' + escapeHtml(hit[0]) + '</span>';
    offset = hit.index + hit[0].length;
  }
  return html + plain(str.slice(offset));
}

function memberOf(id) {
  return (
    state.members[id] || {
      id,
      display_name: id,
      title: "",
      title_color: "#4f8cff",
      avatar_url: "",
      avatar_emoji: id.slice(0, 2),
      frame: "none",
      bio: "",
    }
  );
}

function buildAvatarHtml(member, sizePx = 40) {
  const frameCls = member.frame && member.frame !== "none" ? `frame-${escapeHtml(member.frame)}` : "";
  const inner = /^\/api\/avatars\/[\p{L}\p{N}_-]{1,32}-[a-f0-9]{16}\.(png|jpg|gif|webp)$/u.test(member.avatar_url || "")
    ? `<img src="${escapeHtml(member.avatar_url)}" alt="${escapeHtml(member.display_name)}" />`
    : escapeHtml(member.avatar_emoji || member.display_name.slice(0, 2));
  return `
    <div class="avatar-box ${frameCls}" style="--av-size:${sizePx}px">
      <div class="avatar-inner av-${escapeHtml(member.id)}">${inner}</div>
    </div>
  `;
}

function renderRailMe() {
  el("btnMyProfile").innerHTML = buildAvatarHtml(memberOf("User"), 40);
}

function renderRooms() {
  const q = (el("roomSearch").value || "").trim().toLowerCase();
  const list = el("roomList");
  list.innerHTML = "";
  for (const r of state.rooms) {
    if (q && !r.name.toLowerCase().includes(q)) continue;
    const li = document.createElement("li");
    li.className = `conv-item ${r.id === state.currentRoomId ? "active" : ""}`;
    const preview = r.last_content
      ? `${r.last_sender ? r.last_sender + ": " : ""}${r.last_content}`
      : r.description || "暂无消息";
    const t = (r.last_time || "").slice(11, 16);
    li.innerHTML = `
      <div class="conv-avatar">${escapeHtml(r.name.slice(0, 2))}</div>
      <div class="conv-info">
        <div class="conv-top">
          <span class="conv-name">${escapeHtml(r.name)}</span>
          <span class="conv-time">${escapeHtml(t)}</span>
        </div>
        <div class="conv-preview">${escapeHtml(preview)}</div>
      </div>
    `;
    li.onclick = () => selectRoom(r.id);
    list.appendChild(li);
  }

  const cur = state.rooms.find((r) => r.id === state.currentRoomId);
  if (cur) {
    el("currentRoomName").textContent = cur.name;
    el("annBody").textContent = cur.announcement || "暂无群公告";
  }
}

function renderMemberPicker(containerId, selectedIds) {
  const box = el(containerId);
  if (!box) return;
  const chosen = new Set(selectedIds || []);
  box.innerHTML = Object.values(state.members)
    .map((m) => {
      const locked = m.id === "User";
      const checked = locked || chosen.has(m.id) ? "checked" : "";
      return `<label class="picker-item"><input type="checkbox" value="${escapeHtml(m.id)}" ${checked} ${locked ? "disabled" : ""} /> <span>${escapeHtml(m.display_name || m.id)}</span></label>`;
    })
    .join("");
}

function collectPicker(containerId) {
  const box = el(containerId);
  if (!box) return [];
  const ids = [...box.querySelectorAll('input[type="checkbox"]')]
    .filter((c) => c.checked)
    .map((c) => c.value);
  if (!ids.includes("User")) ids.unshift("User");
  return ids;
}

function isLocalBaseUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol==="http:" && !u.username && ["127.0.0.1","localhost","[::1]"].includes(u.hostname);
  } catch { return false; }
}

function agentHasAuth(cfg) {
  if (!cfg) return false;
  return Boolean(cfg.has_key) || isLocalBaseUrl(cfg.base_url);
}

function renderComposerAgents(list) {
  const agents = (list || []).filter((m) => m.id !== "User");
  const atBox = el("atPills");
  if (atBox) {
    atBox.innerHTML = agents
      .map((m) => `<button type="button" class="at-pill" data-mention="${escapeHtml(m.id)}">@${escapeHtml(m.display_name || m.id)}</button>`)
      .join("");
  }
  const spBox = el("speakPills");
  if (spBox) {
    spBox.innerHTML = agents
      .map((m) => `<button type="button" class="speak-pill" data-speak="${escapeHtml(m.id)}" title="让 ${escapeHtml(m.display_name || m.id)} 立即接话">⚡ ${escapeHtml(m.display_name || m.id)}</button>`)
      .join("");
  }
  const sel = el("senderSelect");
  if (sel) {
    const cur = sel.value || "User";
    sel.innerHTML = [`<option value="User">我（群主）</option>`]
      .concat(agents.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.display_name || m.id)}</option>`))
      .join("");
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }
}

const EFFORT_OPTS = {
  Codex: ["low", "medium", "high"],
  DeepSeek: ["off", "low", "high", "max"],
};

function applyMode() {
  const isWb = state.mode === "workbench";
  document.body.classList.toggle("workbench-mode", isWb);
  const panel = el("workbenchPanel");
  if (panel) panel.classList.toggle("hidden", !isWb);
  const btn = el("btnModeToggle");
  if (btn) btn.textContent = isWb ? "💬 群聊" : "🛠️ 工作台";
  if (isWb) renderWorkbench();
}

async function renderWorkbench() { return window.WarRoomOffice?.render(); }

function renderWbParams() {
  const box = el("wbParams");
  if (!box || box.contains(document.activeElement)) return;
  const ids = state.roomMembers[state.currentRoomId] || [];
  const agents = ids.map((i) => state.members[i]).filter((m) => m && m.id !== "User");
  box.innerHTML = agents.length
    ? agents
        .map((m) => {
          const cfg = state.agentsConfig[m.id] || {};
          const temp = cfg.temperature === undefined ? 0.7 : cfg.temperature;
          const maxTok = cfg.max_tokens === undefined ? 2048 : cfg.max_tokens;
          return `<div class="wb-param" data-agent="${escapeHtml(m.id)}">
            <div class="wb-param-name">${escapeHtml(m.display_name || m.id)}</div>
            <label>温度 <input type="number" step="0.1" min="0" max="1.5" value="${escapeHtml(String(temp))}" data-key="temperature" /></label>
            <label>max_tokens <input type="number" step="128" min="512" max="8192" value="${escapeHtml(String(maxTok))}" data-key="max_tokens" /></label>
          </div>`;
        })
        .join("")
    : `<div class="wb-empty">本群暂无 AI 成员</div>`;
  box.querySelectorAll("input").forEach((inp) => {
    inp.onchange = async () => {
      const wrap = inp.closest(".wb-param");
      const key = inp.dataset.key;
      const val = key === "temperature" ? Number(inp.value) : parseInt(inp.value, 10);
      try {
        await api(`/api/agents/${wrap.dataset.agent}/config`, {
          method: "POST",
          body: JSON.stringify({ [key]: val }),
        });
        await loadAllMeta();
        showToast("参数已保存");
      } catch (err) {
        showToast("保存失败: " + err.message);
      }
    };
  });
}

function renderMembers() {
  const list = el("memberList");
  list.innerHTML = "";
  const roomIds = (state.roomMembers && state.roomMembers[state.currentRoomId]) || Object.keys(state.members);
  const all = roomIds.map((id) => state.members[id]).filter(Boolean);
  renderComposerAgents(all);
  el("onlineBadge").textContent = `${all.length} 人`;
  for (const m of all) {
    const cfg = state.agentsConfig[m.id];
    const mode = (cfg && cfg.execution_mode) || "manual";
    const isApiOn = mode === "api" && cfg?.enabled && cfg.model && cfg.model !== "codex-default" && agentHasAuth(cfg);
    const isDesktop = mode === "desktop";
    const live = state.agentState[m.id];
    const liveText =
      live && ["thinking", "editing", "testing"].includes(live.state)
        ? live.state === "thinking"
          ? "思考中…"
          : live.state === "editing"
          ? "执行中…"
          : "测试中…"
        : "";
    const connection = window.WarRoomConnections?.status(m.id);
    const subText =
      m.id === "User"
        ? m.bio || "点击更换头像与资料"
        : connection ? connection
        : isDesktop
        ? "尚未启用接话"
        : isApiOn
        ? "API 已配置"
        : mode === "api"
        ? "API 未配置"
        : "等待 MCP 连接";
    const li = document.createElement("li");
    li.className = "member-item";

    let modelRowHtml = "";
    if (m.id !== "User" && cfg) {
      const presets = MODEL_PRESETS[m.id] || [];
      const curModel = cfg.model || (presets[0] && presets[0].value) || "";
      const seen = new Set();
      const opts = [];
      if(!curModel) opts.push({value:"",label:"选择模型…"});
      for (const p of presets) {
        if (!seen.has(p.value)) {
          seen.add(p.value);
          opts.push(p);
        }
      }
      if (curModel && !seen.has(curModel)) {
        opts.unshift({ value: curModel, label: curModel });
      }
      modelRowHtml = `
        <div class="member-model-row">
          <select class="member-model-sel" data-agent="${escapeHtml(m.id)}" title="切换 ${escapeHtml(m.display_name)} 模型型号">
            ${opts.map((opt) => `<option value="${escapeHtml(opt.value)}" ${opt.value === curModel ? "selected" : ""}>${escapeHtml(opt.label)}</option>`).join("")}
            <option value="__custom__">自定义型号…</option>
          </select>
        </div>
      `;
    }

    let effortRowHtml = "";
    if (m.id !== "User" && cfg && cfg.reasoning_effort !== undefined) {
      const efforts = EFFORT_OPTS[m.id] || ["", "low", "medium", "high"];
      const curEffort = cfg.reasoning_effort || "";
      effortRowHtml = `
        <div class="member-model-row">
          <select class="member-effort-sel" data-agent="${escapeHtml(m.id)}" title="思维量（下一轮生效）">
            ${efforts
              .map((o) => `<option value="${escapeHtml(o)}" ${o === curEffort ? "selected" : ""}>思维量：${escapeHtml(o || "默认")}</option>`)
              .join("")}
          </select>
        </div>
      `;
    }

    li.innerHTML = `
      ${buildAvatarHtml(m, 34)}
      <div class="member-info">
        <div class="member-name-row">
          <span class="member-name">${escapeHtml(m.display_name)}</span>
          ${m.title ? `<span class="wr-tag" style="background:${escapeHtml(m.title_color)}">${escapeHtml(m.title)}</span>` : ""}
        </div>
        <div class="member-sub">${escapeHtml(liveText || subText)}</div>
        ${modelRowHtml}
        ${effortRowHtml}
      </div>
      <span class="status-dot ${liveText ? "busy" : connection || m.id === "User" ? "api-on" : ""}"></span>
    `;
    const sel = li.querySelector(".member-model-sel");
    if (sel) {
      sel.onclick = (e) => e.stopPropagation();
      sel.onchange = async (e) => {
        e.stopPropagation();
        const val = sel.value;
        if (val === "__custom__") {
          openMemberModal(m.id);
          setTimeout(() => el("aModel").focus(), 60);
          return;
        }
        try {
          await api(`/api/agents/${m.id}/config`, {
            method: "POST",
            body: JSON.stringify({ model: val }),
          });
          await loadAllMeta();
          showToast(`${m.display_name} 模型已切换为 ${val}`);
        } catch (err) {
          showToast("切换失败: " + err.message);
        }
      };
    }
    const effortSel = li.querySelector(".member-effort-sel");
    if (effortSel) {
      effortSel.onclick = (e) => e.stopPropagation();
      effortSel.onchange = async (e) => {
        e.stopPropagation();
        try {
          await api(`/api/agents/${m.id}/config`, {
            method: "POST",
            body: JSON.stringify({ reasoning_effort: effortSel.value }),
          });
          await loadAllMeta();
          showToast(`${m.display_name} 思维量已设为 ${effortSel.value || "默认"}`);
        } catch (err) {
          showToast("设置失败: " + err.message);
        }
      };
    }
    li.onclick = () => openMemberModal(m.id);
    list.appendChild(li);
  }
}

function renderMessages() {
  const wrap = el("messagesWrap");
  wrap.innerHTML = "";
  const msgById = new Map(state.messages.map((m) => [m.id, m]));
  let lastTs = 0;

  for (const m of state.messages) {
    const ts = Date.parse(m.created_at || "") || 0;
    if (ts - lastTs > 5 * 60 * 1000) {
      const divT = document.createElement("div");
      divT.className = "time-divider";
      divT.textContent = (m.created_at || "").slice(5, 16).replace("T", " ");
      wrap.appendChild(divT);
    }
    lastTs = ts;

    if (m.sender === "System") {
      const sys = document.createElement("div");
      sys.className = "system-tip";
      sys.textContent = m.content;
      wrap.appendChild(sys);
      continue;
    }

    const mem = memberOf(m.sender);
    const isMe = m.sender === "User";
    const row = document.createElement("div");
    row.className = `msg-row ${isMe ? "is-me" : ""}`;

    let quoteHtml = "";
    if (m.reply_to && msgById.has(m.reply_to)) {
      const ref = msgById.get(m.reply_to);
      const refMem = memberOf(ref.sender);
      quoteHtml = `<div class="reply-quote">引用 ${escapeHtml(refMem.display_name)}: ${escapeHtml(ref.content.slice(0, 60))}</div>`;
    }

    const reasoningHtml = m.reasoning
      ? `<details class="reasoning-box"><summary>💭 查看思考过程（${m.reasoning.length} 字）</summary><div class="reasoning-body">${escapeHtml(m.reasoning)}</div></details>`
      : "";

    const tagHtml = mem.title
      ? `<span class="wr-tag" style="background:${escapeHtml(mem.title_color)}">${escapeHtml(mem.title)}</span>`
      : "";

    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    let attHtml = "";
    if (atts.length > 0) {
      const items = atts
        .map((a) => {
          try {
            if (!a || typeof a !== "object") return "";
            const rawUrl = typeof a.url === "string" ? a.url : "";
            const url = /^\/api\/uploads\/[0-9a-f]{16}\.[a-z0-9]{1,10}$/.test(rawUrl) ? rawUrl : "";
            const saveAs = a.download_name || "attachment.bin";
            const name = escapeHtml(String(a.name || "附件"));
            if (a.is_image && url) {
              return `<img class="att-img-thumb" src="${url}" alt="${name}" data-full="${url}" />`;
            }
            const metaParts = [formatBytes(a.size)];
            if (a.preview_chars) metaParts.push(`${a.preview_chars} 字${a.truncated ? "·已截断" : ""}`);
            return `
              <div class="att-file-card">
                <span class="att-file-ico">${fileIcon(a.name)}</span>
                <div class="att-file-info">
                  <div class="att-file-name" title="${name}">${name}</div>
                  <div class="att-file-meta">${escapeHtml(metaParts.join(" · "))}</div>
                </div>
                ${url ? `<a class="att-file-dl" href="${url}?name=${escapeHtml(encodeURIComponent(saveAs))}" download="${escapeHtml(saveAs)}">下载</a>` : ""}
              </div>
            `;
          } catch {
            return "";
          }
        })
        .filter(Boolean)
        .join("");
      if (items) attHtml = `<div class="msg-attachments ${m.content ? "" : "only-att"}">${items}</div>`;
    }

    row.innerHTML = `
      <div class="msg-av-trigger" style="cursor:pointer">${buildAvatarHtml(mem, 40)}</div>
      <div class="msg-col">
        <div class="msg-meta">
          ${tagHtml}
          <span class="msg-nick">${escapeHtml(mem.display_name)}</span>
        </div>
        ${reasoningHtml}
        <div class="bubble-wrap">
          <div class="bubble">${quoteHtml}${m.content ? formatContent(m.content, m.mentions) : ""}${attHtml}</div>
          <div class="bubble-actions">
            <button type="button" class="mini-act act-reply">引用</button>
            ${!isMe ? '<button type="button" class="mini-act act-at">@TA</button>' : ""}
            <button type="button" class="mini-act act-copy">复制</button>
          </div>
        </div>
      </div>
    `;
    row.querySelectorAll(".att-img-thumb").forEach((img) => {
      img.onclick = () => {
        el("lightboxImg").src = img.dataset.full || img.src;
        el("imgLightbox").classList.remove("hidden");
      };
    });
    row.querySelector(".msg-av-trigger").onclick = () => openMemberModal(m.sender);
    row.querySelector(".act-reply").onclick = () => {
      state.replyToMsg = m;
      el("replyPreviewText").textContent = `回复 ${mem.display_name}: ${m.content.slice(0, 50)}`;
      el("replyPreview").classList.remove("hidden");
      el("msgInput").focus();
    };
    const atBtn = row.querySelector(".act-at");
    if (atBtn) {
      atBtn.onclick = () => {
        const inp = el("msgInput");
        inp.value = (inp.value ? inp.value + " " : "") + `@${m.sender} `;
        inp.focus();
      };
    }
    row.querySelector(".act-copy").onclick = () => copyText(m.content, "已复制消息内容");
    wrap.appendChild(row);
  }
  wrap.scrollTop = wrap.scrollHeight;
}

function renderTyping() {
  const bar = el("typingBar");
  if (state.typingAgents.size === 0) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  const names = Array.from(state.typingAgents).map((id) => memberOf(id).display_name).join("、");
  bar.classList.remove("hidden");
  bar.innerHTML = `<span>${escapeHtml(names)} 正在输入</span><span class="dots-anim"></span>`;
}

function openMemberModal(memberId) {
  const m = memberOf(memberId);
  state.editingMemberId = memberId;
  state.tempAvatarUrl = m.avatar_url || "";
  el("memberModalTitle").textContent = `${m.display_name} · 个人资料与设置`;
  el("mDisplayName").value = m.display_name || "";
  el("mTitle").value = m.title || "";
  el("mTitleColor").value = m.title_color || "#4f8cff";
  el("mFrame").value = m.frame || "none";

  const refreshPreview = () => {
    const previewMem = Object.assign({}, m, {
      display_name: el("mDisplayName").value || m.display_name,
      frame: el("mFrame").value,
      avatar_url: state.tempAvatarUrl,
    });
    el("modalAvatarPreview").innerHTML = buildAvatarHtml(previewMem, 64);
  };
  refreshPreview();
  el("mFrame").onchange = refreshPreview;
  el("mDisplayName").oninput = refreshPreview;

  const apiSec = el("memberApiSection");
  if (memberId === "User") {
    apiSec.classList.add("hidden");
  } else {
    apiSec.classList.remove("hidden");
    const cfg = state.agentsConfig[memberId] || {};
    el("aExecMode").value = cfg.execution_mode || "desktop";
    el("aEnabled").checked = !!cfg.enabled;
    el("aAutoMention").checked = cfg.auto_reply_on_mention !== false;
    el("aBaseUrl").value = cfg.base_url || "";
    el("aModel").value = cfg.model || "";
    el("aApiKey").value = "";
    el("aApiKey").placeholder = cfg.has_key ? "已保存，留空不修改" : "输入接口密钥";
    el("removeKeyRow").hidden = !cfg.has_key;
    el("removeKey").checked = el("aApiKey").disabled = false;
    el("removeKey").onchange = () => {
      el("aApiKey").disabled = el("removeKey").checked;
      el("aApiKey").value = "";
    };
    el("aSystemPrompt").value = cfg.system_prompt || "";
    el("aTestResult").textContent = "";
    const dl = el("agentModelList");
    if (dl) {
      dl.innerHTML = (MODEL_PRESETS[memberId] || [])
        .map((p) => `<option value="${escapeHtml(p.value)}">${escapeHtml(p.label)}</option>`)
        .join("");
    }
  }
  el("memberModal").classList.remove("hidden");
}

async function loadAllMeta() {
  const [roomsRes, membersRes, agentsRes] = await Promise.all([
    api("/api/rooms"),
    api("/api/members"),
    api("/api/agents/config"),
  ]);
  state.rooms = roomsRes.rooms;
  state.members = {};
  for (const m of membersRes.members) state.members[m.id] = m;
  state.roomMembers = {};
  for (const r of state.rooms) state.roomMembers[r.id] = r.member_ids || [];
  state.agentsConfig = agentsRes.agents || {};
  renderRailMe();
  renderRooms();
  renderMembers();
}

const roomDrafts = new Map();
let messagesVersion = 0;
async function loadMessages(roomId) {
  const token = ++messagesVersion;
  const res = await api(`/api/rooms/${roomId}/messages?limit=100`);
  if (roomId !== state.currentRoomId || token !== messagesVersion) return;
  state.messages = res.messages;
  renderMessages();
}

async function selectRoom(roomId) {
  if (roomId !== state.currentRoomId) {
    roomDrafts.set(state.currentRoomId,{text:el("msgInput").value, files:state.pendingAttachments,
      quote:state.replyToMsg, preview:el("replyPreviewText").textContent});
    const draft=roomDrafts.get(roomId);
    el("msgInput").value=draft?.text||"";
    state.pendingAttachments=draft?.files||[];
    state.replyToMsg=draft?.quote||null;
    el("replyPreviewText").textContent=draft?.preview||"";
    el("replyPreview").classList.toggle("hidden", !state.replyToMsg);
    renderPendingAttachments();
    state.messages=[];
    el("messagesWrap").replaceChildren();
    el("senderSelect").value="User";
  }
  state.currentRoomId = roomId;
  window.WarRoomConnections?.refresh();
  state.agentState = {};
  state.typingAgents.clear();
  renderTyping();
  renderRooms();
  renderMembers();
  if (state.mode === "workbench") renderWorkbench();
  await loadMessages(roomId);
}

function connectSSE() {
  const dot = el("sseDot");
  const es = new EventSource("/api/events");
  let reconnect = false;
  es.addEventListener("connected", async () => {
    dot.className = "sse-dot online";
    window.WarRoomConnections?.online(true);
    if (!reconnect) return;
    reconnect = false;
    try {
      await loadAllMeta();
      await loadMessages(state.currentRoomId);
      if (state.mode === "workbench") await renderWorkbench();
    } catch { showToast("连接已恢复，请刷新群聊。"); }
  });
  es.onerror = () => {
    dot.className = "sse-dot offline";
    reconnect = true;
    state.agentState = {};
    state.typingAgents.clear();
    renderTyping();
    window.WarRoomConnections?.online(false);
  };
  es.addEventListener("connections_changed", () => window.WarRoomConnections?.refresh());
  for(const type of ["task_created","task_updated"]) {
    es.addEventListener(type, e => window.WarRoomOffice?.onEvent(JSON.parse(e.data).data));
  }

  es.addEventListener("message_created", async (e) => {
    const msg = JSON.parse(e.data).data;
    const roomsRes = await api("/api/rooms");
    state.rooms = roomsRes.rooms;
    renderRooms();
    if (!msg || Number(msg.room_id) === Number(state.currentRoomId)) {
      await loadMessages(state.currentRoomId);
    }
  });

  es.addEventListener("agent_typing", (e) => {
    const info = JSON.parse(e.data).data || {};
    if (Number(info.room_id) !== Number(state.currentRoomId)) return;
    state.agentState[info.agent] = { state: info.state, detail: info.detail || "", at: Date.now() };
    if (info.state === "thinking") state.typingAgents.add(info.agent);
    else state.typingAgents.delete(info.agent);
    renderTyping();
    renderMembers();
    if (state.mode === "workbench") renderWbParams();
  });

  es.addEventListener("members_updated", () => loadAllMeta().then(() => renderMessages()));
  es.addEventListener("room_members_updated", () => loadAllMeta());
  es.addEventListener("agents_updated", () => loadAllMeta());
  es.addEventListener("room_created", () => loadAllMeta());
  es.addEventListener("room_updated", () => loadAllMeta());
}

function renderPendingAttachments() {
  const bar = el("pendingAttachBar");
  const sendBtn = el("btnSend");
  if (sendBtn) {
    sendBtn.disabled = state.uploadingCount > 0;
    sendBtn.textContent = state.uploadingCount > 0 ? "上传中..." : "发送";
  }
  if (!state.pendingAttachments.length) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = state.pendingAttachments
    .map(
      (a, idx) => `
      <span class="pending-chip">
        <span>${fileIcon(a.name)}</span>
        <span class="pending-chip-name" title="${escapeHtml(a.name)}">${escapeHtml(a.name)}</span>
        <span class="pending-chip-size">${formatBytes(a.size)}</span>
        <button type="button" class="pending-chip-del" data-idx="${idx}" title="移除">✕</button>
      </span>
    `
    )
    .join("");
  bar.querySelectorAll(".pending-chip-del").forEach((b) => {
    b.onclick = () => {
      state.pendingAttachments.splice(Number(b.dataset.idx), 1);
      renderPendingAttachments();
    };
  });
}

async function uploadFiles(fileList) {
  const room = state.currentRoomId;
  const addedTo = state.pendingAttachments;
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const f of files) {
    if (f.size > MAX_UPLOAD_BYTES) {
      showToast(`「${f.name}」超过 15MB 上限，已跳过`);
      continue;
    }
    state.uploadingCount++;
    renderPendingAttachments();
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("读取本地文件失败"));
        reader.readAsDataURL(f);
      });
      const res = await api(`/api/rooms/${room}/upload`, {
        method: "POST",
        body: JSON.stringify({ name: f.name || "attachment.bin", data: dataUrl }),
      });
      if (res && res.attachment) {
        addedTo.push(res.attachment);
      }
    } catch (err) {
      showToast(`上传「${f.name}」失败: ${err.message}`);
    } finally {
      state.uploadingCount = Math.max(0, state.uploadingCount - 1);
      renderPendingAttachments();
    }
  }
}

async function sendCurrentMessage(chatOnly = false) {
  if (state.uploadingCount > 0 || state.sending) return;
  const inp = el("msgInput");
  const content = inp.value.trim();
  const atts = state.pendingAttachments.map((a) => ({ url: a.url, name: a.name }));
  if (!content && !atts.length) return;
  if (chatOnly !== true && el("senderSelect").value==="User" && !atts.length && !state.replyToMsg && window.WarRoomDispatch?.matches(content)) {
    return window.WarRoomDispatch.open(true);
  }
  state.sending = true;
  el("btnSend").disabled = true;
  const sendRoom = state.currentRoomId;
  const sendingFiles = new Set(state.pendingAttachments);
  const quote = state.replyToMsg;
  try {
    const result = await api(`/api/rooms/${state.currentRoomId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        sender: el("senderSelect").value,
        content,
        reply_to: state.replyToMsg ? state.replyToMsg.id : 0,
        attachments: atts,
      }),
    });
    const failed = (result.delivery || []).filter(r=>!r.started);
    if (failed.length) showToast(failed.map(r=>r.detail || r.agent+" 正忙").join(" · "));
    else if (result.delivery?.length) showToast("已请求 "+result.delivery.map(r=>memberOf(r.agent).display_name).join("、")+" 回复");
    if (sendRoom !== state.currentRoomId) {
      const draft=roomDrafts.get(sendRoom);
      if(draft){
        if(draft.text.trim()===content)draft.text="";
        if(draft.quote===quote)draft.quote=null;
        draft.files=draft.files.filter(f=>!sendingFiles.has(f));
      }
      return;
    }
    if (inp.value.trim() === content) inp.value = "";
    if (state.replyToMsg === quote) state.replyToMsg = null;
    state.pendingAttachments = state.pendingAttachments.filter(f=>!sendingFiles.has(f));
    renderPendingAttachments();
    el("replyPreview").classList.toggle("hidden",!state.replyToMsg);
    await Promise.all([loadMessages(state.currentRoomId), loadAllMeta()]);
  } catch (err) {
    showToast("发送失败: " + err.message);
  } finally { state.sending = false; el("btnSend").disabled = false; }
}

function bindEvents() {
  const savedTheme = localStorage.getItem("ga-warroom-color-v1") || "light";
  document.documentElement.setAttribute("data-theme", savedTheme);
  el("btnToggleTheme").textContent = savedTheme === "dark" ? "☀️" : "🌙";

  el("btnToggleTheme").onclick = () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("ga-warroom-color-v1", next);
    el("btnToggleTheme").textContent = next === "dark" ? "☀️" : "🌙";
  };

  el("btnToggleDrawer").onclick = () => document.querySelector(".wr-shell").classList.toggle("drawer-collapsed");
  el("roomSearch").oninput = renderRooms;
  el("btnMyProfile").onclick = () => openMemberModal("User");
  el("navAgents").onclick = () => { if (el("rightDrawer").offsetWidth === 0 || document.querySelector(".wr-shell").classList.contains("drawer-collapsed") || state.mode === "workbench") el("btnToggleDrawer").click(); };
  el("btnOpenConfig").onclick = () => window.WarRoomConnections.open();
  el("btnNewRoom").onclick = () => {
    renderMemberPicker("newRoomMembers", Object.keys(state.members));
    el("roomModal").classList.remove("hidden");
  };
  if (el("btnModeToggle")) el("btnModeToggle").onclick = () => {
    state.mode = state.mode === "workbench" ? "chat" : "workbench";
    applyMode();
  };
  if (el("btnCloseWorkbench")) el("btnCloseWorkbench").onclick = () => {
    state.mode = "chat";
    applyMode();
  };
  el("btnAddTask").onclick = () => window.WarRoomOffice.add();
  el("btnNewAgent").onclick = () => {
    el("newAgentModal").classList.remove("hidden");
  };
  el("btnLocalPreset").onclick = () => {
    el("nmId").value = "LocalLLM";
    el("nmName").value = "本地模型";
    el("nmBase").value = "http://127.0.0.1:11434/v1";
    el("nmModel").value = "qwen2.5:14b";
    el("nmMode").value = "api";
  };
  el("btnCreateMember").onclick = async () => {
    const id = el("nmId").value.trim();
    if (!id) {
      showToast("请填写成员 ID");
      return;
    }
    const body = {
      id,
      display_name: el("nmName").value.trim() || id,
      base_url: el("nmBase").value.trim(),
      model: el("nmModel").value.trim(),
      execution_mode: el("nmMode").value,
      enabled: true,
      room_ids: [state.currentRoomId],
    };
    const key = el("nmKey").value.trim();
    if (key) body.api_key = key;
    const prompt = el("nmPrompt").value.trim();
    if (prompt) body.system_prompt = prompt;
    try {
      const res = await api("/api/members", { method: "POST", body: JSON.stringify(body) });
      el("newAgentModal").classList.add("hidden");
      for (const f of ["nmId", "nmName", "nmBase", "nmModel", "nmKey", "nmPrompt"]) el(f).value = "";
      await loadAllMeta();
      renderMembers();
      showToast(`已创建 ${res.member ? res.member.id : id}`);
    } catch (err) {
      showToast("创建失败：" + err.message);
    }
  };
  el("btnManageMembers").onclick = () => {
    const ids = (state.roomMembers[state.currentRoomId] || []).slice();
    renderMemberPicker("roomMembersPicker", ids);
    el("roomMembersModal").classList.remove("hidden");
  };
  el("btnSaveRoomMembers").onclick = async () => {
    const ids = collectPicker("roomMembersPicker");
    const res = await api(`/api/rooms/${state.currentRoomId}/members`, {
      method: "PUT",
      body: JSON.stringify({ member_ids: ids }),
    });
    state.roomMembers[state.currentRoomId] = res.member_ids || ids;
    el("roomMembersModal").classList.add("hidden");
    renderMembers();
    showToast("群成员已更新");
  };
  el("btnCancelReply").onclick = () => {
    state.replyToMsg = null;
    el("replyPreview").classList.add("hidden");
  };

  document.querySelectorAll("[data-close]").forEach((b) => {
    b.onclick = () => {
      const modal=el(b.dataset.close);
      modal.querySelectorAll('input[type=password]').forEach(field=>{field.value=""});
      modal.classList.add("hidden");
    };
  });

  // 表情浮层
  const emojiPop = el("emojiPop");
  for (const em of EMOJIS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "emoji-btn";
    btn.textContent = em;
    btn.onclick = () => {
      el("msgInput").value += em;
      emojiPop.classList.add("hidden");
      el("msgInput").focus();
    };
    emojiPop.appendChild(btn);
  }
  el("btnEmoji").onclick = (e) => {
    e.stopPropagation();
    emojiPop.classList.toggle("hidden");
  };
  document.addEventListener("click", (e) => {
    if (!emojiPop.contains(e.target) && e.target !== el("btnEmoji")) {
      emojiPop.classList.add("hidden");
    }
  });

  const atPillsBox = el("atPills");
  if (atPillsBox) {
    atPillsBox.addEventListener("click", (e) => {
      const b = e.target.closest(".at-pill");
      if (!b) return;
      const inp = el("msgInput");
      inp.value = (inp.value ? inp.value + " " : "") + `@${b.dataset.mention} `;
      inp.focus();
    });
  }

  const speakPillsBox = el("speakPills");
  if (speakPillsBox) {
    speakPillsBox.addEventListener("click", async (e) => {
      const b = e.target.closest(".speak-pill");
      if (!b) return;
      const agent = b.dataset.speak;
      try {
        const res = await api(`/api/rooms/${state.currentRoomId}/agent-reply`, {
          method: "POST",
          body: JSON.stringify({ agent }),
        });
        if (!res.started) showToast("该成员正在处理上一条请求。");
        else if (res.mode === "mcp") showToast("接话请求已交给正在守候的客户端。");
        else if (res.mode === "desktop") showToast("正在调用本群已启用的客户端。");
      } catch (err) {
        showToast("触发失败: " + err.message);
      }
    });
  }

  el("btnSend").onclick = sendCurrentMessage;
  el("msgInput").addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendCurrentMessage();
    }
  });

  // 📎 选文件上传、拖拽上传、Ctrl+V 贴图上传、灯箱关闭
  el("btnAttach").onclick = () => el("fileAttachInput").click();
  el("fileAttachInput").onchange = () => {
    if (el("fileAttachInput").files && el("fileAttachInput").files.length) {
      uploadFiles(el("fileAttachInput").files);
      el("fileAttachInput").value = "";
    }
  };
  el("msgInput").addEventListener("paste", (e) => {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    const pastedFiles = [];
    for (const it of items) {
      if (it.kind === "file") {
        const f = it.getAsFile();
        if (f) {
          const ts = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
          const named = f.name ? f : new File([f], `paste-${ts}.png`, { type: f.type || "image/png" });
          pastedFiles.push(named);
        }
      }
    }
    if (pastedFiles.length) {
      e.preventDefault();
      uploadFiles(pastedFiles);
    }
  });
  const chatPane = document.querySelector(".wr-chat-pane");
  const dropOv = el("dropOverlay");
  let dragDepth = 0;
  // Outside the composer pane, a dropped file must not navigate the app window.
  function blockOutsideDrop(e) {
    if (chatPane.contains(e.target) || !e.dataTransfer) return;
    const types = Array.from(e.dataTransfer.types || []);
    const file = types.includes("Files") || e.dataTransfer.files?.length;
    const link = types.includes("text/uri-list") && !e.target.closest?.("input, textarea, [contenteditable=true]");
    if (!file && !link) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
    dragDepth = 0;
    dropOv.classList.add("hidden");
  }
  document.addEventListener("dragover", blockOutsideDrop);
  document.addEventListener("drop", blockOutsideDrop);
  chatPane.addEventListener("dragenter", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
      dragDepth++;
      dropOv.classList.remove("hidden");
    }
  });
  chatPane.addEventListener("dragover", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
      e.preventDefault();
    }
  });
  chatPane.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOv.classList.add("hidden");
  });
  chatPane.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOv.classList.add("hidden");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      uploadFiles(e.dataTransfer.files);
    }
  });
  el("imgLightbox").onclick = () => el("imgLightbox").classList.add("hidden");

  // 群公告编辑
  el("btnEditAnn").onclick = () => {
    const cur = state.rooms.find((r) => r.id === state.currentRoomId);
    el("annInput").value = (cur && cur.announcement) || "";
    el("annEditWrap").classList.remove("hidden");
  };
  el("btnCancelAnn").onclick = () => el("annEditWrap").classList.add("hidden");
  el("btnSaveAnn").onclick = async () => {
    await api(`/api/rooms/${state.currentRoomId}`, {
      method: "PATCH",
      body: JSON.stringify({ announcement: el("annInput").value }),
    });
    el("annEditWrap").classList.add("hidden");
    await loadAllMeta();
    showToast("群公告已更新");
  };

  // 上传本地头像
  el("btnUploadAvatar").onclick = () => el("avatarFileInput").click();
  el("avatarFileInput").onchange = () => {
    const f = el("avatarFileInput").files && el("avatarFileInput").files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) {
      el("avatarFileInput").value = "";
      showToast("请选择不超过 5MB 的头像图片");
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await api(`/api/members/${state.editingMemberId}/avatar`, {
          method: "POST",
          body: JSON.stringify({ data: reader.result }),
        });
        state.tempAvatarUrl = res.member.avatar_url;
        await loadAllMeta();
        renderMessages();
        el("modalAvatarPreview").innerHTML = buildAvatarHtml(res.member, 64);
        showToast("头像已更新");
      } catch (err) {
        showToast("上传失败: " + err.message);
      }
    };
    reader.readAsDataURL(f);
  };
  el("btnClearAvatar").onclick = () => {
    state.tempAvatarUrl = "";
    const m = Object.assign({}, memberOf(state.editingMemberId), { avatar_url: "", frame: el("mFrame").value });
    el("modalAvatarPreview").innerHTML = buildAvatarHtml(m, 64);
  };

  // 测试与保存成员设置
  el("btnTestAgent").onclick = async () => {
    const msgEl = el("aTestResult");
    msgEl.textContent = "测试中...";
    msgEl.style.color = "var(--primary)";
    try {
      const res = await api(`/api/agents/${state.editingMemberId}/test`, {
        method: "POST",
        body: JSON.stringify({
          base_url: el("aBaseUrl").value,
          model: el("aModel").value,
          api_key: el("aApiKey").value,
          clear_api_key: el("removeKey").checked,
        }),
      });
      msgEl.textContent = `连通成功 (${res.model}): ${res.reply}`;
      msgEl.style.color = "#22c55e";
    } catch (err) {
      msgEl.textContent = "失败: " + err.message;
      msgEl.style.color = "#ef4444";
    }
  };

  el("btnCopyHandoff").onclick = async () => {
    const member = state.editingMemberId;
    try {
      const res = await api(`/api/rooms/${state.currentRoomId}/handoff?agent=${encodeURIComponent(member)}&mode=mcp`);
      await copyText(res.prompt, `已复制 ${member} 的 MCP 接棒口令`);
    } catch {
      showToast("获取接棒口令失败，请检查本机连接后重试。");
    }
  };

  async function saveMember() {
    const id = state.editingMemberId;
    await api(`/api/members/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        display_name: el("mDisplayName").value,
        title: el("mTitle").value,
        title_color: el("mTitleColor").value,
        frame: el("mFrame").value,
        avatar_url: state.tempAvatarUrl,
      }),
    });
    if (id !== "User") {
      await api(`/api/agents/${id}/config`, {
        method: "POST",
        body: JSON.stringify({
          execution_mode: el("aExecMode").value,
          enabled: el("aEnabled").checked,
          auto_reply_on_mention: el("aAutoMention").checked,
          base_url: el("aBaseUrl").value,
          model: el("aModel").value,
          api_key: el("aApiKey").value,
          clear_api_key: el("removeKey").checked,
          system_prompt: el("aSystemPrompt").value,
        }),
      });
    }
    el("aApiKey").value = "";
    el("memberModal").classList.add("hidden");
    await loadAllMeta();
    renderMessages();
    showToast("设置已保存");
  }
  el("btnSaveMember").onclick = async () => {
    try { await saveMember(); }
    catch(err){ showToast(err.message||"保存失败，请检查配置。"); }
  };

  el("roomForm").onsubmit = async (e) => {
    e.preventDefault();
    const res = await api("/api/rooms", {
      method: "POST",
      body: JSON.stringify({
        name: el("newRoomName").value,
        announcement: el("newRoomAnn").value,
        workspace_path: el("newRoomWs").value,
        member_ids: collectPicker("newRoomMembers"),
      }),
    });
    el("roomForm").reset();
    el("roomModal").classList.add("hidden");
    await loadAllMeta();
    await selectRoom(res.room.id);
  };
}

async function init() {
  bindEvents();
  await loadAllMeta();
  if (state.rooms.length > 0) state.currentRoomId = state.rooms[0].id;
  renderRooms();
  renderMembers();
  await loadMessages(state.currentRoomId);
  applyMode();
  connectSSE();
  window.WarRoomConnections?.refresh();
}

init().catch((err) => showToast("初始化失败: " + err.message));

