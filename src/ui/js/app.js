/* Cal AI Harness — UI logic. Plain JS, no build step. */

const BRIDGE = window.pywebview && window.pywebview.api;

const $ = (id) => document.querySelector(id);
const $$ = (sel) => document.querySelectorAll(sel);

const htmlEl = document.documentElement;
const THEME_MAP = {
  System: null,
  Dark: "dark",
  Light: "light",
  Beige: "beige",
  "GitHub Dark": "github-dark",
};

let state = {
  needsKey: false,
  needsFolder: false,
  hasKey: false,
  base_url: "https://ai.callen.page/v1",
  theme: "system",
  mode: "Plan",
  model: "",
  project_folder: "",
  sessions: [],
  models: [],
  currentSession: null,
  keyringAvailable: null,
  keyringMessage: null,
};

let sessionMessages = [];
let isRunning = false;
let currentRunSession = null;
let commandProcess = null;

const elTranscript = $("#transcript");
const elAppName = null;
const elProjectPath = $("#projectPath");
const elSessionList = $("#sessionList");
const elMessages = $("#messages");
const elEmpty = $("#emptyState");
const elEmptyHint = $("#emptyHint");
const elEmptyActions = $("#emptyActions");
const elComposeInput = $("#composeInput");
const elModePill = $("#modePill");
const elModelSelect = $("#modelSelect");
const elBtnSend = $("#btnSend");
const elBtnStop = $("#btnStop");
const elStatusModel = $("#statusModel");
const elStatusMode = $("#statusMode");
const elStatusTokens = $("#statusTokens");
const elStatusConnection = $("#statusConnection");
const elPanel = $("#panel");
const elPanelTitle = $("#panelTitle");
const elPanelContent = $("#panelContent");
const elBtnClosePanel = $("#btnClosePanel");

function setRunning(running) {
  isRunning = running;
  elBtnSend.style.display = running ? "none" : "inline-flex";
  elBtnStop.style.display = running ? "inline-flex" : "none";
  elComposeInput.disabled = running;
  elBtnSend.disabled = running;
  elStatusConnection.textContent = running ? "streaming" : "idle";
}

async function loadState() {
  try {
    state = await BRIDGE.get_state();
  } catch (err) {
    showError("Cannot reach the app backend: " + err.message);
    return;
  }
  document.title = state.project_folder
    ? "Cal AI Harness — " + state.project_folder.split(/[\/\\]/).pop()
    : "Cal AI Harness";
  applyTheme(state.theme);
  state.totalTokens = "unknown";
  $("#modePill").textContent = state.mode;
  $("#modePill").className = "mode-pill" + (state.mode === "Act" ? " act" : "");
  $("#setBaseUrl").value = state.base_url || "";
  $("#setTheme").value = Object.keys(THEME_MAP).find((k) => THEME_MAP[k] === state.theme) || "System";
  $("#setMode").value = state.mode;
  elProjectPath.textContent = state.project_folder || "—";
  renderModelPicker(state.models, state.model);
  renderSessions(state.sessions, state.currentSession);
  updateStatus();
  if (state.needsKey) {
    showModal("modalKey");
    $("#keyBaseUrl").textContent = state.base_url;
    $("#keyInput").focus();
    const note = $("#keyringNote");
    note.textContent = state.keyringMessage
      ? state.keyringMessage
      : state.keyringAvailable === false
        ? "No OS keyring detected; key kept in memory only."
        : "";
  } else if (state.needsFolder) {
    showModal("modalFolder");
    $("#folderPathDisplay").textContent = state.project_folder || "—";
  } else if (state.sessions.length === 0 && !state.project_folder) {
    showEmpty();
  } else {
    if (state.currentSession) openSession(state.currentSession);
    else showEmpty();
  }
}

function applyTheme(theme) {
  const value = THEME_MAP[theme] || null;
  if (value) htmlEl.setAttribute("data-theme", value);
  else htmlEl.removeAttribute("data-theme");
}

function renderModelPicker(models, current) {
  const sel = elModelSelect;
  sel.innerHTML = "";
  for (const m of models) {
    const o = document.createElement("option");
    o.value = m;
    o.textContent = m;
    if (m === current) o.selected = true;
    sel.appendChild(o);
  }
  sel.disabled = models.length === 0;
}

