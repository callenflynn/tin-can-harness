/* Cal AI — desktop UI logic. All data comes from the Python backend through pywebview. */
'use strict';

let BRIDGE = null;

const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const appEl = $('app');
const sessionListEl = $('sessionList');
const emptyStateEl = $('emptyState');
const messagesEl = $('messages');
const starterChipsEl = $('starterChips');
const promptInput = $('promptInput');
const workspaceEl = $('workspace');
const slashMenu = $('slashMenu');
const attachmentsRow = $('attachmentsRow');
const inspectorBody = $('inspectorBody');
const toastEl = $('toast');
const approvalMenu = $('approvalMenu');
const sendBtn = $('sendBtn');
const sendBtnDefaultHTML = sendBtn.innerHTML;
const modelPicker = $('modelPicker');
const modelPickerBtn = $('modelPickerBtn');
const modelPickerLabel = $('modelPickerLabel');
const modelMenu = $('modelMenu');
const providerModal = $('providerModal');
const providerModalTitle = $('providerModalTitle');
const providerBackBtn = $('providerBackBtn');
const providerMainView = $('providerMainView');
const providerOtherView = $('providerOtherView');
const providerConfigForm = $('providerConfigForm');
const providerModelField = $('providerModelField');
const providerKeyLabel = $('providerKeyLabel');
const providerApiKey = $('providerApiKey');
const providerNote = $('providerNote');
const providerError = $('providerError');
const providerSaveBtn = $('providerSaveBtn');
const customBaseUrl = $('customBaseUrl');
const customModelName = $('customModelName');

const state = {
  proMode: false,
  drawerOpen: false,
  inspectorTab: 'files',
  mode: 'Plan', // Plan | Build (backend uses Plan | Act)
  perms: 'Smart', // Manual | Smart | Auto
  persistent: false,
  onboardingDone: false,
  model: '',
  models: [],
  baseUrl: '',
  provider: '',
  connected: false,
  keyringAvailable: null,
  keyringMessage: null,
  theme: 'ember',
  projectPath: '',
  gitBranch: '',
  attachments: [],
  sessions: [],
  activeSessionId: null,
  messages: [],
  files: [],
  diff: null,
  isGenerating: false,
  pendingApproval: false,
  streamingMsg: null,
  openTools: new Set(),
  sessionTokens: 0,
  cost: 0,
  slashIndex: 0,
  toastTimer: null,
};

const PROVIDER_META = {
  'cal-ai': {
    title: 'CAL AI',
    base: 'https://ai.callen.page/v1',
    needsKey: true,
    label: 'CAL AI API key',
    placeholder: 'Enter your CAL AI API key',
    note: 'The key is verified with GET /models and stored in your OS keyring.',
  },
  'local/ollama': {
    title: 'Local (Ollama)',
    base: 'http://localhost:11434/v1',
    needsKey: false,
    label: 'API key (not needed for Ollama)',
    placeholder: 'Leave empty',
    note: 'Checks GET /models on your local Ollama server. No key is needed.',
  },
  openai: {
    title: 'OpenAI',
    base: 'https://api.openai.com/v1',
    needsKey: true,
    label: 'OpenAI API key',
    placeholder: 'sk-...',
    note: 'The key is verified with GET /models and stored in your OS keyring.',
  },
  anthropic: {
    title: 'Anthropic',
    base: 'https://api.anthropic.com/v1',
    needsKey: true,
    label: 'Anthropic API key',
    placeholder: 'sk-ant-...',
    note: 'Uses the OpenAI-compatible endpoint. Verified with GET /models and stored in your keyring.',
  },
  zai: {
    title: 'z.ai',
    base: 'https://api.z.ai/api/paas/v4',
    needsKey: true,
    label: 'z.ai API key',
    placeholder: 'Enter z.ai API key',
    note: 'The key is verified with GET /models and stored in your OS keyring.',
  },
  kimi: {
    title: 'Kimi / Moonshot',
    base: 'https://api.moonshot.ai/v1',
    needsKey: true,
    label: 'Kimi / Moonshot API key',
    placeholder: 'sk-...',
    note: 'The key is verified with GET /models and stored in your OS keyring.',
  },
  openrouter: {
    title: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    needsKey: true,
    label: 'OpenRouter API key',
    placeholder: 'sk-or-...',
    note: 'The key is verified with GET /models and stored in your OS keyring.',
  },
  custom: {
    title: 'Custom provider',
    base: '',
    needsKey: false,
    label: 'API key (optional)',
    placeholder: 'Optional API key',
    note: 'Any OpenAI-compatible server. Checks GET /models on the base URL.',
  },
};

const BUILTIN_TOOLS = [
  { name: 'list_dir', desc: 'List folders and files inside the project', write: false },
  { name: 'read_file', desc: 'Read a file (credentials ask approval)', write: false },
  { name: 'search', desc: 'Search file contents with a regex', write: false },
  { name: 'write_file', desc: 'Create or overwrite a file', write: true },
  { name: 'edit_file', desc: 'Replace one exact string in a file', write: true },
  { name: 'run_command', desc: 'Run a shell command (not sandboxed)', write: true },
];

// ---------- small helpers ----------

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

function escapeHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseArgs(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch (err) {
    return {};
  }
}

function basename(path) {
  if (!path) return '';
  const parts = String(path).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function relativeTime(seconds) {
  const value = Number(seconds);
  if (!value) return '';
  const diff = Math.max(0, Date.now() / 1000 - value);
  if (diff < 60) return 'now';
  if (diff < 3600) return Math.floor(diff / 60) + 'm';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h';
  if (diff < 86400 * 30) return Math.floor(diff / 86400) + 'd';
  return new Date(value * 1000).toLocaleDateString();
}

function renderMarkdown(text) {
  if (!text) return '';
  try {
    let html = marked.parse(text, { gfm: true, breaks: true });
    html = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
    return html;
  } catch (err) {
    return escapeHtml(text);
  }
}

// ---------- tools ----------

let toolSeq = 0;
function newToolId() {
  toolSeq += 1;
  return 'local-' + Date.now() + '-' + toolSeq;
}

function toolInfo(tool) {
  const args = tool.args || {};
  let verb = tool.name || 'Tool';
  let target = '';
  if (tool.name === 'run_command') { verb = 'Run'; target = args.command || ''; }
  else if (tool.name === 'read_file') { verb = 'Read'; target = args.path || ''; }
  else if (tool.name === 'edit_file') { verb = 'Edit'; target = args.path || ''; }
  else if (tool.name === 'write_file') { verb = 'Write'; target = args.path || ''; }
  else if (tool.name === 'list_dir') { verb = 'List'; target = args.path || '.'; }
  else if (tool.name === 'search') { verb = 'Search'; target = args.pattern || ''; }
  return (verb + ' ' + target).trim();
}

function toolFailed(tool) {
  return tool.result != null && /^(Error:|Denied:|Stopped by user)/.test(String(tool.result));
}

function toolMeta(tool) {
  if (tool.result == null) return 'running…';
  const result = String(tool.result || '');
  if (result.startsWith('Denied')) return 'denied';
  if (result.startsWith('Error:')) return 'failed';
  if (result.startsWith('Stopped by user')) return 'stopped';
  if (tool.name === 'write_file' || tool.name === 'edit_file') {
    const lines = result.split('\n');
    const isNew = /^new file:/.test(lines[0] || '');
    let add = 0;
    let del = 0;
    for (const line of lines.slice(1)) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) add++;
      else if (line.startsWith('-')) del++;
    }
    return isNew ? '+' + add : '+' + add + ' -' + del;
  }
  if (tool.name === 'run_command') {
    const match = result.match(/^exit (\d+)/m);
    return match ? 'exit ' + match[1] : 'done';
  }
  return 'done';
}

function toolDetail(tool) {
  if (tool.result != null) return String(tool.result);
  if (tool.approval && tool.approval.diff) return String(tool.approval.diff);
  return JSON.stringify(tool.args || {}, null, 2);
}

function approvalTitle(call) {
  switch (call.name) {
    case 'run_command': return 'Run shell command';
    case 'write_file': return 'Write file';
    case 'edit_file': return 'Edit file';
    case 'read_file': return 'Read credential file';
    default: return call.name || 'Tool call';
  }
}

function approvalCommand(tool) {
  const args = tool.args || {};
  if (tool.name === 'run_command') return '$ ' + (args.command || '');
  if (tool.name === 'write_file' || tool.name === 'edit_file' || tool.name === 'read_file') return args.path || '';
  return toolInfo(tool);
}

// ---------- sessions / transcript ----------

function findTool(callId) {
  if (!callId) return null;
  for (const msg of state.messages) {
    if (!msg.tools) continue;
    for (const tool of msg.tools) if (tool.id === callId) return tool;
  }
  return null;
}

function pushMessage(msg) {
  state.messages.push(msg);
  return msg;
}

function ensureStreaming() {
  if (!state.streamingMsg || !state.streamingMsg.streaming) {
    state.streamingMsg = pushMessage({ role: 'assistant', text: '', tools: [], streaming: true });
  }
  return state.streamingMsg;
}