function renderSessions(sessions, currentId) {
  elSessionList.innerHTML = "";
  const byDate = {};
  for (const s of sessions) {
    const d = new Date(s.updated_at * 1000).toDateString();
    (byDate[d] = byDate[d] || []).push(s);
  }
  for (const [d, items] of Object.entries(byDate)) {
    const group = document.createElement("div");
    group.className = "session-group";
    const title = document.createElement("div");
    title.className = "session-group-title";
    title.textContent = d === new Date().toDateString() ? "Today" : d;
    group.appendChild(title);
    const ul = document.createElement("ul");
    ul.className = "session-items";
    for (const s of items) {
      const li = document.createElement("li");
      li.className = `session-item${s.id === currentId ? " active" : ""}`;
      li.tabIndex = 0;
      const name = document.createElement("div");
      name.className = "session-name";
      name.textContent = s.name || "Session";
      const meta = document.createElement("div");
      meta.className = "session-meta";
      meta.textContent = (s.mode || "Plan") + " · " + (s.model || "—");
      li.appendChild(name);
      li.appendChild(meta);
      li.addEventListener("click", () => openSession(s.id));
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") openSession(s.id);
      });
      ul.appendChild(li);
    }
    group.appendChild(ul);
    elSessionList.appendChild(group);
  }
}

async function openSession(sid) {
  state.currentSession = sid;
  try {
    const data = await BRIDGE.open_session(sid);
    if (data.session) {
      state.mode = data.session.mode || state.mode;
      state.model = data.session.model || state.model;
      $("#modePill").textContent = state.mode;
      $("#modePill").className = "mode-pill" + (state.mode === "Act" ? " act" : "");
      renderModelPicker(state.models, state.model);
      updateStatus();
    }
    sessionMessages = data.messages || [];
    renderMessages(sessionMessages);
    elEmpty.style.display = "none";
    elMessages.style.display = "flex";
    renderSessions(state.sessions, sid);
  } catch (err) {
    showError("Failed to open session: " + err.message);
  }
}

function showEmpty() {
  elEmpty.style.display = "flex";
  elMessages.style.display = "none";
  elEmptyHint.textContent =
    "Project folder: " + (state.project_folder || "not set") + ".";
  elEmptyActions.innerHTML = "";
  const examples = [
    "List the project structure",
    "Search the project for TODO comments",
    "Read the README file",
  ];
  for (const text of examples) {
    const btn = document.createElement("button");
    btn.className = "btn btn-text";
    btn.textContent = text;
    btn.addEventListener("click", () => sendText(text));
    elEmptyActions.appendChild(btn);
  }
}

// ---------- rendering ----------

function escapeHtml(text) {
  const d = document.createElement("div");
  d.textContent = text;
  return d.innerHTML;
}

function renderMarkdown(text) {
  if (!text) return "";
  let html = marked.parse(text, { gfm: true, breaks: true });
  html = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  return wrapCodeBlocks(html);
}

function wrapCodeBlocks(html) {
  return html.replace(/<pre><code class="language-([^"]*)"([^>]*)>([\s\S]*?)<\/code><\/pre>/g, (m, lang, attrs, code) => {
    const text = decodeHTMLEntities(code);
    return (
      '<div class="code-wrap">' +
      '<button class="btn btn-copy copy-btn">Copy</button>' +
      '<span class="code-label">' + escapeHtml(lang || "text") + "</span>" +
      '<pre><code>' + escapeHtml(text) + "</code></pre>" +
      "</div>"
    );
  });
}

function decodeHTMLEntities(text) {
  const d = document.createElement("textarea");
  d.innerHTML = text;
  return d.value;
}

function wireCopyButtons(root) {
  root.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pre = btn.closest(".code-wrap").querySelector("pre code");
      navigator.clipboard.writeText(pre.textContent);
      const old = btn.textContent;
      btn.textContent = "Copied";
      setTimeout(() => (btn.textContent = old), 1200);
    });
  });
}