function ensureTool(call, msg) {
  const callId = call && call.id;
  if (callId) {
    const found = findTool(callId);
    if (found) {
      if (!found.args || !Object.keys(found.args).length) {
        found.args = call.arguments !== undefined ? parseArgs(call.arguments) : found.args;
      }
      if ((!found.name || found.name === 'tool') && call.name) found.name = call.name;
      return found;
    }
  }
  let target = msg || state.streamingMsg;
  if (!target) {
    for (let i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i].role === 'assistant') { target = state.messages[i]; break; }
    }
  }
  if (!target) target = pushMessage({ role: 'assistant', text: '', tools: [], streaming: false });
  if (!target.tools) target.tools = [];
  const tool = {
    id: callId || newToolId(),
    name: (call && call.name) || 'tool',
    args: call && call.arguments !== undefined ? parseArgs(call.arguments) : {},
    arguments: call && call.arguments !== undefined ? call.arguments : '',
    result: null,
    approval: null,
  };
  target.tools.push(tool);
  return tool;
}

function finalizeStreaming() {
  if (state.streamingMsg && state.streamingMsg.streaming) state.streamingMsg.streaming = false;
  state.streamingMsg = null;
}

function reconstructMessages(rows) {
  const out = [];
  const byId = {};
  let tokens = 0;
  for (const row of rows || []) {
    if (row.usage && typeof row.usage.total_tokens === 'number') {
      tokens = Math.max(tokens, row.usage.total_tokens);
    }
    if (row.role === 'system') {
      if (row.content && String(row.content).startsWith('[system]')) out.push({ role: 'notice', text: row.content });
      continue;
    }
    if (row.role === 'user') {
      out.push({ role: 'user', text: row.content || '' });
      continue;
    }
    if (row.role === 'assistant') {
      const msg = { role: 'assistant', text: row.content || '', tools: [], streaming: false };
      for (const call of row.tool_calls || []) {
        const tool = {
          id: call.id || newToolId(),
          name: call.name || 'tool',
          args: parseArgs(call.arguments),
          arguments: call.arguments || '',
          result: null,
          approval: null,
        };
        msg.tools.push(tool);
        byId[tool.id] = tool;
      }
      out.push(msg);
      continue;
    }
    if (row.role === 'tool') {
      const callId = row.tool_call_id || '';
      let tool = byId[callId];
      if (!tool) {
        let last = out.length ? out[out.length - 1] : null;
        if (!last || last.role !== 'assistant') {
          last = { role: 'assistant', text: '', tools: [], streaming: false };
          out.push(last);
        }
        tool = { id: callId || newToolId(), name: 'tool', args: {}, arguments: '', result: null, approval: null };
        last.tools.push(tool);
        byId[tool.id] = tool;
      }
      tool.result = row.content || '';
    }
  }
  return { messages: out, tokens };
}

const TRASH_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>';

function renderSessions() {
  sessionListEl.innerHTML = '';
  for (const session of state.sessions) {
    const name = session.name || 'Session';
    const row = document.createElement('div');
    row.className = 'session-row' + (session.id === state.activeSessionId ? ' active' : '');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'session-item' + (session.id === state.activeSessionId ? ' active' : '');
    btn.title = name;
    const title = document.createElement('span');
    title.className = 'session-title';
    title.textContent = name;
    const time = document.createElement('span');
    time.className = 'session-time';
    time.textContent = relativeTime(session.updated_at);
    btn.appendChild(title);
    btn.appendChild(time);
    btn.addEventListener('click', () => {
      closeMobileSidebar();
      openSession(session.id);
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'session-delete';
    del.title = 'Delete session';
    del.setAttribute('aria-label', 'Delete session: ' + name);
    del.innerHTML = TRASH_ICON;
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMobileSidebar();
      openDeleteSessionModal(session);
    });
    row.appendChild(btn);
    row.appendChild(del);
    sessionListEl.appendChild(row);
  }
}

let pendingDeleteSessionId = null;

function openDeleteSessionModal(session) {
  pendingDeleteSessionId = session.id;
  const name = session.name || 'Session';
  $('deleteSessionText').textContent = 'Delete "' + name + '" and its messages? This cannot be undone.';
  $('deleteSessionModal').classList.add('open');
  $('deleteSessionCancel').focus();
}

function closeDeleteSessionModal() {
  pendingDeleteSessionId = null;
  $('deleteSessionModal').classList.remove('open');
}

async function confirmDeleteSession() {
  if (!$('deleteSessionModal').classList.contains('open')) return;
  const sid = pendingDeleteSessionId;
  closeDeleteSessionModal();
  if (!sid || !BRIDGE) return;
  let res;
  try {
    res = await BRIDGE.delete_session(sid);
  } catch (err) {
    showToast('Could not delete session: ' + err.message);
    refreshSessions();
    return;
  }
  if (res && res.ok === false) {
    showToast(res.error || 'Could not delete session');
    refreshSessions();
    return;
  }
  state.sessions = res && Array.isArray(res.sessions)
    ? res.sessions
    : state.sessions.filter((s) => s.id !== sid);
  if (state.activeSessionId === sid) {
    if (state.isGenerating) {
      finalizeStreaming();
      setGenerating(false);
    }
    state.activeSessionId = null;
    state.messages = [];
    state.streamingMsg = null;
    state.openTools = new Set();
    state.sessionTokens = 0;
    state.cost = 0;
    state.pendingApproval = false;
    renderWorkspace();
    renderStatus();
  }
  renderSessions();
  showToast('Session deleted');
}

function renderOnboarding() {
  const folderDone = !!state.projectPath;
  const modelDone = !!state.model && !!state.connected;

  $('stepFolder').classList.toggle('done', folderDone);
  $('stepFolderNum').textContent = folderDone ? '✓' : '1';
  $('stepFolderDesc').textContent = folderDone
    ? 'Mounted ' + state.projectPath
    : 'So Cal AI can read and edit your files safely.';
  $('stepFolderAct').textContent = folderDone ? 'Mounted' : 'Choose';

  $('stepModel').classList.toggle('done', modelDone);
  $('stepModelNum').textContent = modelDone ? '✓' : '2';
  $('stepModelDesc').textContent = modelDone
    ? 'Using ' + state.model
    : 'CAL AI, Local, or Other (OpenAI, Anthropic, z.ai, Kimi / Moonshot, OpenRouter, Custom).';
  $('stepModelAct').textContent = modelDone ? 'Ready' : 'Pick AI';
}

function buildToolCard(msgIndex, toolIndex) {
  const tool = state.messages[msgIndex].tools[toolIndex];
  const card = document.createElement('div');
  card.className = 'tool-card';
  const head = document.createElement('div');
  head.className = 'tool-card-head';
  const badge = document.createElement('span');
  badge.className = 'tool-badge';
  const glyph = document.createElement('span');
  glyph.className = toolFailed(tool) ? 'tool-fail' : 'tool-ok';
  glyph.textContent = tool.result == null ? '◌' : (toolFailed(tool) ? '✕' : '●');
  badge.appendChild(glyph);
  badge.appendChild(document.createTextNode(' ' + toolInfo(tool)));
  const meta = document.createElement('span');
  meta.textContent = toolMeta(tool);
  head.appendChild(badge);
  head.appendChild(meta);

  const detail = document.createElement('div');
  detail.className = 'tool-card-body';
  const key = msgIndex + ':' + toolIndex;
  detail.style.display = state.openTools.has(key) ? 'block' : 'none';
  const raw = toolDetail(tool);
  detail.innerHTML = raw.split('\n').map((line) => {
    const esc = escapeHtml(line);
    if (line.startsWith('+') && !line.startsWith('+++')) return '<span class="diff-add">' + esc + '</span>';
    if (line.startsWith('-') && !line.startsWith('---')) return '<span class="diff-del">' + esc + '</span>';
    return esc;
  }).join('\n');
  head.addEventListener('click', () => {
    if (state.openTools.has(key)) state.openTools.delete(key);
    else state.openTools.add(key);
    detail.style.display = state.openTools.has(key) ? 'block' : 'none';
  });
  card.appendChild(head);
  card.appendChild(detail);
  return card;
}

function buildApprovalCard(tool) {
  const ap = tool.approval;
  if (!ap) return null;
  const card = document.createElement('div');
  card.className = 'approval-card';
  const head = document.createElement('div');
  head.className = 'approval-card-head';
  const title = document.createElement('span');
  title.textContent = ap.title || 'Approval required';
  const badge = document.createElement('span');
  const risk = String(ap.risk || 'LOW').toUpperCase();
  badge.className = 'risk-badge ' + (risk === 'HIGH' ? 'risk-high' : risk === 'MED' ? 'risk-med' : 'risk-low');
  badge.textContent = risk + ' RISK';
  head.appendChild(title);
  head.appendChild(badge);
  card.appendChild(head);

  if (ap.command) {
    const cmd = document.createElement('div');
    cmd.className = 'approval-cmd';
    cmd.textContent = ap.command;
    card.appendChild(cmd);
  }
  if (ap.reason) {
    const reason = document.createElement('div');
    reason.className = 'approval-reason';
    reason.textContent = ap.reason;
    card.appendChild(reason);
  }
  if (ap.decision === 'pending') {
    const actions = document.createElement('div');
    actions.className = 'approval-actions';
    const approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'btn-approve';
    approveBtn.textContent = ap.busy ? 'Sending…' : 'Approve';
    approveBtn.disabled = !!ap.busy;
    approveBtn.addEventListener('click', () => decideApproval(tool.id, true));
    const denyBtn = document.createElement('button');
    denyBtn.type = 'button';
    denyBtn.className = 'btn-deny';
    denyBtn.textContent = 'Deny';
    denyBtn.disabled = !!ap.busy;
    denyBtn.addEventListener('click', () => decideApproval(tool.id, false));
    actions.appendChild(approveBtn);
    actions.appendChild(denyBtn);
    card.appendChild(actions);
  } else {
    const note = document.createElement('div');
    note.className = 'approval-status-note';
    if (ap.decision === 'approved') {
      note.textContent = ap.auto ? '✓ Auto-approved (' + ap.policy + ')' : '✓ Approved — executed';
      note.style.color = 'var(--success-text)';
    } else if (ap.decision === 'denied') {
      note.textContent = '✕ Denied — skipped';
      note.style.color = 'var(--danger-text)';
    } else {
      note.textContent = '✕ Approval request ended';
      note.style.color = 'var(--danger-text)';
    }
    card.appendChild(note);
  }
  return card;
}