function renderMessages(messages) {
  elMessages.innerHTML = "";
  let lastRole = null;
  for (const m of messages) {
    if (m.role === "system") {
      if (m.content.startsWith("[system]")) {
        elMessages.appendChild(renderContextNotice(m.content));
      }
      continue;
    }
    if (m.role === "user") {
      lastRole = "user";
      elMessages.appendChild(renderUserMessage(m.content));
    } else if (m.role === "assistant") {
      lastRole = "assistant";
      if (m.content) elMessages.appendChild(renderAgentMarkdown(m.content));
      if (m.tool_calls) {
        for (const tc of m.tool_calls) {
          elMessages.appendChild(
            renderToolLine(tc.id, tc.name, tc.arguments, "wait")
          );
        }
      }
    } else if (m.role === "tool") {
      lastRole = "tool";
      elMessages.appendChild(
        renderToolResult(m.tool_call_id, m.content)
      );
    }
  }
  scrollToBottom();
}

function renderContextNotice(text) {
  const div = document.createElement("div");
  div.className = "context-notice";
  div.textContent = text;
  return div;
}

function renderUserMessage(text) {
  const div = document.createElement("div");
  div.className = "msg msg-user";
  div.textContent = text;
  return div;
}

function renderAgentMarkdown(text) {
  const div = document.createElement("div");
  div.className = "msg msg-agent";
  div.innerHTML = renderMarkdown(text);
  wireCopyButtons(div);
  return div;
}

function renderToolLine(callId, name, args, state) {
  const div = document.createElement("div");
  div.className = "tool-line";
  div.dataset.callId = callId;
  const glyph = document.createElement("span");
  glyph.className = "tool-glyph " + state;
  glyph.textContent = state === "run" ? "●" : state === "done" ? "✓" : state === "fail" ? "✕" : "?";
  const title = document.createElement("span");
  title.textContent = name + "  ";
  const target = document.createElement("span");
  target.className = "tool-target";
  target.textContent = toolTarget(name, args);
  div.appendChild(glyph);
  div.appendChild(title);
  div.appendChild(target);
  div.addEventListener("click", () => toggleToolOutput(callId));
  return div;
}

function toolTarget(name, args) {
  try {
    args = typeof args === "string" ? JSON.parse(args || "{}") : args || {};
  } catch (e) {
    return "";
  }
  if (name === "run_command") return "$ " + (args.command || "");
  if (name === "read_file" || name === "edit_file" || name === "write_file")
    return args.path || "";
  return "";
}

function renderToolResult(callId, content) {
  const line = elMessages.querySelector('.tool-line[data-call-id="' + callId + '"]');
  if (line) {
    const glyph = line.querySelector(".tool-glyph");
    glyph.textContent = "✓";
    glyph.className = "tool-glyph done";
  }
  const output = document.createElement("div");
  output.className = "tool-output collapsed";
  output.textContent = content;
  const wrapper = document.createElement("div");
  wrapper.className = "tool-block";
  wrapper.dataset.callId = callId;
  wrapper.appendChild(output);
  const show = document.createElement("button");
  show.className = "btn btn-text";
  show.textContent = "Show output";
  show.addEventListener("click", () => {
    output.classList.toggle("collapsed");
    show.textContent = output.classList.contains("collapsed") ? "Show output" : "Hide output";
    scrollToBottom();
  });
  wrapper.appendChild(show);
  elMessages.appendChild(wrapper);
  return wrapper;
}

function toggleToolOutput(callId) {
  const wrapper = elMessages.querySelector('.tool-block[data-call-id="' + callId + '"]');
  if (!wrapper) return;
  const output = wrapper.querySelector(".tool-output");
  const btn = wrapper.querySelector('button');
  output.classList.toggle("collapsed");
  if (btn) btn.textContent = output.classList.contains("collapsed") ? "Show output" : "Hide output";
  scrollToBottom();
}