async function decideApproval(callId, allowed) {
  const tool = findTool(callId);
  if (!tool || !tool.approval || tool.approval.decision !== 'pending' || tool.approval.busy) return;
  tool.approval.busy = true;
  renderWorkspace();
  let res = null;
  try {
    res = await BRIDGE.approve(callId, allowed);
  } catch (err) {
    res = { ok: false, error: err.message };
  }
  tool.approval.busy = false;
  if (!res || !res.ok) {
    tool.approval.decision = 'expired';
    state.pendingApproval = false;
    renderWorkspace();
    renderInspector();
    showToast((res && res.error) || 'This approval request is no longer active');
    return;
  }
  tool.approval.decision = allowed ? 'approved' : 'denied';
  state.pendingApproval = false;
  renderWorkspace();
  renderInspector();
  showToast(allowed ? 'Approved' : 'Denied');
}

function isNearBottom() {
  return workspaceEl.scrollHeight - workspaceEl.scrollTop - workspaceEl.clientHeight < 96;
}

function scrollToBottom() {
  workspaceEl.scrollTop = workspaceEl.scrollHeight;
}

function expirePendingApprovals() {
  for (const msg of state.messages) {
    for (const tool of msg.tools || []) {
      if (tool.approval && tool.approval.decision === 'pending' && !tool.approval.busy) {
        tool.approval.decision = 'expired';
      }
    }
  }
}

function renderWorkspace(forceBottom) {
  const hasActive = !!state.activeSessionId || state.messages.length > 0;
  if (!hasActive) {
    emptyStateEl.style.display = state.onboardingDone ? 'none' : 'flex';
    messagesEl.classList.remove('visible');
    messagesEl.innerHTML = '';
    starterChipsEl.style.display = 'flex';
    if (!state.onboardingDone) renderOnboarding();
    updateStatusNumbers();
    return;
  }

  const stick = !!forceBottom || isNearBottom();
  emptyStateEl.style.display = 'none';
  starterChipsEl.style.display = 'none';
  messagesEl.classList.add('visible');
  messagesEl.innerHTML = '';

  state.messages.forEach((msg, msgIndex) => {
    const wrap = document.createElement('div');
    if (msg.role === 'user') {
      wrap.className = 'msg user';
      const role = document.createElement('div');
      role.className = 'msg-role';
      role.textContent = 'You';
      const body = document.createElement('div');
      body.className = 'msg-body';
      body.textContent = msg.text || '';
      wrap.appendChild(role);
      wrap.appendChild(body);
    } else if (msg.role === 'assistant') {
      wrap.className = 'msg assistant';
      const role = document.createElement('div');
      role.className = 'msg-role';
      role.textContent = 'Cal AI';
      wrap.appendChild(role);
      if (msg.text || msg.streaming || !(msg.tools && msg.tools.length)) {
        const body = document.createElement('div');
        body.className = 'msg-body' + (msg.streaming ? ' streaming' : '');
        const html = renderMarkdown(msg.text || '');
        body.innerHTML = html;
        if (msg.streaming) {
          body.dataset.streaming = '1';
          body.__streamedHtml = html;
        }
        wrap.appendChild(body);
      }
      for (let toolIndex = 0; toolIndex < (msg.tools || []).length; toolIndex++) {
        wrap.appendChild(buildToolCard(msgIndex, toolIndex));
        const approvalCard = buildApprovalCard(msg.tools[toolIndex]);
        if (approvalCard) wrap.appendChild(approvalCard);
      }
    } else if (msg.role === 'notice') {
      wrap.className = 'context-notice';
      wrap.textContent = msg.text || '';
    } else if (msg.role === 'error') {
      wrap.className = 'msg assistant';
      const role = document.createElement('div');
      role.className = 'msg-role';
      role.style.color = 'var(--danger-text)';
      role.textContent = 'Error';
      const body = document.createElement('div');
      body.className = 'msg-body';
      body.style.color = 'var(--error-text)';
      body.textContent = msg.text || '';
      wrap.appendChild(role);
      wrap.appendChild(body);
    } else {
      return;
    }
    messagesEl.appendChild(wrap);
  });

  updateStatusNumbers();
  if (stick) scrollToBottom();
}

let streamFrame = 0;

// Keeps the live streaming bubble in place and fades in only the newly added text.
const streamReducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

function isStreamFadeNode(node) {
  return !!node && node.nodeType === 1 && node.hasAttribute('data-stream-fade');
}

function makeStreamFadeSpan(text) {
  if (streamReducedMotion) return document.createTextNode(text);
  const span = document.createElement('span');
  span.className = 'stream-fade';
  span.setAttribute('data-stream-fade', '1');
  span.textContent = text;
  return span;
}

// Once a fade ends, put plain text back so the bubble stays clean and fast.
function mergeTextNeighbors(node) {
  const parent = node.parentNode;
  if (!parent) return;
  const prev = node.previousSibling;
  if (prev && prev.nodeType === 3) {
    prev.appendData(node.data);
    parent.removeChild(node);
    node = prev;
  }
  const next = node.nextSibling;
  if (next && next.nodeType === 3) {
    node.appendData(next.data);
    parent.removeChild(next);
  }
}

messagesEl.addEventListener('animationend', (event) => {
  const target = event.target;
  if (!isStreamFadeNode(target)) return;
  if (event.animationName && event.animationName !== 'cal-stream-fade') return;
  const parent = target.parentNode;
  if (!parent) return;
  const text = document.createTextNode(target.textContent || '');
  parent.replaceChild(text, target);
  mergeTextNeighbors(text);
});

function trimStreamText(group, keep, parent) {
  let remaining = keep;
  let last = null;
  for (const node of group) {
    const len = node.textContent.length;
    if (remaining <= 0) {
      if (node.parentNode === parent) parent.removeChild(node);
      continue;
    }
    if (len > remaining) {
      node.textContent = node.textContent.slice(0, remaining);
      remaining = 0;
      last = node;
      continue;
    }
    remaining -= len;
    last = node;
  }
  return last;
}

function syncStreamingText(parent, group, newText, beforeNode) {
  const last = group.length ? group[group.length - 1] : null;
  const combined = group.map((n) => n.textContent).join('');
  if (combined === newText) return last;
  if (newText.startsWith(combined)) {
    const suffix = newText.slice(combined.length);
    if (!suffix) return last;
    const span = makeStreamFadeSpan(suffix);
    if (last) parent.insertBefore(span, last.nextSibling);
    else parent.insertBefore(span, beforeNode);
    return span;
  }
  // The text changed before its old end (formatting closed or a correction).
  // Keep the already visible prefix untouched so its fade keeps running.
  let common = 0;
  const max = Math.min(combined.length, newText.length);
  while (common < max && combined.charCodeAt(common) === newText.charCodeAt(common)) common += 1;
  const kept = trimStreamText(group, common, parent);
  const remainder = newText.slice(common);
  if (!remainder) return kept;
  const span = makeStreamFadeSpan(remainder);
  if (kept && kept.parentNode === parent) parent.insertBefore(span, kept.nextSibling);
  else parent.insertBefore(span, beforeNode);
  return span;
}

function syncStreamingAttributes(live, next) {
  for (const attr of Array.from(next.attributes)) {
    if (live.getAttribute(attr.name) !== attr.value) live.setAttribute(attr.name, attr.value);
  }
  for (const attr of Array.from(live.attributes)) {
    if (!next.hasAttribute(attr.name)) live.removeAttribute(attr.name);
  }
}

// Wraps only the text past the already visible prefix in fade spans, so a formatting
// change (for example ** turning bold) never makes old words fade a second time.
function wrapNewElementText(root, visibleText) {
  if (streamReducedMotion) return;
  const text = root.textContent || '';
  let skip = 0;
  const max = Math.min(visibleText.length, text.length);
  while (skip < max && visibleText.charCodeAt(skip) === text.charCodeAt(skip)) skip += 1;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  for (const textNode of textNodes) {
    const value = textNode.data;
    if (!value) continue;
    if (skip >= value.length) {
      skip -= value.length;
      continue;
    }
    const parent = textNode.parentNode;
    if (!parent) continue;
    const cut = skip;
    skip = 0;
    const span = document.createElement('span');
    span.className = 'stream-fade';
    span.setAttribute('data-stream-fade', '1');
    if (cut > 0) {
      parent.insertBefore(document.createTextNode(value.slice(0, cut)), textNode);
      span.textContent = value.slice(cut);
    } else {
      span.textContent = value;
    }
    parent.replaceChild(span, textNode);
  }
}

function prepareStreamElement(nextNode, visibleText) {
  const clone = nextNode.cloneNode(true);
  wrapNewElementText(clone, visibleText || '');
  return clone;
}

function syncStreamingChildren(liveParent, nextParent) {
  const liveNodes = Array.from(liveParent.childNodes);
  const nextNodes = Array.from(nextParent.childNodes);
  let cursor = 0;
  let anchor = null;
  let displaced = '';

  const place = (node) => {
    if (cursor < liveNodes.length && liveNodes[cursor].parentNode === liveParent) {
      liveParent.insertBefore(node, liveNodes[cursor]);
    } else if (anchor && anchor.parentNode === liveParent) {
      liveParent.insertBefore(node, anchor.nextSibling);
    } else {
      liveParent.appendChild(node);
    }
    anchor = node;
  };

  for (const nextNode of nextNodes) {
    if (nextNode.nodeType === 3) {
      const group = [];
      while (cursor < liveNodes.length && (liveNodes[cursor].nodeType === 3 || isStreamFadeNode(liveNodes[cursor]))) {
        group.push(liveNodes[cursor]);
        cursor += 1;
      }
      const beforeNode = cursor < liveNodes.length ? liveNodes[cursor] : null;
      const last = syncStreamingText(liveParent, group, nextNode.data, beforeNode);
      anchor = last;
      displaced = '';
      continue;
    }
    if (nextNode.nodeType !== 1) continue;

    // Text that sat where an element now belongs (for example ** turning bold).
    while (cursor < liveNodes.length && (liveNodes[cursor].nodeType === 3 || isStreamFadeNode(liveNodes[cursor]))) {
      displaced += liveNodes[cursor].textContent || '';
      liveParent.removeChild(liveNodes[cursor]);
      cursor += 1;
    }
    const currentNode = cursor < liveNodes.length ? liveNodes[cursor] : null;
    if (currentNode && currentNode.nodeType === 1 && currentNode.tagName === nextNode.tagName) {
      syncStreamingAttributes(currentNode, nextNode);
      syncStreamingChildren(currentNode, nextNode);
      anchor = currentNode;
      cursor += 1;
    } else if (currentNode && currentNode.nodeType === 1) {
      displaced = currentNode.textContent || '';
      liveParent.removeChild(currentNode);
      cursor += 1;
      place(prepareStreamElement(nextNode, displaced));
    } else {
      place(prepareStreamElement(nextNode, displaced));
    }
    displaced = '';
  }
  while (cursor < liveNodes.length) {
    const node = liveNodes[cursor];
    if (node.parentNode === liveParent) liveParent.removeChild(node);
    cursor += 1;
  }
}

function syncStreamingHtml(node, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  syncStreamingChildren(node, template.content);
}

function updateStreamingNode() {
  if (streamFrame) return;
  streamFrame = requestAnimationFrame(() => {
    streamFrame = 0;
    const current = state.streamingMsg;
    if (!current) return;
    const nodes = messagesEl.querySelectorAll('.msg.assistant .msg-body[data-streaming="1"]');
    const node = nodes.length ? nodes[nodes.length - 1] : null;
    if (!node) {
      renderWorkspace();
      return;
    }
    const stick = isNearBottom();
    const html = renderMarkdown(current.text || '');
    if (node.__streamedHtml !== html) {
      syncStreamingHtml(node, html);
      node.__streamedHtml = html;
    }
    if (stick) scrollToBottom();
  });
}

// ---------- status bar ----------

function updateStatusNumbers() {
  const tokens = state.sessionTokens || 0;
  $('statusTokens').textContent = tokens ? tokens.toLocaleString() : 'unknown';
  const pct = Math.min(100, Math.round((tokens / 20000) * 100));
  $('statusCtx').textContent = pct + '%';
  $('ctxFill').style.width = pct + '%';
  $('statusCost').textContent = '$' + (state.cost || 0).toFixed(2);
  $('statusLoopWrap').style.display = state.persistent ? 'inline-flex' : 'none';
}

function renderStatus() {
  $('modeLabel').textContent = state.mode;
  $('statusMode').textContent = state.mode;
  $('modeToggleBtn').classList.toggle('build', state.mode === 'Build');
  $('permLabel').textContent = state.perms;
  $('statusApproval').textContent = state.perms;
  $('permDot').style.background = state.perms === 'Auto' ? 'var(--danger-text)' : state.perms === 'Manual' ? 'var(--warn-text)' : 'var(--success-text)';
  $('persistBtn').classList.toggle('active', state.persistent);
  $('settingsPersistSwitch').classList.toggle('on', state.persistent);
  $('settingsProSwitch').classList.toggle('on', state.proMode);
  $$('[data-settings-approval]').forEach((btn) => btn.classList.toggle('active', btn.dataset.settingsApproval === state.perms));
  $$('.approval-opt').forEach((opt) => opt.classList.toggle('active', opt.dataset.approval === state.perms));
  $('statusModel').textContent = state.model || '—';
  $('statusConn').textContent = state.connected ? 'online' : 'offline';
  $('statusDot').classList.toggle('online', state.connected);
  $('toggleConnBtn').textContent = state.connected ? 'Change provider' : 'Connect…';
  $('settingsEndpoint').textContent = state.baseUrl || '—';
  updateStatusNumbers();
}

function closeModelMenu() {
  modelMenu.classList.remove('open');
  modelPickerBtn.setAttribute('aria-expanded', 'false');
}