function renderDiffBlock(diffText) {
  if (!diffText) return '<div class="diff"><table><tbody><tr><td>(no changes)</td></tr></tbody></table></div>';
  const lines = diffText.split("\n");
  let rows = '<table><tbody>';
  let oldLn = 0, newLn = 0;
  const head = lines.shift();
  for (const line of lines) {
    if (line.startsWith("---") || line.startsWith("+++")) continue;
    const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)?/);
    if (m) {
      oldLn = parseInt(m[1], 10) - 1;
      newLn = parseInt(m[2], 10) - 1;
      continue;
    }
    if (line.startsWith("+")) {
      newLn++;
      rows += `<tr><td class="ln"></td><td class="ln">${newLn}</td><td class="plus"><span class="marker"></span>${escapeHtml(line.slice(1))}</td></tr>`;
    } else if (line.startsWith("-")) {
      oldLn++;
      rows += `<tr><td class="ln">${oldLn}</td><td class="ln"></td><td class="minus"><span class="marker"></span>${escapeHtml(line.slice(1))}</td></tr>`;
    } else if (line.startsWith("\\")) {
      continue;
    } else {
      oldLn++; newLn++;
      rows += `<tr><td class="ln">${oldLn}</td><td class="ln">${newLn}</td><td>${escapeHtml(line)}</td></tr>`;
    }
  }
  rows += "</tbody></table>";
  return '<div class="diff">' + rows + "</div>";
}

function showPanel(title, htmlContent) {
  elPanel.hidden = false;
  elPanel.classList.add("open");
  elPanelTitle.textContent = title;
  elPanelContent.innerHTML = htmlContent;
}

function hidePanel() {
  elPanel.hidden = true;
  elPanel.classList.remove("open");
  elPanelContent.innerHTML = "";
}

function updateStatus() {
  elStatusModel.textContent = "model: " + (state.model || "—");
  elStatusMode.textContent = "mode: " + (state.mode || "—");
  elStatusTokens.textContent = "tokens: " + (state.totalTokens || "—");
}

// ---------- events from backend ----------

window.__calOnEvent = async function (event) {
  const t = event && event.type;
  if (!t) return;

  if (t === "user_message") {
    elMessages.appendChild(renderUserMessage(event.text));
    elEmpty.style.display = "none";
    elMessages.style.display = "flex";
    scrollToBottom();
    setRunning(true);
    return;
  }
  if (t === "content") {
    // streamed content is appended to the latest assistant block
    ensureAssistantBlock().appendChild(document.createTextNode(event.delta));
    scrollToBottom();
    return;
  }
  if (t === "tool_call_line") {
    const call = event.call;
    const line = renderToolLine(call.id, call.name, call.arguments, "wait");
    elMessages.appendChild(line);
    elMessages.appendChild(document.createTextNode("\n"));
    scrollToBottom();
    return;
  }
  if (t === "approval_required") {
    setRunning(true);
    showApproval(event.call);
    return;
  }
  if (t === "tool_result") {
    appendToolResult(event.call_id, event.name, event.result);
    return;
  }
  if (t === "assistant_message") {
    // finalized assistant block
    finalizeAssistantBlock(event.content);
    if (event.tool_calls && event.tool_calls.length) {
      for (const tc of event.tool_calls) {
        const existing = elMessages.querySelector('.tool-line[data-call-id="' + tc.id + '"]');
        if (!existing) {
          elMessages.appendChild(renderToolLine(tc.id, tc.name, tc.arguments, "wait"));
        }
      }
    }
    scrollToBottom();
    return;
  }
  if (t === "context_dropped") {
    elMessages.appendChild(renderContextNotice(event.message));
    scrollToBottom();
    return;
  }
  if (t === "usage") {
    state.totalTokens = (event.usage && (event.usage.total_tokens || event.usage.total)) || state.totalTokens;
    updateStatus();
    return;
  }
  if (t === "rate_limited") {
    showToast("Rate limited by the API, retrying in " + (event.retry_after || 1) + "s…");
    return;
  }
  if (t === "max_steps") {
    setRunning(false);
    const ok = confirm(
      "Stopped after 25 steps. Continue the conversation?"
    );
    if (ok) {
      continueRun();
    } else {
      showToast("Paused. Send a message to resume.");
    }
    return;
  }
  if (t === "error") {
    setRunning(false);
    showError(event.message);
    return;
  }
  if (t === "done") {
    setRunning(false);
    return;
  }
};

let currentAssistantBlock = null;
function ensureAssistantBlock() {
  if (!currentAssistantBlock || currentAssistantBlock.dataset.finalized) {
    currentAssistantBlock = document.createElement("div");
    currentAssistantBlock.className = "msg msg-agent";
    elMessages.appendChild(currentAssistantBlock);
    currentAssistantBlock.dataset.finalized = "0";
  }
  return currentAssistantBlock;
}
function finalizeAssistantBlock(content) {
  if (!currentAssistantBlock) return;
  const html = renderMarkdown(content || "");
  if (html) currentAssistantBlock.innerHTML = html;
  wireCopyButtons(currentAssistantBlock);
  if (!html && !currentAssistantBlock.innerHTML.trim()) currentAssistantBlock.textContent = "";
  currentAssistantBlock.dataset.finalized = "1";
  currentAssistantBlock = null;
}

function appendToolResult(callId, name, result) {
  const line = elMessages.querySelector('.tool-line[data-call-id="' + callId + '"]');
  let stateClass = "done";
  let text = result;
  if (result.startsWith("Error:")) stateClass = "fail";
  if (result.startsWith("Denied:")) stateClass = "fail";
  if (line) {
    const glyph = line.querySelector(".tool-glyph");
    glyph.textContent = stateClass === "done" ? "✓" : "✕";
    glyph.className = "tool-glyph " + stateClass;
  }
  const output = document.createElement("div");
  output.className = "tool-output collapsed";
  output.textContent = text;
  const wrapper = document.createElement("div");
  wrapper.className = "tool-block";
  wrapper.dataset.callId = callId;
  wrapper.appendChild(output);
  const show = document.createElement("button");
  show.className = "btn btn-text";
  show.textContent = "Show output";
  show.addEventListener("click", () => {
    output.classList.toggle("collapsed");
    show.textContent = output.classList.contains("collapsed") ? "Show output" : "Hide output";
    // if diff, show in panel
    if (name === "write_file" || name === "edit_file") {
      showPanel(name + " — diff", renderDiffBlock(text));
    }
    scrollToBottom();
  });
  wrapper.appendChild(show);
  elMessages.appendChild(wrapper);
  scrollToBottom();
}

// ---------- actions ----------

async function sendText(text) {
  if (!text.trim()) return;
  if (!state.api_key || !state.project_folder) return;
  try {
    const res = await BRIDGE.send_message(text);
    if (!res.ok) {
      showError(res.error || "Failed to send message");
      return;
    }
    currentRunSession = res.session;
    elComposeInput.value = "";
    elComposeInput.style.height = "auto";
    setRunning(true);
  } catch (err) {
    showError("Failed to send message: " + err.message);
  }
}

function continueRun() {
  // ask agent loop to keep going: send an empty continuation
  BRIDGE.send_message("").then((res) => {
    if (!res.ok) showError(res.error || "Cannot continue");
  });
}

async function handleApproval(allowed) {
  hideModal("modalApproval");
  if (BRIDGE) BRIDGE.approve(currentApprovalCallId, allowed);
  currentApprovalCallId = null;
}

let currentApprovalCallId = null;

function showApproval(call) {
  currentApprovalCallId = call.id;
  const args = typeof call.arguments === "string" ? JSON.parse(call.arguments || "{}") : (call.arguments || {});
  $("#approvalTitle").textContent = call.name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  let kind = "", target = "", diffHtml = "";
  const warn = $("#approvalWarning");
  if (call.name === "run_command") {
    kind = "Shell command";
    target = "$ " + (args.command || "");
    warn.classList.remove("hidden");
  } else if (call.name === "write_file") {
    kind = "Write file";
    target = args.path || "";
    warn.classList.add("hidden");
    diffHtml = "<h4 style='margin:0 0 6px 0; font-size:12px'>New file: " + escapeHtml(args.path || "") + "</h4>";
  } else if (call.name === "edit_file") {
    kind = "Edit file";
    target = args.path || "";
    warn.classList.add("hidden");
  } else if (call.name === "read_file" && call.credential_path) {
    kind = "Read credential file";
    target = call.credential_path;
    warn.classList.add("hidden");
  } else {
    kind = call.name;
    target = args.path || args.command || "";
    warn.classList.add("hidden");
  }
  $("#approvalKind").textContent = kind;
  $("#approvalTarget").textContent = target;
  $("#approvalDiff").innerHTML = diffHtml + (call.diff ? renderDiffBlock(call.diff) : "");
  showModal("modalApproval");
}