function openModelMenu() {
  approvalMenu.classList.remove('open');
  slashMenu.classList.remove('open');
  renderModelSelect();
  modelMenu.classList.add('open');
  modelPickerBtn.setAttribute('aria-expanded', 'true');
  const active = modelMenu.querySelector('.model-option.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

async function selectModel(value) {
  if (!value || value === state.model) { renderModelSelect(); return; }
  const previous = state.model;
  state.model = value;
  renderStatus();
  renderModelSelect();
  renderInspector();
  try {
    const res = await BRIDGE.save_settings({ model: value });
    if (res && res.ok === false) throw new Error(res.error || 'save failed');
    showToast('Model: ' + value);
  } catch (err) {
    state.model = previous;
    renderStatus();
    renderModelSelect();
    renderInspector();
    showToast('Could not save model');
  }
}

function renderModelSelect() {
  const current = state.model || '';
  const list = state.models.slice();
  if (current && !list.includes(current)) list.unshift(current);
  modelPickerLabel.textContent = current || (list.length ? 'Select model' : 'Select AI provider');
  modelPickerBtn.title = current ? 'Model: ' + current : 'Select a model';
  modelMenu.innerHTML = '';
  if (!list.length) {
    const note = document.createElement('div');
    note.className = 'model-menu-note';
    note.textContent = state.connected ? 'No models found' : 'Connect a provider to pick a model';
    modelMenu.appendChild(note);
  }
  list.forEach((name) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'model-option' + (name === current ? ' active' : '');
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', name === current ? 'true' : 'false');
    btn.title = name;
    const label = document.createElement('span');
    label.className = 'model-option-name';
    label.textContent = name;
    btn.appendChild(label);
    if (name === current) {
      const check = document.createElement('span');
      check.className = 'model-option-check';
      check.textContent = '✓';
      btn.appendChild(check);
    }
    btn.addEventListener('click', () => {
      closeModelMenu();
      selectModel(name);
    });
    modelMenu.appendChild(btn);
  });
  const sep = document.createElement('div');
  sep.className = 'model-menu-sep';
  modelMenu.appendChild(sep);
  const other = document.createElement('button');
  other.type = 'button';
  other.className = 'model-option model-option-other';
  other.textContent = 'Change provider…';
  other.addEventListener('click', () => {
    closeModelMenu();
    providerBackTarget = 'main';
    showProviderView('main');
    providerModal.classList.add('open');
  });
  modelMenu.appendChild(other);
}

function updateProjectUI() {
  const label = $('projectLabel');
  const button = $('chooseFolderBtn');
  const pill = $('gitBranchPill');
  label.textContent = state.projectPath ? basename(state.projectPath) : 'Choose folder';
  button.classList.toggle('mounted', !!state.projectPath);
  button.title = state.projectPath || 'Choose project folder';
  pill.textContent = state.gitBranch || 'git';
  pill.style.display = state.projectPath && state.gitBranch ? 'inline-block' : 'none';
}

// ---------- inspector ----------

function renderInspector() {
  inspectorBody.innerHTML = '';
  const note = (text) => {
    const el = document.createElement('div');
    el.className = 'inspector-note';
    el.textContent = text;
    inspectorBody.appendChild(el);
    return el;
  };

  if (state.inspectorTab === 'files') {
    if (!state.projectPath) { note('Choose a project folder to list files.'); return; }
    if (!state.files.length) { note('No files found in ' + state.projectPath + '.'); return; }
    note('Click any file to attach @context to your message.');
    state.files.forEach((file) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'file-row';
      row.title = file.name;
      const name = document.createElement('span');
      name.textContent = file.name;
      name.style.flex = '1';
      name.style.minWidth = '0';
      name.style.overflow = 'hidden';
      name.style.textOverflow = 'ellipsis';
      name.style.whiteSpace = 'nowrap';
      const flag = document.createElement('span');
      flag.className = 'file-flag ' + (file.flag || '');
      flag.textContent = file.flag === 'mod' ? 'M' : file.flag === 'add' ? 'A' : '';
      row.appendChild(name);
      row.appendChild(flag);
      row.addEventListener('click', () => attachFile(file.name));
      inspectorBody.appendChild(row);
    });
  } else if (state.inspectorTab === 'diff') {
    if (!state.projectPath) { note('Choose a project folder to see git changes.'); return; }
    if (!state.diff) { note('Loading diff…'); return; }
    if (!state.diff.ok) { note(state.diff.error || 'No diff available.'); return; }
    const files = state.diff.files || 0;
    note(files
      ? files + ' uncommitted file' + (files === 1 ? '' : 's') + (state.diff.diff ? '' : ' (untracked files are not shown in git diff)')
      : 'Working tree is clean.');
    if (state.diff.diff) {
      const box = document.createElement('div');
      box.className = 'diff-box';
      box.innerHTML = String(state.diff.diff).split('\n').map((line) => {
        const esc = escapeHtml(line);
        if (line.startsWith('+') && !line.startsWith('+++')) return '<span class="diff-add">' + esc + '</span>';
        if (line.startsWith('-') && !line.startsWith('---')) return '<span class="diff-del">' + esc + '</span>';
        if (line.startsWith('diff --git') || line.startsWith('@@')) return '<span style="color:var(--text-muted)">' + esc + '</span>';
        return esc;
      }).join('\n');
      inspectorBody.appendChild(box);
    }
  } else if (state.inspectorTab === 'mcp') {
    note('Built-in tools. Write tools are only available in Build mode.');
    BUILTIN_TOOLS.forEach((item) => {
      const on = !item.write || state.mode === 'Build';
      const row = document.createElement('div');
      row.className = 'mcp-row';
      const info = document.createElement('div');
      const nm = document.createElement('div');
      nm.style.cssText = 'color:var(--text-primary);font-family:var(--mono);font-size:12px;';
      nm.textContent = item.name;
      const ds = document.createElement('div');
      ds.style.cssText = 'font-size:11px;color:var(--text-muted);';
      ds.textContent = item.desc;
      info.appendChild(nm);
      info.appendChild(ds);
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'toggle-switch' + (on ? ' on' : '');
      sw.setAttribute('aria-label', 'Toggle ' + item.name);
      sw.addEventListener('click', () => {
        if (item.write && state.mode !== 'Build') showToast(item.name + ' needs Build mode');
        else showToast(item.name + ' is a built-in tool and stays on');
      });
      row.appendChild(info);
      row.appendChild(sw);
      inspectorBody.appendChild(row);
    });
  } else {
    note('One agent loop runs the tools for this session.');
    const activeSession = state.sessions.find((s) => s.id === state.activeSessionId);
    const rows = [
      {
        name: state.model || 'No model',
        status: state.isGenerating ? (state.pendingApproval ? 'awaiting approval' : 'working') : 'idle',
        note: state.connected ? 'Connected via ' + (state.provider || 'provider') : 'No provider connected',
      },
      {
        name: 'Approval',
        status: state.perms,
        note: state.perms === 'Manual'
          ? 'Asks before every write and command.'
          : state.perms === 'Smart'
            ? 'Pauses only on risky commands and credential reads.'
            : 'Runs all tools without asking.',
      },
      {
        name: 'Session',
        status: activeSession ? (activeSession.name || 'Session') : 'none',
        note: state.projectPath || 'No project folder',
      },
    ];
    rows.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'agent-row';
      const left = document.createElement('div');
      left.style.minWidth = '0';
      const nm = document.createElement('div');
      nm.style.cssText = 'color:var(--text-primary);font-weight:500;';
      nm.textContent = item.name;
      const ds = document.createElement('div');
      ds.style.cssText = 'font-size:11px;color:var(--text-muted);';
      ds.textContent = item.note;
      left.appendChild(nm);
      left.appendChild(ds);
      const st = document.createElement('span');
      st.style.cssText = 'font-family:var(--mono);font-size:10.5px;color:var(--text-muted);text-align:right;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-shrink:0;';
      st.textContent = item.status;
      row.appendChild(left);
      row.appendChild(st);
      inspectorBody.appendChild(row);
    });
  }
}

function renderAll() {
  renderSessions();
  renderWorkspace();
  renderStatus();
  renderModelSelect();
  renderInspector();
}

// ---------- attachments ----------

function attachFile(name) {
  if (!state.attachments.includes(name)) {
    state.attachments.push(name);
    renderAttachments();
    showToast('Attached @' + name);
  }
}

function renderAttachments() {
  attachmentsRow.innerHTML = '';
  attachmentsRow.classList.toggle('has-items', state.attachments.length > 0);
  state.attachments.forEach((name) => {
    const chip = document.createElement('span');
    chip.className = 'attach-chip';
    chip.appendChild(document.createTextNode('@' + name + ' '));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Remove ' + name);
    remove.addEventListener('click', () => {
      state.attachments = state.attachments.filter((f) => f !== name);
      renderAttachments();
    });
    chip.appendChild(remove);
    attachmentsRow.appendChild(chip);
  });
  updateSendButton();
}

// ---------- composer ----------

function autoResize() {
  promptInput.style.height = '46px';
  const next = Math.min(promptInput.scrollHeight, 160);
  promptInput.style.height = Math.max(46, next) + 'px';
  promptInput.style.overflowY = promptInput.scrollHeight > 160 ? 'auto' : 'hidden';
}

function updateSendButton() {
  if (state.isGenerating) {
    sendBtn.disabled = false;
    sendBtn.classList.add('stop-mode');
    sendBtn.textContent = 'Stop';
  } else {
    sendBtn.classList.remove('stop-mode');
    sendBtn.innerHTML = sendBtnDefaultHTML;
    sendBtn.disabled = !promptInput.value.trim() && state.attachments.length === 0;
  }
}

function setGenerating(value) {
  state.isGenerating = !!value;
  if (!value) {
    state.pendingApproval = false;
    expirePendingApprovals();
  }
  updateSendButton();
  renderInspector();
}

function getVisibleSlashItems() {
  return Array.from(slashMenu.querySelectorAll('.slash-item')).filter((el) => el.style.display !== 'none');
}

function updateSlashMenu() {
  const value = promptInput.value;
  if (!value.startsWith('/') || value.includes(' ') || value.includes('\n')) {
    slashMenu.classList.remove('open');
    return;
  }
  const query = value.toLowerCase();
  let visibleCount = 0;
  slashMenu.querySelectorAll('.slash-item').forEach((item) => {
    const cmd = item.dataset.cmd.trim().toLowerCase();
    const show = cmd.startsWith(query);
    item.style.display = show ? 'flex' : 'none';
    item.classList.remove('selected');
    if (show) visibleCount += 1;
  });
  if (visibleCount === 0) {
    slashMenu.classList.remove('open');
    return;
  }
  const items = getVisibleSlashItems();
  state.slashIndex = Math.min(state.slashIndex, items.length - 1);
  if (state.slashIndex < 0) state.slashIndex = 0;
  items[state.slashIndex].classList.add('selected');
  approvalMenu.classList.remove('open');
  closeModelMenu();
  slashMenu.classList.add('open');
}

function clearComposer() {
  promptInput.value = '';
  autoResize();
  slashMenu.classList.remove('open');
  state.attachments = [];
  renderAttachments();
  updateSendButton();
}

async function stopGeneration() {
  if (!state.isGenerating) return;
  try { await BRIDGE.stop(); } catch (err) { /* ignore */ }
  finalizeStreaming();
  setGenerating(false);
  renderWorkspace();
  renderStatus();
  showToast('Stopped');
}

async function sendMessage() {
  if (state.isGenerating) { stopGeneration(); return; }
  let text = promptInput.value.trim();
  if (!text && state.attachments.length === 0) return;

  if (text === '/diff') { clearComposer(); openInspector('diff'); return; }
  if (text === '/mcp') { clearComposer(); openInspector('mcp'); return; }
  if (text === '/plan' || text.startsWith('/plan ')) {
    setMode('Plan');
    const rest = text.slice('/plan'.length).trim();
    if (!rest) { clearComposer(); showToast('Plan mode'); return; }
    promptInput.value = rest;
    autoResize();
    text = rest;
  }

  if (!state.connected) {
    providerBackTarget = 'main';
    showProviderView('main');
    providerModal.classList.add('open');
    showToast('Connect an AI provider first');
    return;
  }
  if (!state.projectPath) {
    showToast('Choose a project folder first');
    chooseFolder();
    return;
  }

  const attached = state.attachments.length
    ? '\n\n[Attached files: ' + state.attachments.map((f) => '@' + f).join(', ') + ']'
    : '';
  const payload = (text || 'Look at the attached files.') + attached;
  const savedAttachments = state.attachments.slice();
  clearComposer();
  setGenerating(true);
  const restoreComposer = () => {
    if (promptInput.value.trim()) return;
    promptInput.value = text;
    autoResize();
    state.attachments = savedAttachments;
    renderAttachments();
  };
  try {
    const res = await BRIDGE.send_message(payload);
    if (!res || !res.ok) {
      setGenerating(false);
      restoreComposer();
      showToast((res && res.error) || 'Failed to send message');
      return;
    }
    if (res.session) state.activeSessionId = res.session;
    refreshSessions();
    renderSessions();
  } catch (err) {
    setGenerating(false);
    restoreComposer();
    showToast('Send failed: ' + err.message);
  }
}

// ---------- backend events ----------

window.__calOnEvent = function (event) {
  if (!event || !event.type || !BRIDGE) return;
  const type = event.type;

  if (type === 'user_message') {
    if (!state.isGenerating) setGenerating(true);
    pushMessage({ role: 'user', text: event.text || '' });
    renderWorkspace(true);
    return;
  }
  if (type === 'content') {
    const msg = ensureStreaming();
    msg.text = (msg.text || '') + (event.delta || '');
    updateStreamingNode(msg);
    return;
  }
  if (type === 'tool_call_line') {
    ensureTool(event.call || {});
    renderWorkspace();
    return;
  }
  if (type === 'assistant_message') {
    let msg = state.streamingMsg;
    if (!msg) {
      const last = state.messages.length ? state.messages[state.messages.length - 1] : null;
      if (last && last.role === 'assistant' && !last.streaming && !last.text && last.tools && last.tools.length) {
        msg = last;
      } else {
        msg = pushMessage({ role: 'assistant', text: '', tools: [], streaming: false });
      }
    }
    if (event.content) msg.text = event.content;
    msg.streaming = false;
    state.streamingMsg = null;
    for (const call of event.tool_calls || []) ensureTool(call, msg);
    if (event.content && String(event.content).trim()) state.onboardingDone = true;
    renderWorkspace();
    return;
  }
  if (type === 'approval_required') {
    const call = event.call || {};
    const tool = ensureTool(call);
    tool.approval = {
      risk: call.risk || 'LOW',
      reason: call.reason || '',
      decision: 'pending',
      auto: false,
      policy: call.policy || state.perms,
      title: approvalTitle(call),
      command: approvalCommand(tool),
      diff: call.diff || null,
    };
    state.pendingApproval = true;
    if (!state.isGenerating) setGenerating(true);
    renderWorkspace(true);
    renderInspector();
    return;
  }
  if (type === 'approval_auto') {
    const call = event.call || {};
    const tool = ensureTool(call);
    tool.approval = {
      risk: call.risk || 'LOW',
      reason: call.reason || '',
      decision: 'approved',
      auto: true,
      policy: call.policy || state.perms,
      title: 'Auto-approved (' + (call.policy || state.perms) + ')',
      command: approvalCommand(tool),
      diff: call.diff || null,
    };
    renderWorkspace();
    return;
  }
  if (type === 'tool_result') {
    const tool = findTool(event.call_id) || ensureTool({ id: event.call_id, name: event.name, arguments: '{}' });
    if ((!tool.name || tool.name === 'tool') && event.name) tool.name = event.name;
    tool.result = event.result != null ? String(event.result) : '';
    if (state.pendingApproval) state.pendingApproval = false;
    renderWorkspace();
    renderInspector();
    if (/^(edit|new file):/.test(tool.result)) {
      refreshFiles();
      if (state.inspectorTab === 'diff') loadDiff();
    }
    return;
  }
  if (type === 'context_dropped') {
    pushMessage({ role: 'notice', text: event.message || '' });
    renderWorkspace();
    return;
  }
  if (type === 'usage') {
    const usage = event.usage || {};
    const total = Number(usage.total_tokens || usage.total || 0);
    if (total > 0) {
      state.sessionTokens = Math.max(state.sessionTokens || 0, total);
      updateStatusNumbers();
    }
    return;
  }
  if (type === 'retrying') {
    showToast('Connection problem — retrying in ' + (event.retry_after || 1) + 's…');
    return;
  }
  if (type === 'rate_limited') {
    showToast('Rate limited by the API, retrying in ' + (event.retry_after || 1) + 's…');
    return;
  }
  if (type === 'max_steps') {
    finalizeStreaming();
    setGenerating(false);
    renderWorkspace();
    renderStatus();
    showToast('Stopped after the step limit. Send a message to continue.');
    return;
  }
  if (type === 'error') {
    finalizeStreaming();
    pushMessage({ role: 'error', text: event.message || 'Unknown error' });
    setGenerating(false);
    renderWorkspace(true);
    renderStatus();
    showToast('Error: ' + (event.message || 'request failed'));
    return;
  }
  if (type === 'done') {
    finalizeStreaming();
    setGenerating(false);
    renderWorkspace();
    renderStatus();
    refreshSessions();
    if (state.inspectorTab === 'diff') loadDiff();
    return;
  }
};

// ---------- backend calls ----------

async function refreshSessions() {
  try {
    const data = await BRIDGE.get_state();
    state.sessions = data.sessions || [];
    renderSessions();
  } catch (err) { /* ignore */ }
}

async function refreshFiles() {
  if (!state.projectPath) {
    state.files = [];
    renderInspector();
    return;
  }
  try {
    state.files = (await BRIDGE.list_project_files()) || [];
  } catch (err) {
    state.files = [];
  }
  renderInspector();
}

async function loadDiff() {
  if (!state.projectPath) {
    state.diff = null;
    renderInspector();
    return;
  }
  try {
    state.diff = await BRIDGE.get_diff();
  } catch (err) {
    state.diff = { ok: false, error: err.message };
  }
  renderInspector();
}

async function refreshModels() {
  if (!state.connected) return;
  try {
    const res = await BRIDGE.fetch_models();
    if (res && res.ok) {
      state.models = res.models || state.models;
      if (res.model) state.model = res.model;
      renderModelSelect();
      renderStatus();
      renderInspector();
    }
  } catch (err) { /* ignore */ }
}

async function loadState() {
  let data;
  try {
    data = await BRIDGE.get_state();
  } catch (err) {
    showToast('Cannot reach the app backend: ' + err.message);
    return;
  }
  state.connected = !!data.has_key;
  state.keyringAvailable = data.keyring_available;
  state.keyringMessage = data.keyring_message;
  state.baseUrl = data.base_url || '';
  state.provider = data.provider || '';
  state.mode = data.mode === 'Act' ? 'Build' : 'Plan';
  state.perms = data.approval || 'Smart';
  state.persistent = !!data.persistent;
  state.onboardingDone = !!data.onboarding_done;
  state.model = data.model || '';
  state.models = data.models || [];
  state.projectPath = data.project_folder || '';
  state.sessions = data.sessions || [];
  state.activeSessionId = data.current_session || null;
  state.messages = [];
  state.streamingMsg = null;
  state.files = [];
  state.diff = null;
  state.sessionTokens = 0;

  applyTheme(data.theme || 'ember');
  updateProjectUI();
  renderAll();
  renderAttachments();

  if (state.projectPath) {
    try {
      state.gitBranch = (await BRIDGE.get_git_branch()) || '';
    } catch (err) {
      state.gitBranch = '';
    }
    updateProjectUI();
    refreshFiles();
    if (state.inspectorTab === 'diff') loadDiff();
  }
  if (state.activeSessionId) {
    await openSession(state.activeSessionId);
  } else {
    renderWorkspace();
  }
  if (state.connected) refreshModels();
}

async function openSession(sid) {
  if (!sid) return;
  if (state.isGenerating) {
    try { await BRIDGE.stop(); } catch (err) { /* ignore */ }
    finalizeStreaming();
    setGenerating(false);
  }
  try {
    const data = await BRIDGE.open_session(sid);
    state.activeSessionId = sid;
    state.streamingMsg = null;
    state.pendingApproval = false;
    state.openTools = new Set();
    if (data.session) {
      if (data.session.mode === 'Act' || data.session.mode === 'Plan') {
        state.mode = data.session.mode === 'Act' ? 'Build' : 'Plan';
      }
      if (data.session.model) state.model = data.session.model;
    }
    const rebuilt = reconstructMessages(data.messages || []);
    state.messages = rebuilt.messages;
    if (rebuilt.messages.some((m) => m.role === 'assistant' && m.text && String(m.text).trim())) {
      state.onboardingDone = true;
    }
    state.sessionTokens = rebuilt.tokens;
    setGenerating(false);
    renderAll();
    workspaceEl.scrollTop = workspaceEl.scrollHeight;
  } catch (err) {
    showToast('Failed to open session: ' + err.message);
  }
}

async function chooseFolder() {
  try {
    const path = await BRIDGE.select_folder();
    if (!path) return;
    const res = await BRIDGE.set_project_folder(path);
    state.projectPath = path;
    state.gitBranch = (res && res.branch) || '';
    state.files = [];
    state.diff = null;
    updateProjectUI();
    renderAll();
    refreshFiles();
    if (state.inspectorTab === 'diff') loadDiff();
    showToast('Mounted ' + basename(path));
  } catch (err) {
    showToast('Folder picker failed: ' + err.message);
  }
}