// ---------- modals ----------

function showModal(id) {
  $$(".modal").forEach((m) => m.classList.remove("open"));
  document.getElementById(id).classList.add("open");
}
function hideModal(id) {
  document.getElementById(id).classList.remove("open");
}

function setErrorVisible(id, show) {
  document.getElementById(id).classList.toggle("hidden", !show);
}

function setupModals() {
  // key modal
  $("#btnKeySave").addEventListener("click", async () => {
    const key = $("#keyInput").value.trim();
    if (!key) return;
    try {
      const res = await BRIDGE.set_api_key(key);
      if (res.ok) {
        state.models = res.models || [];
        state.keyringAvailable = res.keyring_available;
        state.keyringMessage = res.keyring_message;
        hideModal("modalKey");
        await loadStateAfterKey();
      } else {
        setErrorVisible("keyError", true);
        $("#keyError").textContent = res.error || "Invalid key";
      }
    } catch (err) {
      showError("Key check failed: " + err.message);
    }
  });
  $("#btnKeyCancel").addEventListener("click", () => hideModal("modalKey"));
  $("#keyInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#btnKeySave").click();
  });

  // folder modal
  $("#btnFolderBrowse").addEventListener("click", async () => {
    try {
      const path = await BRIDGE.select_folder();
      if (path) {
        state.project_folder = path;
        $("#folderPathDisplay").textContent = path;
      }
    } catch (err) {
      showError("Folder picker failed: " + err.message);
    }
  });
  $("#btnFolderSave").addEventListener("click", async () => {
    if (!state.project_folder) {
      setErrorVisible("folderError", true);
      $("#folderError").textContent = "Choose a folder";
      return;
    }
    try {
      await BRIDGE.set_project_folder(state.project_folder);
      hideModal("modalFolder");
      await loadStateAfterKey();
    } catch (err) {
      showError(err.message);
    }
  });
  $("#btnFolderCancel").addEventListener("click", () => hideModal("modalFolder"));

  $("#btnApprovalAllow").addEventListener("click", () => handleApproval(true));
  $("#btnApprovalDeny").addEventListener("click", () => handleApproval(false));

  // settings modal
  $("#btnSettings").addEventListener("click", async () => {
    try {
      const res = await BRIDGE.fetch_models();
      if (res.ok) {
        state.models = res.models;
        renderModelPicker(state.models, state.model);
        $("#setModel").innerHTML = "";
        for (const m of state.models) {
          const o = document.createElement("option");
          o.value = m; o.textContent = m;
          if (m === state.model) o.selected = true;
          $("#setModel").appendChild(o);
        }
      }
    } catch (e) {
      /* settings can still open without models */
    }
    $("#setBaseUrl").value = state.base_url;
    $("#setTheme").value = Object.keys(THEME_MAP).find((k) => THEME_MAP[k] === state.theme) || "System";
    $("#setMode").value = state.mode;
    showModal("modalSettings");
  });
  $("#btnSettingsSave").addEventListener("click", async () => {
    const settings = {
      base_url: $("#setBaseUrl").value.trim(),
      theme: THEME_MAP[$("#setTheme").value] || "system",
      mode: $("#setMode").value,
      model: $("#setModel").value,
    };
    try {
      const res = await BRIDGE.save_settings(settings);
      if (!res.ok) {
        setErrorVisible("settingsError", true);
        $("#settingsError").textContent = res.error || "Save failed";
        return;
      }
      state.base_url = settings.base_url;
      state.theme = settings.theme;
      state.mode = settings.mode;
      state.model = settings.model;
      applyTheme(state.theme);
      $("#modePill").textContent = state.mode;
      $("#modePill").className = "mode-pill" + (state.mode === "Act" ? " act" : "");
      renderModelPicker(state.models, state.model);
      updateStatus();
      hideModal("modalSettings");
      if (state.currentSession) openSession(state.currentSession);
    } catch (err) {
      showError("Save failed: " + err.message);
    }
  });
  $("#btnSettingsCancel").addEventListener("click", () => hideModal("modalSettings"));

  $("#btnErrorOk").addEventListener("click", () => hideModal("modalError"));
  $("#btnClosePanel").addEventListener("click", hidePanel);
  $("#btnNewSession").addEventListener("click", newSession);
  $("#btnProject").addEventListener("click", () => {
    showModal("modalFolder");
    $("#folderPathDisplay").textContent = state.project_folder || "—";
  });
}