async function newSession() {
  if (state.isGenerating) {
    try { await BRIDGE.stop(); } catch (err) { /* ignore */ }
    finalizeStreaming();
    setGenerating(false);
    showToast('Stopped');
  }
  state.activeSessionId = null;
  state.messages = [];
  state.streamingMsg = null;
  state.openTools = new Set();
  state.sessionTokens = 0;
  state.cost = 0;
  promptInput.focus();
  closeMobileSidebar();
  if (BRIDGE) {
    try { await BRIDGE.clear_session(); } catch (err) { /* ignore */ }
  }
  renderAll();
}

// ---------- settings actions ----------

function applyTheme(theme) {
  const value = ['ember', 'light', 'beige', 'github-dark', 'phtalo', 'phthalo'].includes(theme)
    ? (theme === 'phthalo' ? 'phtalo' : theme)
    : 'ember';
  if (value === 'ember') document.body.removeAttribute('data-theme');
  else document.body.setAttribute('data-theme', value);
  $('themeSelect').value = value;
  state.theme = value;
  try { localStorage.setItem('cal_ai_theme', value); } catch (err) { /* ignore */ }
}

function setTier(isPro) {
  state.proMode = !!isPro;
  appEl.classList.toggle('pro-mode', state.proMode);
  $('settingsProSwitch').classList.toggle('on', state.proMode);
  setInspectorOpen(state.proMode);
  try { localStorage.setItem('cal_ai_pro_mode', state.proMode ? '1' : '0'); } catch (err) { /* ignore */ }
  renderInspector();
  if (state.proMode) {
    refreshFiles();
    if (state.inspectorTab === 'diff') loadDiff();
  }
}

function setInspectorOpen(isOpen) {
  state.drawerOpen = !!isOpen;
  appEl.classList.toggle('drawer-open', state.drawerOpen);
  const toggle = $('inspectorToggleBtn');
  toggle.classList.toggle('active', state.drawerOpen);
  toggle.setAttribute('aria-expanded', String(state.drawerOpen));
}

function setMode(mode) {
  state.mode = mode === 'Build' ? 'Build' : 'Plan';
  renderStatus();
  renderInspector();
  if (BRIDGE) BRIDGE.save_settings({ mode: state.mode === 'Build' ? 'Act' : 'Plan' }).catch(() => {});
}

function setApproval(policy) {
  const allowed = ['Manual', 'Smart', 'Auto'];
  state.perms = allowed.includes(policy) ? policy : 'Smart';
  approvalMenu.classList.remove('open');
  renderStatus();
  renderInspector();
  if (BRIDGE) BRIDGE.save_settings({ approval: state.perms }).catch(() => {});
  showToast('Approval: ' + state.perms);
}

function setPersistent(value) {
  state.persistent = !!value;
  renderStatus();
  renderInspector();
  if (BRIDGE) BRIDGE.save_settings({ persistent: state.persistent }).catch(() => {});
  showToast(state.persistent ? 'Persistent mode ON — keeps running nonstop' : 'Persistent mode OFF');
}

function openInspector(tab) {
  setInspectorOpen(true);
  state.inspectorTab = tab;
  $$('.ins-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  renderInspector();
  if (tab === 'diff') loadDiff();
  if (tab === 'files') refreshFiles();
}

// ---------- provider modal ----------

let pendingProvider = null;
let providerView = 'main';
let providerBackTarget = 'main';

function showProviderView(view, otherKey) {
  providerView = view;
  providerMainView.style.display = view === 'main' ? 'block' : 'none';
  providerOtherView.style.display = view === 'other' ? 'block' : 'none';
  providerConfigForm.style.display = view === 'config' ? 'block' : 'none';
  providerBackBtn.style.display = view === 'main' ? 'none' : 'inline-flex';
  providerError.style.display = 'none';
  if (view === 'main') {
    providerModalTitle.textContent = 'Select your AI provider';
  } else if (view === 'other') {
    providerModalTitle.textContent = 'Other AI providers';
  } else if (view === 'config' && otherKey) {
    pendingProvider = otherKey;
    const meta = PROVIDER_META[otherKey];
    providerModalTitle.textContent = meta.title;
    providerKeyLabel.textContent = meta.label || 'API key';
    providerApiKey.placeholder = meta.placeholder || '';
    providerApiKey.value = '';
    customBaseUrl.value = meta.base || '';
    providerModelField.style.display = otherKey === 'custom' ? 'block' : 'none';
    customModelName.value = '';
    providerNote.textContent = state.keyringMessage || meta.note || '';
    providerNote.style.color = state.keyringMessage ? 'var(--warn-text)' : '';
  }
}

function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
  $('sidebarScrim').classList.remove('open');
}

// ---------- events ----------