async function loadStateAfterKey() {
  await loadState();
}

function newSession() {
  const name = prompt("Session name");
  if (!name) return;
  BRIDGE.new_session(name).then((sid) => {
    state.currentSession = sid;
    return BRIDGE.open_session(sid);
  }).then((data) => {
    sessionMessages = data.messages || [];
    renderMessages(sessionMessages);
    elEmpty.style.display = "none";
    elMessages.style.display = "flex";
    renderSessions(state.sessions, sid);
    updateStatus();
  }).catch((err) => showError("New session failed: " + err.message));
}

async function renameSession(sid) {
  const name = prompt("Rename session to");
  if (!name) return;
  await BRIDGE.rename_session(sid, name);
  await loadState();
  if (state.currentSession === sid) openSession(sid);
}

async function deleteSession(sid) {
  if (!confirm("Delete this session?")) return;
  await BRIDGE.delete_session(sid);
  await loadState();
  if (state.currentSession === sid) {
    state.currentSession = null;
    showEmpty();
  }
}

// ---------- composer ----------

function setupComposer() {
  elComposeInput.addEventListener("input", () => {
    elComposeInput.style.height = "auto";
    elComposeInput.style.height = Math.min(elComposeInput.scrollHeight, 176) + "px";
  });
  elComposeInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendText(elComposeInput.value);
    }
    if (e.key === "Escape") {
      BRIDGE.stop();
    }
  });
  elBtnSend.addEventListener("click", () => sendText(elComposeInput.value));
  elBtnStop.addEventListener("click", () => {
    BRIDGE.stop();
    setRunning(false);
  });
  elModePill.addEventListener("click", () => {
    state.mode = state.mode === "Plan" ? "Act" : "Plan";
    $("#modePill").className = "mode-pill" + (state.mode === "Act" ? " act" : "");
    BRIDGE.save_settings({ mode: state.mode }).catch(() => {});
  });
  elModelSelect.addEventListener("change", () => {
    state.model = elModelSelect.value;
    BRIDGE.save_settings({ model: state.model }).catch(() => {});
  });
}

// ---------- shortcuts ----------

document.addEventListener("keydown", (e) => {
  if (e.target && e.target.tagName === "TEXTAREA" && e.target !== elComposeInput) return;
  const isMac = /Mac/.test(navigator.platform);
  const meta = isMac ? e.metaKey : e.ctrlKey;
  if (meta && e.key === "n") { e.preventDefault(); newSession(); }
  if (meta && e.key === ",") { e.preventDefault(); $("#btnSettings").click(); }
  if (meta && e.key === "b") { e.preventDefault(); /* sidebar toggle */ }
  if (e.key === "Escape" && isRunning) { BRIDGE.stop(); setRunning(false); }
});

function showError(msg) {
  $("#errorMessage").textContent = msg;
  showModal("modalError");
}

function showToast(msg) {
  // transient toast using the error line area minimally
  const old = elStatusConnection.textContent;
  elStatusConnection.textContent = msg;
  setTimeout(() => { elStatusConnection.textContent = old; }, 3000);
}

function scrollToBottom() {
  setTimeout(() => { elTranscript.scrollTop = elTranscript.scrollHeight; }, 20);
}

// ---------- boot ----------

function boot() {
  try {
    setupModals();
  } catch (err) {
    console.error("setupModals failed:", err);
  }
  try {
    setupComposer();
  } catch (err) {
    console.error("setupComposer failed:", err);
  }
  loadState();
}

window.__calReady = boot;

if (document.readyState === "loading") {
  window.addEventListener("load", boot, { once: true });
} else {
  boot();
}