function bindEvents() {
  $('inspectorToggleBtn').addEventListener('click', () => setInspectorOpen(!state.drawerOpen));
  $('settingsProSwitch').addEventListener('click', () => setTier(!state.proMode));

  $$('.ins-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      $$('.ins-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.inspectorTab = tab.dataset.tab;
      renderInspector();
      if (state.inspectorTab === 'diff') loadDiff();
      if (state.inspectorTab === 'files') refreshFiles();
    });
  });

  $('newSessionBtn').addEventListener('click', newSession);
  $('chooseFolderBtn').addEventListener('click', chooseFolder);
  $('stepFolder').addEventListener('click', chooseFolder);
  $('stepModel').addEventListener('click', () => {
    providerBackTarget = 'main';
    showProviderView('main');
    providerModal.classList.add('open');
  });
  $('stepPrompt').addEventListener('click', () => promptInput.focus());

  $('modeToggleBtn').addEventListener('click', () => {
    setMode(state.mode === 'Plan' ? 'Build' : 'Plan');
    showToast('Mode: ' + state.mode + (state.mode === 'Plan' ? ' (read-only tools)' : ' (tools need approval)'));
  });

  $('permBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    slashMenu.classList.remove('open');
    closeModelMenu();
    approvalMenu.classList.toggle('open');
  });

  $$('.approval-opt').forEach((opt) => {
    opt.addEventListener('click', () => setApproval(opt.dataset.approval));
  });

  $$('[data-settings-approval]').forEach((btn) => {
    btn.addEventListener('click', () => setApproval(btn.dataset.settingsApproval));
  });

  $('persistBtn').addEventListener('click', () => setPersistent(!state.persistent));
  $('settingsPersistSwitch').addEventListener('click', () => setPersistent(!state.persistent));

  $('settingsBtn').addEventListener('click', () => {
    renderStatus();
    $('settingsModal').classList.add('open');
  });

  $('deleteSessionCancel').addEventListener('click', closeDeleteSessionModal);
  $('deleteSessionClose').addEventListener('click', closeDeleteSessionModal);
  $('deleteSessionConfirm').addEventListener('click', confirmDeleteSession);

  $('toggleConnBtn').addEventListener('click', () => {
    $('settingsModal').classList.remove('open');
    providerBackTarget = 'main';
    showProviderView('main');
    providerModal.classList.add('open');
  });

  modelPickerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (modelMenu.classList.contains('open')) closeModelMenu();
    else openModelMenu();
  });

  providerBackBtn.addEventListener('click', () => {
    if (providerView === 'config') showProviderView(providerBackTarget);
    else showProviderView('main');
  });
  $('openOtherProvidersBtn').addEventListener('click', () => showProviderView('other'));

  $$('[data-pick-primary]').forEach((btn) => {
    btn.addEventListener('click', () => {
      providerBackTarget = 'main';
      showProviderView('config', btn.dataset.pickPrimary);
    });
  });

  $$('[data-other]').forEach((btn) => {
    btn.addEventListener('click', () => {
      providerBackTarget = 'other';
      showProviderView('config', btn.dataset.other);
    });
  });

  providerConfigForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingProvider) return;
    const meta = PROVIDER_META[pendingProvider];
    const base = customBaseUrl.value.trim() || meta.base;
    providerError.style.display = 'none';
    if (!base) {
      providerError.textContent = 'Enter a base URL.';
      providerError.style.display = 'block';
      customBaseUrl.focus();
      return;
    }
    const key = providerApiKey.value.trim();
    if (meta.needsKey && !key) {
      providerError.textContent = 'Enter an API key.';
      providerError.style.display = 'block';
      providerApiKey.focus();
      return;
    }
    const model = pendingProvider === 'custom' ? customModelName.value.trim() : '';
    providerSaveBtn.disabled = true;
    providerSaveBtn.textContent = 'Connecting…';
    try {
      const res = await BRIDGE.connect_provider(pendingProvider, base, key, model || null);
      if (!res || !res.ok) {
        providerError.textContent = (res && res.error) || 'Connection failed.';
        providerError.style.display = 'block';
        return;
      }
      state.connected = true;
      state.baseUrl = res.base_url || base;
      state.provider = res.provider || pendingProvider;
      state.models = res.models || [];
      state.model = res.model || '';
      state.keyringAvailable = res.keyring_available;
      state.keyringMessage = res.keyring_message;
      providerModal.classList.remove('open');
      providerApiKey.value = '';
      renderAll();
      showToast('Connected · ' + (state.model || meta.title));
    } catch (err) {
      providerError.textContent = 'Connection failed: ' + err.message;
      providerError.style.display = 'block';
    } finally {
      providerSaveBtn.disabled = false;
      providerSaveBtn.textContent = 'Connect provider';
    }
  });

  sendBtn.addEventListener('click', sendMessage);

  $('composerBox').addEventListener('click', (e) => {
    if (!e.target.closest('button, select, textarea')) promptInput.focus();
  });

  promptInput.addEventListener('input', () => {
    autoResize();
    state.slashIndex = 0;
    updateSlashMenu();
    updateSendButton();
  });

  promptInput.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const menuOpen = slashMenu.classList.contains('open');
    if (menuOpen) {
      const items = getVisibleSlashItems();
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.slashIndex = (state.slashIndex + 1) % items.length;
        updateSlashMenu();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.slashIndex = (state.slashIndex - 1 + items.length) % items.length;
        updateSlashMenu();
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        const chosen = items[state.slashIndex];
        if (chosen) {
          promptInput.value = chosen.dataset.cmd;
          slashMenu.classList.remove('open');
          autoResize();
          updateSendButton();
        }
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    } else if (e.key === 'Escape') {
      if (menuOpen) {
        e.preventDefault();
        slashMenu.classList.remove('open');
      } else if (modelMenu.classList.contains('open')) {
        e.preventDefault();
        closeModelMenu();
      } else if (state.isGenerating) {
        e.preventDefault();
        stopGeneration();
      }
    }
  });

  $$('.slash-item').forEach((item) => {
    item.addEventListener('click', () => {
      promptInput.value = item.dataset.cmd;
      slashMenu.classList.remove('open');
      autoResize();
      updateSendButton();
      promptInput.focus();
    });
  });

  starterChipsEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    promptInput.value = chip.dataset.prompt || '';
    autoResize();
    updateSendButton();
    promptInput.focus();
  });

  $$('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => $(btn.dataset.close).classList.remove('open'));
  });

  $$('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.remove('open');
    });
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest) return;
    const link = e.target.closest('a[href]');
    if (link) {
      e.preventDefault();
      showToast(link.getAttribute('href'));
    }
    if (!e.target.closest('.approval-wrap')) approvalMenu.classList.remove('open');
    if (!e.target.closest('.composer-shell')) slashMenu.classList.remove('open');
    if (!e.target.closest('.model-picker')) closeModelMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    approvalMenu.classList.remove('open');
    slashMenu.classList.remove('open');
    closeModelMenu();
    const openModals = $$('.modal-backdrop.open');
    if (openModals.length) {
      openModals.forEach((modal) => modal.classList.remove('open'));
      return;
    }
    if (state.isGenerating) stopGeneration();
  });

  // Window controls + frameless drag
  $('winMinBtn').addEventListener('click', () => { if (BRIDGE) BRIDGE.window_minimize(); });
  $('winMaxBtn').addEventListener('click', () => { if (BRIDGE) BRIDGE.window_toggle_maximize(); });
  $('winCloseBtn').addEventListener('click', () => { if (BRIDGE) BRIDGE.window_close(); });
  const titlebar = $('titlebar');
  titlebar.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !e.target.closest) return;
    if (e.target.closest('button, select, input, textarea, a')) return;
    if (BRIDGE) BRIDGE.window_start_move();
  });
  titlebar.addEventListener('dblclick', (e) => {
    if (!e.target.closest) return;
    if (e.target.closest('button, select, input, textarea, a')) return;
    if (BRIDGE) BRIDGE.window_toggle_maximize();
  });

  $('mobileMenuBtn').addEventListener('click', () => {
    $('sidebar').classList.toggle('open');
    $('sidebarScrim').classList.toggle('open');
  });
  $('sidebarScrim').addEventListener('click', closeMobileSidebar);

  $('themeSelect').addEventListener('change', () => {
    const theme = $('themeSelect').value;
    applyTheme(theme);
    showToast('Theme: ' + $('themeSelect').selectedOptions[0].textContent);
    if (BRIDGE) BRIDGE.save_settings({ theme }).catch(() => {});
  });

  // Background art + glass sliders
  const bgArtLayer = $('bgArtLayer');
  const bgArtInput = $('bgArtInput');
  const uploadBgArtBtn = $('uploadBgArtBtn');
  const clearBgArtBtn = $('clearBgArtBtn');
  const bgArtOpacityRow = $('bgArtOpacityRow');
  const bgArtBlurRow = $('bgArtBlurRow');
  const bgArtOpacityRange = $('bgArtOpacityRange');
  const bgArtBlurRange = $('bgArtBlurRange');

  function applyBgArt(dataUrl) {
    if (dataUrl) {
      bgArtLayer.style.backgroundImage = 'url("' + dataUrl + '")';
      bgArtLayer.classList.add('has-art');
      clearBgArtBtn.style.display = 'inline-flex';
      bgArtOpacityRow.style.display = 'flex';
      bgArtBlurRow.style.display = 'flex';
      uploadBgArtBtn.textContent = 'Change';
    } else {
      bgArtLayer.style.backgroundImage = '';
      bgArtLayer.classList.remove('has-art');
      clearBgArtBtn.style.display = 'none';
      bgArtOpacityRow.style.display = 'none';
      bgArtBlurRow.style.display = 'none';
      uploadBgArtBtn.textContent = 'Upload image';
    }
  }

  uploadBgArtBtn.addEventListener('click', () => bgArtInput.click());
  bgArtInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Please choose an image file');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      applyBgArt(result);
      try {
        localStorage.setItem('cal_ai_bg_art', result);
      } catch (err) {
        showToast('Background applied for this session');
        return;
      }
      showToast('Background art updated');
    };
    reader.readAsDataURL(file);
    bgArtInput.value = '';
  });
  clearBgArtBtn.addEventListener('click', () => {
    applyBgArt('');
    try { localStorage.removeItem('cal_ai_bg_art'); } catch (err) { /* ignore */ }
    showToast('Background art removed');
  });
  bgArtOpacityRange.addEventListener('input', (e) => {
    document.documentElement.style.setProperty('--bg-art-opacity', (Number(e.target.value) / 100).toFixed(2));
    try { localStorage.setItem('cal_ai_bg_art_opacity', e.target.value); } catch (err) { /* ignore */ }
  });
  bgArtBlurRange.addEventListener('input', (e) => {
    bgArtLayer.style.filter = 'blur(' + e.target.value + 'px)';
    try { localStorage.setItem('cal_ai_bg_art_blur', e.target.value); } catch (err) { /* ignore */ }
  });

  try {
    const savedOp = localStorage.getItem('cal_ai_bg_art_opacity');
    if (savedOp) {
      bgArtOpacityRange.value = savedOp;
      document.documentElement.style.setProperty('--bg-art-opacity', (Number(savedOp) / 100).toFixed(2));
    }
    const savedBlur = localStorage.getItem('cal_ai_bg_art_blur');
    if (savedBlur) {
      bgArtBlurRange.value = savedBlur;
      bgArtLayer.style.filter = 'blur(' + savedBlur + 'px)';
    }
    const savedArt = localStorage.getItem('cal_ai_bg_art');
    if (savedArt) applyBgArt(savedArt);
  } catch (err) { /* ignore */ }

  $('glassBlurRange').addEventListener('input', (e) => {
    document.documentElement.style.setProperty('--privacy-blur', e.target.value + 'px');
    try { localStorage.setItem('cal_ai_glass_blur', e.target.value); } catch (err) { /* ignore */ }
  });
  $('glassTintRange').addEventListener('input', (e) => {
    document.documentElement.style.setProperty('--privacy-alpha', (Number(e.target.value) / 100).toFixed(2));
    try { localStorage.setItem('cal_ai_glass_tint', e.target.value); } catch (err) { /* ignore */ }
  });
  try {
    const savedGlassBlur = localStorage.getItem('cal_ai_glass_blur');
    if (savedGlassBlur) {
      $('glassBlurRange').value = savedGlassBlur;
      document.documentElement.style.setProperty('--privacy-blur', savedGlassBlur + 'px');
    }
    const savedGlassTint = localStorage.getItem('cal_ai_glass_tint');
    if (savedGlassTint) {
      $('glassTintRange').value = savedGlassTint;
      document.documentElement.style.setProperty('--privacy-alpha', (Number(savedGlassTint) / 100).toFixed(2));
    }
  } catch (err) { /* ignore */ }
}

// ---------- boot ----------

let booted = false;

async function boot() {
  if (booted) return;
  booted = true;
  try {
    bindEvents();
  } catch (err) {
    console.error('bindEvents failed:', err);
  }
  try {
    const savedTheme = localStorage.getItem('cal_ai_theme');
    if (savedTheme) applyTheme(savedTheme);
    state.proMode = localStorage.getItem('cal_ai_pro_mode') === '1';
    appEl.classList.toggle('pro-mode', state.proMode);
    $('settingsProSwitch').classList.toggle('on', state.proMode);
    setInspectorOpen(state.proMode);
  } catch (err) { /* ignore */ }
  renderStatus();
  renderModelSelect();
  renderInspector();
  updateSendButton();
  updateStatusNumbers();
  await loadState();
}

function startWhenBridgeReady() {
  if (BRIDGE) return;
  if (window.pywebview && window.pywebview.api) {
    BRIDGE = window.pywebview.api;
    boot();
  }
}

if (window.pywebview && window.pywebview.api) {
  startWhenBridgeReady();
} else {
  window.addEventListener('pywebviewready', startWhenBridgeReady, { once: true });
  setTimeout(startWhenBridgeReady, 1500);
}
