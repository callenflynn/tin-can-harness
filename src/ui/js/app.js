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


// I give up, Big John can you or your agent finish labeling these? 
// thanks, Cal

const state = {
  proMode: false,
  drawerOpen: false,
  inspectorTab: 'files',
  mode: 'Plan', // Plan | Build (backend uses Plan | Act)
  perms: 'Smart', // Manual | Smart | Auto
  persistent: false, // continues to work nonstop
  autoUpdateSkills: true, // update skills automatically from remote source
  autoInvokeSkills: true, // auto-invoke the most relevant skill for a request
  onboardingDone: false, // onboarding and setup
  model: '',// current selected model
  models: [], // available models
  baseUrl: '', // base URL for API requests
  provider: '', //provider name
  connected: false, // connected to the provider
  keyringAvailable: null, // whether the OS keyring is available
  keyringMessage: null, 
  theme: 'ember', // theme
  titlebar: true, // os titlebar
  projectPath: '', // active workspace path (empty for general conversations)
  workspaceId: '',
  workspaceName: '',
  conversationMode: 'general',
  workspaces: [],
  gitBranch: '', // current git branch for project
  attachments: [],
  uploads: [],
  fileConfig: {},
  uploadModalFileId: null,
  uploadModalFormat: 'md',
  queue: [],
  runStatus: 'idle',
  resumableRunId: null,
  leftSidebarOpen: true,
  subagentsBarOpen: false,
  subagentModalId: null,
  sessions: [],
  activeSessionId: null,
  messages: [],
  files: [],
  diff: null,
  isGenerating: false,
  pendingApproval: false,
  streamingMsg: null,
  openTools: new Set(),
  openToolGroups: new Set(),
  openThinking: new Set(),
  openWork: new Set(),
  openFolders: new Set(),
  sessionTokens: 0,
  cost: 0,
  slashIndex: 0,
  toastTimer: null,
  appView: 'chat',
  skillsTab: 'discover',
  skillsInstalled: [],
  skillsCatalog: [],
  skillsStatus: null,
  skillsRepo: 'https://github.com/mattpocock/skills',
  skillsLoading: false,
  skillsError: '',
  skillsViewed: {},
  skillsResources: {},
  subagentsTab: 'tasks',
  subagents: [],
  subagentsConfig: null,
  subagentsModels: [],
  subagentsUsage: null,
  subagentsLoading: false,
  subagentsError: '',
  subagentsExpanded: new Set(),
};

const PROVIDER_META = {
  'cal-ai': { // THE GOATTTTTTTTTTT!!!!!
    title: 'CAL AI',
    base: 'https://ai.callen.page/v1',
    needsKey: true,
    label: 'CAL AI API key',
    placeholder: 'Enter your CAL AI API key',
    note: 'The key is verified with GET /models and stored in your OS keyring.',
  },
  'local/ollama': { // for beefy pcs
    title: 'Local (Ollama)',
    base: 'http://localhost:11434/v1',
    needsKey: false,
    label: 'API key (not needed for Ollama)',
    placeholder: 'Leave empty',
    note: 'Checks GET /models on your local Ollama server. No key is needed.',
  },
  openai: { /// lol chatgpt nerds
    title: 'OpenAI',
    base: 'https://api.openai.com/v1',
    needsKey: true,
    label: 'OpenAI API key',
    placeholder: 'sk-...',
    note: 'The key is verified with GET /models and stored in your OS keyring.',
  },
  anthropic: { // poopoo anti-fun guys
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
  kimi: { // KIMI THE GOATTTTT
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

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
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

function toolGroupSummary(tools) {
  const labels = {
    run_command: ['Ran', 'command', 'commands'],
    read_file: ['Read', 'file', 'files'],
    list_dir: ['Listed', 'folder', 'folders'],
    search: ['Searched', 'once', 'times'],
    write_file: ['Changed', 'file', 'files'],
    edit_file: ['Changed', 'file', 'files'],
  };
  const counts = new Map();
  for (const tool of tools) {
    const label = labels[tool.name] || [tool.name || 'Used tool', '', ''];
    const key = label.join('|');
    const entry = counts.get(key) || { label, count: 0 };
    entry.count++;
    counts.set(key, entry);
  }
  const summary = Array.from(counts.values()).map(({ label, count }) => {
    if (label[1] === 'once') return count === 1 ? label[0] + ' once' : label[0] + ' ' + count + ' ' + label[2];
    return label[0] + ' ' + count + (label[1] ? ' ' + (count === 1 ? label[1] : label[2]) : '');
  }).join(' · ');

  const statuses = new Map();
  for (const tool of tools) {
    let status;
    if (tool.result == null) status = tool.approval && tool.approval.decision === 'pending' ? 'awaiting approval' : 'running';
    else if (toolFailed(tool)) status = 'failed';
    else status = 'done';
    statuses.set(status, (statuses.get(status) || 0) + 1);
  }
  const status = Array.from(statuses, ([name, count]) => count + ' ' + name).join(' · ');
  return { summary, status };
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
    state.streamingMsg = pushMessage({
      role: 'assistant',
      text: '',
      tools: [],
      streaming: true,
      thinking: '',
      thinkingActive: false,
      thinkingStart: null,
      thinkingMs: 0,
      workStart: null,
      workEnd: null,
    });
  }
  return state.streamingMsg;
}

// Marks the start of a stretch of work (thinking or tool calls) on a message.
function markWork(msg) {
  if (!msg || msg.workStart) return;
  msg.workStart = Date.now();
}

function formatDuration(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return seconds + (seconds === 1 ? ' second' : ' seconds');
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  let out = minutes + (minutes === 1 ? ' minute' : ' minutes');
  if (rest) out += ' ' + rest + (rest === 1 ? ' second' : ' seconds');
  return out;
}

function formatClock(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

// Finds the assistant message that owns a given tool call.
function findMsgOfTool(toolId) {
  for (const msg of state.messages) {
    if (msg.role !== 'assistant' || !msg.tools) continue;
    if (msg.tools.some((t) => t.id === toolId)) return msg;
  }
  return null;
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
    startedAt: Date.now(),
    endedAt: null,
  };
  target.tools.push(tool);
  return tool;
}

function finalizeStreaming() {
  if (state.streamingMsg && state.streamingMsg.streaming) {
    state.streamingMsg.streaming = false;
    finishThinking(state.streamingMsg);
    if (state.streamingMsg.workStart) state.streamingMsg.workEnd = Date.now();
  }
  state.streamingMsg = null;
}

function finishThinking(msg) {
  if (!msg || !msg.thinkingActive) return;
  msg.thinkingActive = false;
  if (msg.thinkingStart) msg.thinkingMs = Math.max(0, Date.now() - msg.thinkingStart);
}

function thinkingSeconds(msg) {
  if (msg.thinkingMs) return Math.max(1, Math.round(msg.thinkingMs / 1000));
  if (msg.thinkingActive && msg.thinkingStart) return Math.max(1, Math.round((Date.now() - msg.thinkingStart) / 1000));
  return 0;
}

const BRAIN_SVG = '<svg class="work-brain" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 3A3.5 3.5 0 0 0 6 6.5a3 3 0 0 0-1 5.8A3 3 0 0 0 6.5 18a3 3 0 0 0 6 0V4.5A1.5 1.5 0 0 0 11 3z"/><path d="M14.5 3A3.5 3.5 0 0 1 18 6.5a3 3 0 0 1 1 5.8A3 3 0 0 1 17.5 18a3 3 0 0 1-6 0"/><path d="M9.5 8.5h-1M14.5 8.5h1"/></svg>';

// Folds a turn's thinking + tool calls into one collapsible row that sits
// above the final answer, so the work does not push the reply off screen.
function buildWorkBlock(turn, nodes) {
  const key = 'w' + turn.userIndex;
  const details = document.createElement('details');
  details.className = 'work-block';
  details.open = state.openWork.has(key);

  const summary = document.createElement('summary');
  summary.className = 'work-summary';
  const label = document.createElement('span');
  label.className = 'work-label';
  label.innerHTML = BRAIN_SVG;
  const ms = turn.end && turn.start ? Math.max(0, turn.end - turn.start) : 0;
  label.appendChild(document.createTextNode(ms ? 'Worked for ' + formatDuration(ms) : 'Worked'));
  const meta = document.createElement('span');
  meta.className = 'work-meta';
  meta.textContent = details.open ? 'hide' : 'show';
  summary.appendChild(label);
  summary.appendChild(meta);
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    details.open = !details.open;
    if (details.open) state.openWork.add(key);
    else state.openWork.delete(key);
    meta.textContent = details.open ? 'hide' : 'show';
  });

  const body = document.createElement('div');
  body.className = 'work-body';
  for (const node of nodes) body.appendChild(node);
  details.appendChild(summary);
  details.appendChild(body);
  return details;
}

function buildThinkingBlock(msg, msgIndex) {
  if (!msg.thinking && !msg.thinkingActive) return null;
  const key = String(msgIndex);
  const details = document.createElement('details');
  details.className = 'thinking-block' + (msg.thinkingActive ? ' active' : '');
  details.open = state.openThinking.has(key);
  if (msg.streaming && msg.thinkingActive) details.dataset.live = '1';

  const summary = document.createElement('summary');
  summary.className = 'thinking-summary';
  const label = document.createElement('span');
  label.className = 'thinking-label';
  label.textContent = msg.thinkingActive
    ? 'Thinking'
    : (thinkingSeconds(msg) ? 'Thought for ' + thinkingSeconds(msg) + 's' : 'Thought');
  if (msg.thinkingActive) {
    const dots = document.createElement('span');
    dots.className = 'thinking-dots';
    dots.setAttribute('aria-hidden', 'true');
    dots.innerHTML = '<i></i><i></i><i></i>';
    label.appendChild(dots);
  }
  const meta = document.createElement('span');
  meta.className = 'thinking-meta';
  meta.textContent = msg.thinkingActive ? 'live' : (details.open ? 'hide' : 'show');
  summary.appendChild(label);
  if (msg.thinkingStart) {
    const stamp = document.createElement('span');
    stamp.className = 'tool-time';
    stamp.textContent = formatClock(msg.thinkingStart);
    summary.appendChild(stamp);
  }
  summary.appendChild(meta);
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    details.open = !details.open;
    if (details.open) state.openThinking.add(key);
    else state.openThinking.delete(key);
    meta.textContent = details.open ? 'hide' : 'show';
  });

  const body = document.createElement('div');
  body.className = 'thinking-body';
  body.textContent = msg.thinking || '';
  details.appendChild(summary);
  details.appendChild(body);
  return details;
}

function reconstructMessages(rows) {
  const out = [];
  const byId = {};
  let tokens = 0;
  const stampOf = (row) => (row && row.created_at ? row.created_at * 1000 : 0);
  for (const row of rows || []) {
    if (row.usage && typeof row.usage.total_tokens === 'number') {
      tokens = Math.max(tokens, row.usage.total_tokens);
    }
    if (row.role === 'system') {
      if (row.content && String(row.content).startsWith('[system]')) out.push({ role: 'notice', text: row.content });
      continue;
    }
    if (row.role === 'user') {
      out.push({ role: 'user', text: row.content || '', createdAt: stampOf(row) });
      continue;
    }
    if (row.role === 'assistant') {
      const msg = { role: 'assistant', text: row.content || '', thinking: row.thinking || '', tools: [], streaming: false, createdAt: stampOf(row) };
      for (const call of row.tool_calls || []) {
        const tool = {
          id: call.id || newToolId(),
          name: call.name || 'tool',
          args: parseArgs(call.arguments),
          arguments: call.arguments || '',
          result: null,
          approval: null,
          startedAt: stampOf(row),
          endedAt: null,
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
      tool.endedAt = stampOf(row);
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
    const kind = document.createElement('span');
    kind.className = 'session-kind' + (session.workspace_id ? ' project' : '');
    kind.textContent = session.workspace_id ? 'Project' : 'General';
    kind.title = session.workspace_id
      ? 'Project workspace: ' + (session.workspace_name || session.workspace_root || '')
      : 'General conversation';
    btn.appendChild(title);
    btn.appendChild(kind);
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
    state.openThinking = new Set();
    state.openWork = new Set();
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
  const folderDone = !!(state.workspaceId && state.projectPath);
  const modelDone = !!state.model && !!state.connected;

  $('stepFolder').classList.toggle('done', folderDone);
  $('stepFolderNum').textContent = folderDone ? '✓' : '–';
  $('stepFolderDesc').textContent = folderDone
    ? 'Attached workspace: ' + (state.workspaceName || state.projectPath)
    : 'General chat ready without a folder. Attach a workspace only when you need project files.';
  $('stepFolderAct').textContent = folderDone ? 'Change' : 'Workspace';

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
  if (tool.startedAt) {
    const stamp = document.createElement('span');
    stamp.className = 'tool-time';
    stamp.textContent = formatClock(tool.startedAt);
    head.appendChild(stamp);
  }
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

// Groups the flat message list into turns: one per user message, carrying the
// assistant steps that followed it. A turn is complete once it has an answer
// and nothing in it is still streaming.
function buildTurns(messages) {
  const turns = [];
  let current = null;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'user') {
      current = { userIndex: i, assistantIndexes: [], start: msg.createdAt || 0, end: 0, hasAnswer: false, streaming: false };
      turns.push(current);
      continue;
    }
    if (!current) {
      // Notices/errors before any user message still need a home.
      current = { userIndex: -1, assistantIndexes: [], start: 0, end: 0, hasAnswer: false, streaming: false };
      turns.push(current);
    }
    if (msg.role === 'notice' || msg.role === 'error') {
      current.notices = current.notices || [];
      current.notices.push(i);
      continue;
    }
    if (msg.role !== 'assistant') continue;
    current.assistantIndexes.push(i);
    if (msg.streaming) current.streaming = true;
    if (msg.workStart) {
      if (!current.start) current.start = msg.workStart;
      const end = msg.workEnd || (msg.streaming ? Date.now() : msg.workStart);
      current.end = Math.max(current.end, end);
    } else if (msg.createdAt) {
      // Reloaded history: no measured work, but the timestamps still tell us
      // how long the turn took from the user's message to the last step.
      if (!current.start) current.start = msg.createdAt;
      current.end = Math.max(current.end, msg.createdAt);
    }
    if (msg.text && String(msg.text).trim() && !msg.streaming) current.hasAnswer = true;
  }

  for (const turn of turns) {
    turn.complete = turn.hasAnswer && !turn.streaming;
  }
  return turns;
}

function buildToolGroup(msgIndex, tools) {
  const groupKey = 'g' + msgIndex;
  const group = document.createElement('details');
  group.className = 'tool-group';
  group.open = state.openToolGroups.has(groupKey);
  const { summary, status } = toolGroupSummary(tools);
  const heading = document.createElement('summary');
  heading.className = 'tool-group-summary';
  heading.addEventListener('click', () => {
    if (group.open) state.openToolGroups.delete(groupKey);
    else state.openToolGroups.add(groupKey);
  });
  const label = document.createElement('span');
  label.textContent = summary;
  const meta = document.createElement('span');
  meta.className = 'tool-group-meta';
  meta.textContent = status;
  heading.appendChild(label);
  heading.appendChild(meta);
  const items = document.createElement('div');
  items.className = 'tool-group-items';
  group.appendChild(heading);
  group.appendChild(items);
  for (let toolIndex = 0; toolIndex < tools.length; toolIndex++) {
    items.appendChild(buildToolCard(msgIndex, toolIndex));
  }
  return group;
}

function renderWorkspace(forceBottom) {
  const hasActive = !!state.activeSessionId || state.messages.length > 0;
  if (!hasActive) {
    emptyStateEl.style.display = 'flex';
    messagesEl.classList.remove('visible');
    messagesEl.innerHTML = '';
    starterChipsEl.style.display = 'flex';
    renderOnboarding();
    updateStatusNumbers();
    return;
  }

  const stick = !!forceBottom || isNearBottom();
  emptyStateEl.style.display = 'none';
  starterChipsEl.style.display = 'none';
  messagesEl.classList.add('visible');
  messagesEl.innerHTML = '';

  for (const turn of buildTurns(state.messages)) {
    if (turn.userIndex >= 0) {
      const userMsg = state.messages[turn.userIndex];
      const userWrap = document.createElement('div');
      userWrap.className = 'msg user';
      const userRole = document.createElement('div');
      userRole.className = 'msg-role';
      userRole.textContent = 'You';
      const userBody = document.createElement('div');
      userBody.className = 'msg-body';
      userBody.textContent = userMsg.text || '';
      userWrap.appendChild(userRole);
      userWrap.appendChild(userBody);
      messagesEl.appendChild(userWrap);
    }

    for (const noticeIndex of turn.notices || []) {
      const noticeMsg = state.messages[noticeIndex];
      const noticeEl = document.createElement('div');
      if (noticeMsg.role === 'notice') {
        noticeEl.className = 'context-notice';
        noticeEl.textContent = noticeMsg.text || '';
      } else {
        noticeEl.className = 'msg assistant';
        const nRole = document.createElement('div');
        nRole.className = 'msg-role';
        nRole.style.color = 'var(--danger-text)';
        nRole.textContent = 'Error';
        const nBody = document.createElement('div');
        nBody.className = 'msg-body';
        nBody.style.color = 'var(--error-text)';
        nBody.textContent = noticeMsg.text || '';
        noticeEl.appendChild(nRole);
        noticeEl.appendChild(nBody);
      }
      messagesEl.appendChild(noticeEl);
    }

    if (!turn.assistantIndexes.length) continue;

    const wrap = document.createElement('div');
    wrap.className = 'msg assistant';
    const role = document.createElement('div');
    role.className = 'msg-role';
    role.textContent = 'Cal AI';
    wrap.appendChild(role);

    // Thinking + tool calls from every step of the turn.
    const workNodes = [];
    for (const msgIndex of turn.assistantIndexes) {
      const msg = state.messages[msgIndex];
      const thinkingBlock = buildThinkingBlock(msg, msgIndex);
      if (thinkingBlock) workNodes.push(thinkingBlock);
      const tools = msg.tools || [];
      if (tools.length) workNodes.push(buildToolGroup(msgIndex, tools));
    }

    // Once the turn has its answer, fold the work away above it.
    if (turn.complete && workNodes.length) {
      wrap.appendChild(buildWorkBlock(turn, workNodes));
    } else {
      for (const node of workNodes) wrap.appendChild(node);
    }

    for (const msgIndex of turn.assistantIndexes) {
      const msg = state.messages[msgIndex];
      if (msg.text || msg.streaming || !(msg.tools || []).length) {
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
      for (const tool of msg.tools || []) {
        const approvalCard = buildApprovalCard(tool);
        if (approvalCard) wrap.appendChild(approvalCard);
      }
    }
    messagesEl.appendChild(wrap);
  }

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

// Once a fade ends, put plain text back so the bubble stays clean and fast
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
    const liveThinking = messagesEl.querySelectorAll('.thinking-block[data-live="1"] .thinking-body');
    if (liveThinking.length) {
      const thinkingBody = liveThinking[liveThinking.length - 1];
      const thinkingText = current.thinking || '';
      if (thinkingBody.textContent !== thinkingText) thinkingBody.textContent = thinkingText;
    }
    if (stick) scrollToBottom();
  });
}

// ---------- status bar ----------

const RUN_STATUS_LABELS = {
  idle: 'idle',
  queued: 'queued',
  running: 'working',
  waiting_for_model: 'generating',
  executing_tools: 'running tools',
  recovering: 'recovering',
  completed: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
};

function setRunStatus(status, detail) {
  state.runStatus = status || 'idle';
  const el = $('statusRun');
  if (!el) return;
  let label = RUN_STATUS_LABELS[state.runStatus] || state.runStatus;
  if (detail) label += ' · ' + detail;
  el.textContent = label;
}

function renderResumeBanner() {
  const row = $('resumeRow');
  if (!row) return;
  const id = state.resumableRunId;
  row.hidden = !id;
  row.innerHTML = '';
  if (!id) return;
  const chip = document.createElement('div');
  chip.className = 'queue-chip resume-chip';
  const label = document.createElement('span');
  label.className = 'queue-chip-text';
  label.textContent = 'Unfinished run saved. Resume from the last checkpoint?';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'resume-btn';
  btn.textContent = 'Resume';
  btn.addEventListener('click', resumeInterruptedRun);
  chip.append(label, btn);
  row.appendChild(chip);
}

async function refreshContextStats() {
  if (!BRIDGE || typeof BRIDGE.context_stats !== 'function') return;
  try {
    const stats = await BRIDGE.context_stats();
    if (stats) {
      state.contextStats = stats;
      renderSubagentsPopover();
    }
  } catch (err) {
    // Context statistics are diagnostics only.
  }
}

async function resumeInterruptedRun() {
  const id = state.resumableRunId;
  if (!id || !BRIDGE) return;
  try {
    const res = await BRIDGE.resume_run(id);
    if (!res || !res.ok) {
      showToast((res && res.error) || 'Could not resume run');
      return;
    }
    state.resumableRunId = null;
    renderResumeBanner();
    if (res.session) state.activeSessionId = res.session;
    setGenerating(true);
    setRunStatus('queued');
  } catch (err) {
    showToast('Resume failed: ' + err.message);
  }
}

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
  $('statusApproval').textContent = state.perms;
  $('persistBtn').classList.toggle('active', state.persistent);
  $('settingsProSwitch').classList.toggle('on', state.proMode);
  $$('[data-settings-approval]').forEach((btn) => btn.classList.toggle('active', btn.dataset.settingsApproval === state.perms));
  $$('.approval-opt').forEach((opt) => opt.classList.toggle('active', opt.dataset.approval === state.perms));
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
  closeApprovalMenu();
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
  const attached = !!(state.workspaceId && state.projectPath);
  label.textContent = attached ? (state.workspaceName || basename(state.projectPath)) : 'General chat';
  button.classList.toggle('mounted', attached);
  button.title = attached
    ? 'Project workspace: ' + state.projectPath + ' · click to change'
    : 'General conversation · click to attach an optional workspace';
  pill.textContent = state.gitBranch || 'git';
  pill.style.display = attached && state.gitBranch ? 'inline-block' : 'none';
}

// ---------- inspector ----------

const CHEVRON_SVG = '<svg class="folder-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const FOLDER_SVG = '<svg class="folder-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const FILE_SVG = '<svg class="file-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z"/><path d="M14 2v5h5"/></svg>';

function fileIconTheme() {
  if (state.theme === 'light' || state.theme === 'beige') return 'light';
  if (state.theme === 'github-dark') return 'github';
  return 'dark';
}

function fileIconSrc(kind) {
  return 'icons/' + fileIconTheme() + '/' + (kind || 'default') + '.svg';
}

function fileKind(name) {
  const base = String(name || '').split('/').pop().toLowerCase();
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : '';
  if (['js', 'mjs', 'cjs'].includes(ext)) return 'javascript';
  if (['jsx', 'tsx'].includes(ext)) return 'react';
  if (ext === 'ts') return 'typescript';
  if (ext === 'py') return 'python';
  if (ext === 'css') return 'css';
  if (ext === 'scss') return 'scss';
  if (ext === 'sass') return 'sass';
  if (ext === 'less') return 'less';
  if (['html', 'htm'].includes(ext)) return 'html';
  if (ext === 'vue') return 'vue';
  if (ext === 'svelte') return 'svelte';
  if (ext === 'astro') return 'astro';
  if (ext === 'json') return 'json';
  if (['yaml', 'yml'].includes(ext)) return 'yaml';
  if (ext === 'toml') return 'toml';
  if (ext === 'xml') return 'xml';
  if (ext === 'md') return 'markdown';
  if (['txt', 'rst', 'log'].includes(ext)) return 'text';
  if (ext === 'svg') return 'svg';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp'].includes(ext)) return 'image';
  if (['sh', 'bash', 'zsh', 'ps1', 'bat'].includes(ext) || base === 'makefile') return 'shell';
  if (ext === 'rs') return 'rust';
  if (ext === 'go') return 'go';
  if (ext === 'java') return 'java';
  if (ext === 'kt') return 'kotlin';
  if (ext === 'swift') return 'swift';
  if (ext === 'php') return 'php';
  if (ext === 'rb') return 'ruby';
  if (ext === 'sql') return 'sql';
  if (ext === 'c') return 'c';
  if (['cpp', 'cc', 'cxx', 'hpp', 'hh'].includes(ext)) return 'cpp';
  if (base === 'dockerfile' || ext === 'docker') return 'docker';
  if (['ini', 'env', 'lock', 'cfg', 'conf'].includes(ext) || base === '.gitignore') return 'config';
  if (ext === 'jsx' || base === 'package.json') return 'npm';
  return 'default';
}

function countTreeFiles(node) {
  let count = node.files.length;
  node.dirs.forEach((child) => { count += countTreeFiles(child); });
  return count;
}

function buildFileTree(files) {
  const root = { dirs: new Map(), files: [] };
  for (const file of files || []) {
    const parts = String((file && file.name) || '').split('/').filter(Boolean);
    if (!parts.length) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!node.dirs.has(part)) {
        node.dirs.set(part, { path: parts.slice(0, i + 1).join('/'), dirs: new Map(), files: [] });
      }
      node = node.dirs.get(part);
    }
    node.files.push({ name: file.name, base: parts[parts.length - 1], flag: file.flag || '' });
  }
  return root;
}

function appendFileTree(node, depth, container) {
  const dirNames = Array.from(node.dirs.keys()).sort((a, b) => a.localeCompare(b));
  for (const dirName of dirNames) {
    const child = node.dirs.get(dirName);
    const key = child.path;
    const open = state.openFolders.has(key);
    const folder = document.createElement('div');
    folder.className = 'folder-node' + (open ? ' open' : '');
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'folder-row';
    head.style.paddingLeft = (8 + depth * 14) + 'px';
    head.setAttribute('aria-expanded', String(open));
    head.innerHTML = CHEVRON_SVG + '<span class="folder-icon-wrap"><img src="' + fileIconSrc('folder') + '" alt=""></span>';
    const label = document.createElement('span');
    label.className = 'folder-name';
    label.textContent = dirName;
    const count = document.createElement('span');
    count.className = 'folder-count';
    count.textContent = String(countTreeFiles(child));
    head.appendChild(label);
    head.appendChild(count);
    const children = document.createElement('div');
    children.className = 'folder-children';
    children.hidden = !open;
    head.addEventListener('click', () => {
      const next = !state.openFolders.has(key);
      if (next) state.openFolders.add(key);
      else state.openFolders.delete(key);
      folder.classList.toggle('open', next);
      children.hidden = !next;
      head.setAttribute('aria-expanded', String(next));
    });
    folder.appendChild(head);
    folder.appendChild(children);
    container.appendChild(folder);
    appendFileTree(child, depth + 1, children);
  }
  for (const file of node.files) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'file-row';
    row.title = file.name;
    row.style.paddingLeft = (8 + depth * 14) + 'px';
    const kind = fileKind(file.base);
    const icon = document.createElement('span');
    icon.className = 'file-icon-wrap';
    const img = document.createElement('img');
    img.alt = '';
    img.src = fileIconSrc(kind);
    img.addEventListener('error', () => { img.src = fileIconSrc('default'); }, { once: true });
    icon.appendChild(img);
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = file.base;
    const flag = document.createElement('span');
    flag.className = 'file-flag ' + (file.flag || '');
    flag.textContent = file.flag === 'mod' ? 'M' : file.flag === 'add' ? 'A' : '';
    row.appendChild(icon);
    row.appendChild(name);
    row.appendChild(flag);
    row.addEventListener('click', () => attachFile(file.name));
    container.appendChild(row);
  }
}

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
    if (!state.projectPath) { note('General conversation. Attach a workspace to browse project files.'); return; }
    if (!state.files.length) { note('No files found in ' + state.projectPath + '.'); return; }
    note('Click any file to attach @context to your message.');
    const tree = document.createElement('div');
    tree.className = 'file-tree';
    appendFileTree(buildFileTree(state.files), 0, tree);
    inspectorBody.appendChild(tree);
  } else if (state.inspectorTab === 'diff') {
    if (!state.projectPath) { note('General conversation. Attach a workspace to see git changes.'); return; }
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
        note: state.projectPath
          ? 'Workspace: ' + (state.workspaceName || state.projectPath)
          : 'General conversation (no workspace)',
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

function setAppView(view) {
  const isSkills = view === 'skills';
  const isSubagents = view === 'subagents';
  state.appView = isSkills ? 'skills' : (isSubagents ? 'subagents' : 'chat');
  const skillsOpen = state.appView === 'skills';
  const subagentsOpen = state.appView === 'subagents';
  $('workspace').hidden = skillsOpen || subagentsOpen;
  $('composerWrap').hidden = skillsOpen || subagentsOpen;
  $('statusbar').hidden = skillsOpen || subagentsOpen;
  $('skillsView').hidden = !skillsOpen;
  $('subagentsView').hidden = !subagentsOpen;
  $('inspector').hidden = skillsOpen || subagentsOpen;
  $('skillsNavBtn').classList.toggle('active', skillsOpen);
  $('skillsNavBtn').setAttribute('aria-current', skillsOpen ? 'page' : 'false');
  $('subagentsNavBtn').classList.toggle('active', subagentsOpen);
  $('subagentsNavBtn').setAttribute('aria-current', subagentsOpen ? 'page' : 'false');
  if (skillsOpen) {
    closeMobileSidebar();
    loadSkillsState();
    if (!state.skillsCatalog.length && !state.skillsLoading) {
      discoverSkills(); // auto-load the default marketplace source on first open
    }
    renderSkills();
  }
  if (subagentsOpen) {
    closeMobileSidebar();
    loadSubagentsState();
  }
}


function currentSkillItems() {
  return state.skillsTab === 'installed' ? state.skillsInstalled : state.skillsCatalog;
}


function renderSkills() {
  const installedTab = state.skillsTab === 'installed';
  $('skillsDiscoverTab').classList.toggle('active', !installedTab);
  $('skillsInstalledTab').classList.toggle('active', installedTab);
  $('skillsDiscoverTab').setAttribute('aria-selected', String(!installedTab));
  $('skillsInstalledTab').setAttribute('aria-selected', String(installedTab));
  $('skillsRepoControls').hidden = installedTab;

  const items = currentSkillItems();
  const categories = [...new Set(items.map((item) => item.category).filter(Boolean))].sort();
  const categorySelect = $('skillsCategorySelect');
  const selectedCategory = categorySelect.value;
  categorySelect.innerHTML = '<option value="">All categories</option>' + categories
    .map((category) => '<option value="' + escapeHtml(category) + '">' + escapeHtml(category) + '</option>')
    .join('');
  categorySelect.value = categories.includes(selectedCategory) ? selectedCategory : '';

  const query = $('skillsSearchInput').value.trim().toLowerCase();
  const category = categorySelect.value;
  const filtered = items.filter((item) => {
    const text = [item.name, item.description, item.category, item.source, item.license]
      .filter(Boolean).join(' ').toLowerCase();
    return (!query || text.includes(query)) && (!category || item.category === category);
  });
  const list = $('skillsList');
  list.innerHTML = '';
  if (state.skillsLoading) {
    list.innerHTML = '<div class="skills-empty">Loading skills…</div>';
  } else if (state.skillsError) {
    list.innerHTML = '<div class="skills-empty skills-error">' + escapeHtml(state.skillsError) + '</div>';
  } else if (!filtered.length) {
    const emptyText = installedTab ? 'No installed skills match this filter.' : 'Explore a GitHub repository to discover skills.';
    list.innerHTML = '<div class="skills-empty">' + emptyText + '</div>';
  } else {
    list.innerHTML = filtered.map((item) => {
      const name = item.name || 'Unnamed skill';
      const installed = installedTab || item.installed;
      const enabled = item.enabled !== false;
      const available = item.available !== false;
      const userInvocable = item.user_invocable !== false;
      const userInvoked = !available && Boolean(item.user_invoked) && userInvocable;
      const usable = available || userInvoked;
      const dependencies = Array.isArray(item.dependencies) ? item.dependencies : [];
      const details = state.skillsViewed[name];
      const source = item.source || item.repository || item.repo_url || state.skillsRepo;
      const license = typeof item.license === 'string'
        ? item.license
        : item.license && (item.license.name || item.license.spdx_id);
      const actions = [];
      if (installedTab || installed) {
        if (usable) {
          if (enabled && userInvocable) {
            actions.push('<button type="button" class="btn-ghost-sm" data-skill-action="use" data-skill-name="' + escapeHtml(name) + '">Use</button>');
          }
          actions.push('<button type="button" class="btn-ghost-sm" data-skill-action="toggle" data-skill-name="' + escapeHtml(name) + '">' + (enabled ? 'Disable' : 'Enable') + '</button>');
        }
        if (item.update_available) actions.push('<button type="button" class="btn-ghost-sm" data-skill-action="update" data-skill-name="' + escapeHtml(name) + '">Update</button>');
        actions.push('<button type="button" class="btn-ghost-sm" data-skill-action="uninstall" data-skill-name="' + escapeHtml(name) + '">Uninstall</button>');
      } else {
        actions.push('<button type="button" class="modal-submit" data-skill-action="install" data-skill-name="' + escapeHtml(name) + '" data-skill-path="' + escapeHtml(item.path || item.skill_path || '') + '" data-skill-repo="' + escapeHtml(item.repository || item.repo_url || state.skillsRepo) + '"' + (usable ? '' : ' disabled') + '>Install</button>');
      }
      if (installed && usable) {
        actions.push('<button type="button" class="btn-ghost-sm" data-skill-action="view" data-skill-name="' + escapeHtml(name) + '">' + (details ? 'Hide instructions' : 'View instructions') + '</button>');
      }
      const dependencyText = dependencies.length ? dependencies.join(', ') : 'None listed';
      const detailsBlock = details
        ? '<div class="skills-details">' +
          '<div class="skills-details-title">Details</div>' +
          '<dl class="skills-meta">' +
          (item.commit ? '<div><dt>Installed commit</dt><dd class="mono">' + escapeHtml(item.commit.slice(0, 12)) + '</dd></div>' : '') +
          (item.installed_at ? '<div><dt>Installed</dt><dd>' + escapeHtml(formatDate(item.installed_at)) + '</dd></div>' : '') +
          (item.last_successful_update ? '<div><dt>Last updated</dt><dd>' + escapeHtml(formatDate(item.last_successful_update)) + '</dd></div>' : '') +
          (item.compatibility ? '<div><dt>Compatibility</dt><dd>' + escapeHtml(typeof item.compatibility === 'string' ? item.compatibility : JSON.stringify(item.compatibility)) + '</dd></div>' : '') +
          (Array.isArray(item.allowed_tools) && item.allowed_tools.length ? '<div><dt>Allowed tools (info only)</dt><dd>' + escapeHtml(item.allowed_tools.join(', ')) + '</dd></div>' : '') +
          '</dl>' +
          (Array.isArray(item.update_history) && item.update_history.length
            ? '<div class="skills-details-title">Update history</div>' +
              '<ul class="skills-history">' + item.update_history.map((entry) =>
                '<li><span class="mono">' + escapeHtml((entry.to || '').slice(0, 12)) + '</span> ' + escapeHtml(formatDate(entry.at)) + (entry.from ? ' <span class="skills-from">from ' + escapeHtml(entry.from.slice(0, 12)) + '</span>' : '') + '</li>'
              ).join('') + '</ul>'
            : '') +
          '<div class="skills-details-title">Instructions</div>' +
          '<pre class="skills-instructions">' + escapeHtml(details.content || '') + '</pre>' +
          (Array.isArray(state.skillsResources[name]) && state.skillsResources[name].length
            ? '<div class="skills-details-title">Supporting resources</div>' +
              '<ul class="skills-resources">' + state.skillsResources[name].map((res) =>
                '<li class="mono">' + escapeHtml(res) + '</li>'
              ).join('') + '</ul>'
            : '') +
          '</div>'
        : '';
      let pillClass = 'disabled';
      let pillText = 'Unavailable';
      if (installed) {
        if (!enabled) {
          pillText = 'Disabled';
        } else if (available) {
          pillClass = 'enabled';
          pillText = 'Enabled';
        } else if (userInvoked) {
          pillClass = 'enabled';
          pillText = 'User-invoked';
        }
      } else if (available) {
        pillText = item.category || 'Available';
      } else if (userInvoked) {
        pillClass = 'enabled';
        pillText = 'User-invoked';
      }
      return '<article class="skills-card">' +
        '<div class="skills-card-top"><div><h2>' + escapeHtml(name) + '</h2>' +
        '<p>' + escapeHtml(item.description || 'No description provided.') + '</p></div>' +
        '<span class="skills-state-pill ' + pillClass + '">' + escapeHtml(pillText) + '</span></div>' +
        (item.reason ? '<p class="skills-unavailable">' + escapeHtml(item.reason) + '</p>' : '') +
        '<dl class="skills-meta">' +
        '<div><dt>Source</dt><dd>' + escapeHtml(source) + '</dd></div>' +
        '<div><dt>License</dt><dd>' + escapeHtml(license || 'Not specified') + '</dd></div>' +
        '<div><dt>Dependencies</dt><dd>' + escapeHtml(dependencyText) + '</dd></div>' +
        (installed ? '<div><dt>Version</dt><dd class="mono">' + escapeHtml((item.commit || '').slice(0, 12)) + '</dd></div>' : '') +
        '</dl><div class="skills-card-actions">' + actions.join('') + '</div>' + detailsBlock + '</article>';
    }).join('');
  }

  const status = $('skillsStatus');
  const managerStatus = state.skillsStatus;
  const statusParts = [];
  if (managerStatus && managerStatus.syncing) statusParts.push('Updating default skills in the background…');
  if (managerStatus && managerStatus.updater_error) statusParts.push(managerStatus.updater_error);
  status.classList.toggle('skills-status-error', Boolean(managerStatus && managerStatus.updater_error));
  if (managerStatus && managerStatus.last_sync) statusParts.push('Last sync: ' + formatDate(managerStatus.last_sync));
  const unavailableDefaults = managerStatus && Array.isArray(managerStatus.defaults)
    ? managerStatus.defaults.filter((item) => (
      item.available === false && item.user_invoked !== true && item.user_invocable !== true
    ))
    : [];
  unavailableDefaults.slice(0, 3).forEach((item) => {
    statusParts.push((item.skill_path || item.name || 'Default skill') + ': ' + (item.reason || 'unavailable'));
  });
  if (unavailableDefaults.length > 3) {
    statusParts.push('and ' + (unavailableDefaults.length - 3) + ' more unavailable defaults');
  }
  status.textContent = statusParts.join(' · ');
}

function renderSkillSlashItems() {
  if (!slashMenu) return;
  slashMenu.querySelectorAll('[data-skill-item]').forEach((el) => el.remove());
  const skills = (state.skillsInstalled || [])
    .filter((skill) => skill && skill.name && skill.enabled !== false && skill.user_invocable !== false)
    .sort((a, b) => a.name.localeCompare(b.name));
  const frag = document.createDocumentFragment();
  skills.forEach((skill) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'slash-item';
    item.dataset.cmd = '/' + skill.name + ' ';
    item.dataset.skillItem = '1';
    const cmd = document.createElement('span');
    cmd.className = 'slash-cmd';
    cmd.textContent = '/' + skill.name;
    const desc = document.createElement('span');
    desc.className = 'slash-desc';
    desc.textContent = skill.description || 'Installed skill';
    item.append(cmd, desc);
    frag.appendChild(item);
  });
  slashMenu.appendChild(frag);
}

async function loadSkillsState() {
  if (!BRIDGE) return;
  state.skillsLoading = true;
  state.skillsError = '';
  renderSkills();
  try {
    const result = await BRIDGE.skills_state();
    state.skillsInstalled = result.installed || [];
    state.skillsStatus = result.status || {};
  } catch (err) {
    state.skillsError = 'Could not load installed skills: ' + err.message;
  } finally {
    state.skillsLoading = false;
    renderSkills();
    renderSkillSlashItems();
  }
}

async function discoverSkills(repository) {
  if (!BRIDGE) return;
  state.skillsRepo = repository || $('skillsRepoInput').value.trim();
  $('skillsRepoInput').value = state.skillsRepo;
  state.skillsLoading = true;
  state.skillsError = '';
  state.skillsCatalog = [];
  renderSkills();
  try {
    const result = await BRIDGE.skills_discover(state.skillsRepo);
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Repository discovery failed.');
    const installedByName = new Map(state.skillsInstalled.map((item) => [item.name, item]));
    state.skillsCatalog = (result.skills || []).map((item) => {
      const installed = installedByName.get(item.name);
      return installed ? {
        ...item,
        installed: true,
        enabled: installed.enabled,
        available: installed.available,
        user_invoked: installed.user_invoked,
        user_invocable: installed.user_invocable,
        reason: installed.reason,
        update_available: installed.update_available,
      } : item;
    });
  } catch (err) {
    state.skillsError = 'Could not discover skills: ' + err.message;
  } finally {
    state.skillsLoading = false;
    renderSkills();
  }
}

async function runSkillAction(action, button) {
  const name = button.dataset.skillName;
  const repo = button.dataset.skillRepo;
  const path = button.dataset.skillPath;
  if (action === 'use') {
    setAppView('chat');
    const existing = promptInput.value.trim();
    promptInput.value = '/' + name + (existing ? ' ' + existing : ' ');
    slashMenu.classList.remove('open');
    autoResize();
    updateSendButton();
    promptInput.focus();
    promptInput.setSelectionRange(promptInput.value.length, promptInput.value.length);
    return;
  }
  button.disabled = true;
  state.skillsError = '';
  try {
    let result;
    if (action === 'install') result = await BRIDGE.skills_install(repo, path, name);
    else if (action === 'toggle') result = await BRIDGE.skills_enable(name, state.skillsInstalled.find((item) => item.name === name)?.enabled === false);
    else if (action === 'uninstall') result = await BRIDGE.skills_uninstall(name);
    else if (action === 'update') result = await BRIDGE.skills_update(name);
    else if (action === 'view') {
      if (state.skillsViewed[name]) {
        delete state.skillsViewed[name];
        delete state.skillsResources[name];
      } else {
        result = await BRIDGE.skills_view(name);
        if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Could not load skill instructions.');
        state.skillsViewed[name] = result.skill;
        try {
          const resources = await BRIDGE.skills_resources(name);
          state.skillsResources[name] = (resources && resources.ok) ? (resources.resources || []) : [];
        } catch (err) {
          state.skillsResources[name] = [];
        }
      }
      renderSkills();
      return;
    }
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Skill action failed.');
    await loadSkillsState();
    if (action === 'install' && state.skillsTab === 'discover') {
      state.skillsCatalog = state.skillsCatalog.map((item) => item.name === name ? { ...item, installed: true, enabled: true } : item);
    }
    const messages = { install: 'Installed ', toggle: 'Updated settings for ', uninstall: 'Uninstalled ', update: 'Updated ' };
    showToast((messages[action] || 'Changed ') + name);
  } catch (err) {
    state.skillsError = 'Could not ' + action + ' ' + name + ': ' + err.message;
  } finally {
    renderSkills();
    button.disabled = false;
  }
}

async function checkSkillUpdates() {
  state.skillsLoading = true;
  state.skillsError = '';
  renderSkills();
  try {
    const result = await BRIDGE.skills_check_updates();
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Update check failed.');
    state.skillsInstalled = result.updates || state.skillsInstalled;
    state.skillsTab = 'installed';
    await loadSkillsState();
  } catch (err) {
    state.skillsError = 'Could not check for updates: ' + err.message;
  } finally {
    state.skillsLoading = false;
    renderSkills();
  }
}

async function updateAllSkills() {
  state.skillsLoading = true;
  state.skillsError = '';
  renderSkills();
  try {
    const result = await BRIDGE.skills_update_all();
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Update all failed.');
    await loadSkillsState();
    showToast('Skill updates finished');
  } catch (err) {
    state.skillsError = 'Could not update skills: ' + err.message;
  } finally {
    state.skillsLoading = false;
    renderSkills();
  }
}

// ---------- subagents ----------

function subagentStatusClass(status) {
  const map = { completed: 'enabled', running: 'running', pending: 'pending', failed: 'failed', cancelled: 'disabled' };
  return map[status] || 'disabled';
}

function subagentStatusLabel(status) {
  return { completed: 'Completed', running: 'Running', pending: 'Pending', failed: 'Failed', cancelled: 'Cancelled' }[status] || status;
}

function renderSubagents() {
  const tasksTab = state.subagentsTab === 'tasks';
  $('subagentsTasksTab').classList.toggle('active', tasksTab);
  $('subagentsModelsTab').classList.toggle('active', !tasksTab);
  $('subagentsTasksTab').setAttribute('aria-selected', String(tasksTab));
  $('subagentsModelsTab').setAttribute('aria-selected', String(!tasksTab));

  const body = $('subagentsBody');
  const status = $('subagentsStatus');
  const statusParts = [];
  if (state.subagentsUsage) {
    statusParts.push(state.subagentsUsage.running + ' running · ' +
      state.subagentsUsage.completed + ' completed · ' +
      state.subagentsUsage.failed + ' failed');
    statusParts.push(state.subagentsUsage.input_tokens + ' in · ' + state.subagentsUsage.output_tokens + ' out tokens');
  }
  status.classList.toggle('skills-status-error', Boolean(state.subagentsError));
  if (state.subagentsError) statusParts.push(state.subagentsError);
  status.textContent = statusParts.join(' · ');

  body.innerHTML = '';
  if (state.subagentsLoading) {
    body.innerHTML = '<div class="skills-empty">Loading subagents…</div>';
    return;
  }
  if (tasksTab) {
    renderSubagentTasks(body);
  } else {
    renderSubagentModels(body);
  }
}

function renderSubagentTasks(body) {
  const items = state.subagents || [];
  if (!items.length) {
    body.innerHTML = '<div class="skills-empty">No subagent tasks yet. The agent delegates work with the <span class="mono">delegate_task</span> tool.</div>';
    return;
  }
  const wrap = document.createElement('div');
  wrap.className = 'skills-list';
  items.slice().reverse().forEach((sub) => {
    const card = document.createElement('article');
    card.className = 'skills-card';
    const status = sub.status || 'pending';
    const statusCls = subagentStatusClass(status);
    const usage = sub.usage || {};
    const expanded = state.subagentsExpanded.has(sub.subagent_id);
    const reportHtml = sub.result
      ? '<div class="skills-details-title">Report</div><pre class="skills-instructions">' + escapeHtml(sub.result) + '</pre>'
      : '';
    const expandedHtml = expanded
      ? '<div class="skills-details">' +
        '<div class="skills-details-title">Execution history</div>' +
        '<dl class="skills-meta">' +
        '<div><dt>Started</dt><dd>' + escapeHtml(formatDate(sub.started_at) || '—') + '</dd></div>' +
        '<div><dt>Finished</dt><dd>' + escapeHtml(formatDate(sub.finished_at) || '—') + '</dd></div>' +
        '<div><dt>Steps</dt><dd>' + escapeHtml(String(sub.step_count || 0)) + '</dd></div>' +
        '<div><dt>Input tokens</dt><dd>' + escapeHtml(String(usage.prompt_tokens || 0)) + '</dd></div>' +
        '<div><dt>Output tokens</dt><dd>' + escapeHtml(String(usage.completion_tokens || 0)) + '</dd></div>' +
        (sub.context ? '<div><dt>Context</dt><dd>' + escapeHtml(sub.context.slice(0, 300)) + '</dd></div>' : '') +
        '</dl>' +
        (sub.findings && sub.findings.length ? '<div class="skills-details-title">Findings</div><ul class="skills-resources">' + sub.findings.map((f) => '<li class="mono">' + escapeHtml(f) + '</li>').join('') + '</ul>' : '') +
        (sub.recommendations && sub.recommendations.length ? '<div class="skills-details-title">Recommendations</div><ul class="skills-resources">' + sub.recommendations.map((r) => '<li class="mono">' + escapeHtml(r) + '</li>').join('') + '</ul>' : '') +
        (sub.limitations && sub.limitations.length ? '<div class="skills-details-title">Limitations</div><ul class="skills-resources">' + sub.limitations.map((l) => '<li class="mono">' + escapeHtml(l) + '</li>').join('') + '</ul>' : '') +
        '</div>' + reportHtml
      : reportHtml;
    card.innerHTML =
      '<div class="skills-card-top"><div><h2>' + escapeHtml(sub.subagent_id ? sub.subagent_id.slice(0, 12) : 'subagent') + '</h2>' +
      '<p>' + escapeHtml(sub.task || 'No task') + '</p></div>' +
      '<span class="skills-state-pill ' + statusCls + '">' + escapeHtml(subagentStatusLabel(status)) + '</span></div>' +
      '<dl class="skills-meta">' +
      '<div><dt>Model</dt><dd class="mono">' + escapeHtml(sub.actual_model || sub.requested_model || '—') + '</dd></div>' +
      '<div><dt>Reasoning</dt><dd>' + escapeHtml(sub.actual_reasoning || sub.reasoning || '—') + '</dd></div>' +
      '<div><dt>Steps</dt><dd>' + escapeHtml(String(sub.step_count || 0)) + '</dd></div>' +
      '<div><dt>Tokens</dt><dd>' + escapeHtml(String((usage.prompt_tokens || 0) + (usage.completion_tokens || 0))) + '</dd></div>' +
      '<div><dt>Tools</dt><dd>' + escapeHtml((sub.tools || []).join(', ') || 'read-only') + '</dd></div>' +
      '</dl>' +
      (sub.errors && sub.errors.length ? '<p class="skills-unavailable">' + escapeHtml(sub.errors.join('; ')) + '</p>' : '') +
      expandedHtml +
      '<div class="skills-card-actions">' +
      (status === 'running' || status === 'pending'
        ? '<button type="button" class="btn-ghost-sm" data-subagent-cancel="' + escapeHtml(sub.subagent_id) + '">Cancel</button>'
        : '') +
      '<button type="button" class="btn-ghost-sm" data-subagent-report="' + escapeHtml(sub.subagent_id) + '">' + (expanded ? 'Hide report' : 'View report') + '</button>' +
      '</div>';
    wrap.appendChild(card);
  });
  body.appendChild(wrap);
}

function renderSubagentModels(body) {
  const config = state.subagentsConfig || {};
  const models = state.subagentsModels || [];
  const wrap = document.createElement('div');
  wrap.className = 'skills-list';

  const defaultsCard = document.createElement('article');
  defaultsCard.className = 'skills-card';
  defaultsCard.innerHTML =
    '<div class="skills-card-top"><div><h2>Delegation defaults</h2><p>Model selection, reasoning, and delegation policy.</p></div></div>' +
    '<dl class="skills-meta">' +
    '<div><dt>Default model</dt><dd>' + escapeHtml(config.default_model || 'Main agent model (auto)') + '</dd></div>' +
    '<div><dt>Default reasoning</dt><dd>' + escapeHtml(config.default_reasoning || 'medium') + '</dd></div>' +
    '<div><dt>Fallback model</dt><dd>' + escapeHtml(config.fallback_model || 'None (first enabled)') + '</dd></div>' +
    '<div><dt>Max concurrent</dt><dd>' + escapeHtml(String(config.max_concurrent || 3)) + '</dd></div>' +
    '<div><dt>Max duration</dt><dd>' + escapeHtml(String(config.max_duration || 600)) + 's</dd></div>' +
    '<div><dt>Tool execution</dt><dd>' + (config.allow_tool_execution ? 'Allowed (write tools granted explicitly)' : 'Read-only only') + '</dd></div>' +
    '<div><dt>Parallel</dt><dd>' + (config.allow_parallel ? 'Allowed' : 'Sequential') + '</dd></div>' +
    '<div><dt>Recursive</dt><dd>' + (config.allow_recursive ? 'Allowed' : 'Disabled') + '</dd></div>' +
    '</dl>' +
    '<div class="skills-card-actions"><button type="button" class="btn-ghost-sm" data-subagent-edit-defaults>Edit defaults</button></div>';
  wrap.appendChild(defaultsCard);

  models.forEach((model) => {
    const card = document.createElement('article');
    card.className = 'skills-card';
    const levels = Array.isArray(model.reasoning_levels) ? model.reasoning_levels : [];
    card.innerHTML =
      '<div class="skills-card-top"><div><h2>' + escapeHtml(model.display_name || model.model) + '</h2>' +
      '<p>' + escapeHtml(model.provider || '') + (model.context_window ? ' · ' + model.context_window + ' ctx' : '') + '</p></div>' +
      '<span class="skills-state-pill ' + (model.enabled !== false ? 'enabled' : 'disabled') + '">' + (model.enabled !== false ? 'Enabled' : 'Disabled') + '</span></div>' +
      '<dl class="skills-meta">' +
      '<div><dt>Model</dt><dd class="mono">' + escapeHtml(model.model) + '</dd></div>' +
      '<div><dt>Reasoning</dt><dd>' + (model.reasoning_support ? (levels.join(', ') || 'levels') : 'Not supported') + '</dd></div>' +
      '<div><dt>Max output</dt><dd>' + escapeHtml(model.max_output_tokens ? String(model.max_output_tokens) : 'default') + '</dd></div>' +
      '</dl>' +
      '<div class="skills-card-actions">' +
      '<button type="button" class="btn-ghost-sm" data-subagent-test-model="' + escapeHtml(model.display_name) + '">Test</button>' +
      '<button type="button" class="btn-ghost-sm" data-subagent-edit-model="' + escapeHtml(model.display_name) + '">Edit</button>' +
      '<button type="button" class="btn-ghost-sm" data-subagent-toggle-model="' + escapeHtml(model.display_name) + '">' + (model.enabled !== false ? 'Disable' : 'Enable') + '</button>' +
      '<button type="button" class="btn-ghost-sm danger" data-subagent-remove-model="' + escapeHtml(model.display_name) + '">Remove</button>' +
      '</div>';
    wrap.appendChild(card);
  });

  const addCard = document.createElement('article');
  addCard.className = 'skills-card';
  addCard.innerHTML =
    '<div class="skills-card-top"><div><h2>Add a model</h2><p>Configure a provider and model for subagents.</p></div></div>' +
    '<div class="skills-card-actions"><button type="button" class="modal-submit" data-subagent-add-model>Add model</button></div>';
  wrap.appendChild(addCard);

  body.appendChild(wrap);
}

async function loadSubagentsState() {
  if (!BRIDGE) return;
  state.subagentsLoading = true;
  state.subagentsError = '';
  renderSubagents();
  try {
    const [listResult, configResult] = await Promise.all([
      BRIDGE.subagents_list(),
      BRIDGE.subagents_config(),
    ]);
    if (!listResult || !listResult.ok) throw new Error(listResult && listResult.error ? listResult.error : 'Could not load subagents.');
    state.subagents = (listResult.subagents || []);
    state.subagentsUsage = listResult.usage || null;
    if (configResult && configResult.ok) {
      state.subagentsConfig = configResult.config || {};
      state.subagentsModels = configResult.models || [];
    }
  } catch (err) {
    state.subagentsError = 'Could not load subagents: ' + err.message;
  } finally {
    state.subagentsLoading = false;
    renderSubagents();
  }
}

async function cancelSubagent(id) {
  if (!BRIDGE) return;
  try {
    const result = await BRIDGE.subagents_cancel(id);
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Cancel failed.');
    showToast('Subagent cancelled');
  } catch (err) {
    state.subagentsError = 'Could not cancel subagent: ' + err.message;
  }
  await loadSubagentsState();
}

function showModelForm(existing) {
  const model = existing || { display_name: '', provider: 'cal-ai', model: '', base_url: '', context_window: null, max_output_tokens: null, reasoning_support: false, reasoning_levels: ['low', 'medium', 'high', 'extra_high'], enabled: true };
  const provider = window.prompt('Provider (cal-ai, openai, anthropic, local/ollama, custom):', model.provider || 'cal-ai');
  if (provider === null) return;
  const display = window.prompt('Display name:', model.display_name || '');
  if (display === null) return;
  const mid = window.prompt('Model identifier:', model.model || '');
  if (mid === null) return;
  const base = window.prompt('API base URL (blank = main agent endpoint):', model.base_url || '');
  if (base === null) return;
  const ctx = window.prompt('Context window (optional):', model.context_window ? String(model.context_window) : '');
  if (ctx === null) return;
  const maxOut = window.prompt('Max output tokens (optional):', model.max_output_tokens ? String(model.max_output_tokens) : '');
  if (maxOut === null) return;
  const reasoning = window.confirm('Supports reasoning effort?') ? true : false;
  const entry = {
    display_name: display.trim() || mid.trim(),
    provider: provider.trim(),
    model: mid.trim(),
    base_url: (base || '').trim(),
    context_window: ctx ? parseInt(ctx, 10) || null : null,
    max_output_tokens: maxOut ? parseInt(maxOut, 10) || null : null,
    reasoning_support: reasoning,
    reasoning_levels: reasoning ? ['low', 'medium', 'high', 'extra_high'] : [],
    enabled: model.enabled !== false,
  };
  if (!entry.model || !entry.display_name) { state.subagentsError = 'Model and display name are required.'; renderSubagents(); return; }
  saveSubagentModel(entry);
}

async function saveSubagentModel(entry) {
  if (!BRIDGE) return;
  try {
    const result = await BRIDGE.subagents_add_model(entry);
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Could not save model.');
    showToast('Model saved');
  } catch (err) {
    state.subagentsError = 'Could not save model: ' + err.message;
  }
  await loadSubagentsState();
}

async function toggleSubagentModel(displayName) {
  if (!BRIDGE) return;
  const model = state.subagentsConfig.models.find((m) => m.display_name === displayName);
  try {
    const result = await BRIDGE.subagents_update_model(displayName, { enabled: !(model && model.enabled !== false) });
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Could not toggle model.');
  } catch (err) {
    state.subagentsError = 'Could not toggle model: ' + err.message;
  }
  await loadSubagentsState();
}

async function testSubagentModel(displayName) {
  if (!BRIDGE) return;
  const model = (state.subagentsConfig.models || []).find((m) => m.display_name === displayName);
  if (!model) { state.subagentsError = 'Unknown model: ' + displayName; renderSubagents(); return; }
  showToast('Testing ' + displayName + '…');
  try {
    const result = await BRIDGE.subagents_test_model(model);
    if (result && result.ok) {
      showToast(displayName + ': connected (' + ((result.models || []).length) + ' models)');
    } else {
      state.subagentsError = 'Connection test failed for ' + displayName + ': ' + (result && result.error ? result.error : 'unknown');
      renderSubagents();
    }
  } catch (err) {
    state.subagentsError = 'Connection test failed: ' + err.message;
    renderSubagents();
  }
}

async function removeSubagentModel(displayName) {
  if (!BRIDGE) return;
  if (!window.confirm('Remove model "' + displayName + '"?')) return;
  try {
    const result = await BRIDGE.subagents_remove_model(displayName);
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Could not remove model.');
  } catch (err) {
    state.subagentsError = 'Could not remove model: ' + err.message;
  }
  await loadSubagentsState();
}

function editSubagentDefaults() {
  const config = state.subagentsConfig || {};
  const reasoning = window.prompt('Default reasoning effort (low|medium|high|extra_high):', config.default_reasoning || 'medium');
  if (reasoning === null) return;
  const concurrent = window.prompt('Max concurrent subagents:', String(config.max_concurrent || 3));
  if (concurrent === null) return;
  const duration = window.prompt('Max execution duration (seconds):', String(config.max_duration || 600));
  if (duration === null) return;
  const toolExec = window.confirm('Allow subagent tool execution (write tools)?') ? true : false;
  saveSubagentDefaults({
    default_reasoning: reasoning.trim(),
    max_concurrent: parseInt(concurrent, 10) || 3,
    max_duration: parseInt(duration, 10) || 600,
    allow_tool_execution: toolExec,
  });
}

async function saveSubagentDefaults(patch) {
  if (!BRIDGE) return;
  try {
    const result = await BRIDGE.subagents_update_config(patch);
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Could not save defaults.');
    showToast('Defaults saved');
  } catch (err) {
    state.subagentsError = 'Could not save defaults: ' + err.message;
  }
  await loadSubagentsState();
}

// ---------- subagents bar (above the prompt box) ----------

async function refreshSubagentBar() {
  if (!BRIDGE) return;
  try {
    const result = await BRIDGE.subagents_list();
    if (result && result.ok) {
      state.subagents = result.subagents || [];
      state.subagentsUsage = result.usage || null;
    }
  } catch (err) { /* ignore */ }
  renderSubagentsBar();
}

function renderSubagentsBar() {
  const wrap = $('subagentsBarWrap');
  if (!wrap) return;
  const items = state.subagents || [];
  wrap.hidden = items.length === 0;
  if (!items.length) {
    closeSubagentsPopover();
    return;
  }
  const running = items.filter((sub) => sub.status === 'running' || sub.status === 'pending').length;
  $('subagentsBarLabel').textContent = 'subagents ' + items.length + (running ? ' · ' + running + ' running' : '');
  renderSubagentsPopover();
}

function renderSubagentsPopover() {
  const pop = $('subagentsPopover');
  if (!pop) return;
  pop.innerHTML = '';
  const ctx = (state.contextStats && state.contextStats.last_run) || null;
  if (ctx && ctx.total_estimated_tokens) {
    const summary = document.createElement('div');
    summary.className = 'model-menu-note context-summary';
    summary.textContent = 'Context ~' + ctx.total_estimated_tokens + ' tokens · saved ~' +
      (ctx.tokens_saved_by_deferred_loading || 0) + ' · ' +
      ((ctx.active_resources || []).length) + ' active resources';
    pop.appendChild(summary);
  }
  const items = (state.subagents || []).slice().reverse();
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'model-menu-note';
    empty.textContent = 'No subagents yet';
    pop.appendChild(empty);
    return;
  }
  items.forEach((sub) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'subagent-pop-row';
    row.title = sub.task || '';
    const dot = document.createElement('span');
    dot.className = 'subagent-pop-dot ' + (sub.status || '');
    const id = document.createElement('span');
    id.className = 'subagent-pop-id';
    id.textContent = '#' + String(sub.subagent_id || '').slice(0, 6);
    const line = document.createElement('span');
    line.className = 'subagent-pop-line';
    const output = sub.last_output || sub.summary || sub.task || subagentStatusLabel(sub.status || 'pending');
    line.textContent = output;
    row.append(dot, id, line);
    row.addEventListener('click', () => {
      closeSubagentsPopover();
      openSubagentConversation(sub.subagent_id);
    });
    pop.appendChild(row);
  });
}

function openSubagentsPopover() {
  state.subagentsBarOpen = true;
  renderSubagentsPopover();
  $('subagentsPopover').classList.add('open');
  $('subagentsBar').setAttribute('aria-expanded', 'true');
  refreshSubagentBar();
}

function closeSubagentsPopover() {
  state.subagentsBarOpen = false;
  const pop = $('subagentsPopover');
  if (pop) pop.classList.remove('open');
  const btn = $('subagentsBar');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

async function openSubagentConversation(id) {
  if (!BRIDGE || !id) return;
  let data = null;
  try {
    data = await BRIDGE.subagent_transcript(id);
  } catch (err) {
    showToast('Could not load subagent: ' + err.message);
    return;
  }
  if (!data || !data.ok) {
    showToast((data && data.error) || 'Could not load subagent');
    return;
  }
  state.subagentModalId = id;
  $('subagentModalTitle').textContent = 'Subagent #' + String(id).slice(0, 6) + ' · ' + subagentStatusLabel(data.status || '') + (data.model ? ' · ' + data.model : '');
  const body = $('subagentTranscript');
  body.innerHTML = '';
  const entries = data.transcript || [];
  if (!entries.length) {
    const note = document.createElement('div');
    note.className = 'inspector-note';
    note.textContent = data.report || 'No conversation recorded yet.';
    body.appendChild(note);
  }
  entries.forEach((entry) => {
    const role = entry.role || 'assistant';
    const wrap = document.createElement('div');
    wrap.className = 'subagent-msg ' + role;
    const head = document.createElement('div');
    head.className = 'subagent-msg-role';
    head.textContent = role === 'user' ? 'Main agent → subagent'
      : role === 'assistant' ? 'Subagent'
      : role === 'tool' ? 'Command / tool: ' + (entry.name || 'tool')
      : 'Error';
    wrap.appendChild(head);
    if (role === 'assistant' && entry.thinking && String(entry.thinking).trim()) {
      const think = document.createElement('div');
      think.className = 'subagent-msg-body';
      think.style.cssText = 'color:var(--text-muted);font-style:italic;margin-bottom:6px;';
      think.textContent = entry.thinking;
      wrap.appendChild(think);
    }
    if (Array.isArray(entry.tool_calls) && entry.tool_calls.length) {
      const calls = document.createElement('div');
      calls.className = 'subagent-msg-body';
      calls.style.cssText = 'font-family:var(--mono);font-size:11.5px;color:var(--text-secondary);margin-bottom:6px;';
      calls.textContent = entry.tool_calls.map((c) => '→ ' + c).join('\n');
      wrap.appendChild(calls);
    }
    if (entry.text && String(entry.text).trim()) {
      const text = document.createElement('div');
      text.className = 'subagent-msg-body';
      text.textContent = String(entry.text);
      wrap.appendChild(text);
    }
    body.appendChild(wrap);
  });
  $('subagentModal').classList.add('open');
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

// ---------- uploaded document processing ----------

function uploadStatusLabel(status) {
  const labels = {
    uploading: 'Uploading…',
    queued: 'Queued',
    processing: 'Processing…',
    extracting: 'Extracting text…',
    ocr: 'Running OCR…',
    ready: 'Ready',
    failed: 'Processing failed',
  };
  return labels[status] || status || 'Uploading…';
}

function readyUploadIds() {
  return (state.uploads || [])
    .filter((item) => item.status === 'ready' || item.status === 'failed')
    .map((item) => item.file_id);
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

async function uploadFileFromInput(file) {
  if (!BRIDGE || !file) return;
  const tempId = 'pending-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  state.uploads.unshift({ file_id: tempId, name: file.name, size: file.size, status: 'uploading' });
  renderUploads();
  try {
    const base64 = await readFileAsBase64(file);
    const res = await BRIDGE.upload_file(file.name, base64);
    state.uploads = state.uploads.filter((item) => item.file_id !== tempId);
    if (!res || !res.ok) {
      showToast((res && res.error) || ('Upload failed: ' + file.name));
      renderUploads();
      return;
    }
    const existing = state.uploads.find((item) => item.file_id === res.file.file_id);
    if (existing) Object.assign(existing, res.file);
    else state.uploads.unshift(res.file);
    if (res.file.status === 'failed') showToast('Processing failed: ' + (res.error || res.file.error || res.file.name));
    renderUploads();
  } catch (err) {
    state.uploads = state.uploads.filter((item) => item.file_id !== tempId);
    renderUploads();
    showToast('Upload failed: ' + err.message);
  }
}

function renderUploads() {
  const row = $('uploadsRow');
  if (!row) return;
  row.innerHTML = '';
  const items = (state.uploads || []).filter((item) => item && item.file_id && !String(item.file_id).startsWith('pending-') || item.name);
  if (!items.length) { row.hidden = true; return; }
  row.hidden = false;
  items.forEach((item) => {
    const chip = document.createElement('div');
    const status = item.status || 'uploading';
    chip.className = 'upload-chip status-' + status;
    chip.title = (item.name || 'file') + ' — ' + uploadStatusLabel(status) +
      (item.token_estimate ? ' · ~' + item.token_estimate + ' tokens' : '') +
      (item.delivery ? ' · ' + item.delivery : '');
    const label = document.createElement('span');
    label.className = 'upload-chip-name';
    label.textContent = (item.name || 'file') + ' · ' + uploadStatusLabel(status);
    chip.appendChild(label);
    const addBtn = (text, title, handler, cls) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'upload-chip-btn' + (cls ? ' ' + cls : '');
      btn.textContent = text;
      btn.title = title;
      btn.addEventListener('click', handler);
      chip.appendChild(btn);
    };
    if (status === 'ready') {
      addBtn('View', 'View extracted Markdown', () => openExtractedView(item.file_id, 'md'));
      addBtn('TXT', 'View extracted plain text', () => openExtractedView(item.file_id, 'txt'));
      addBtn('Save', 'Download extracted Markdown', () => downloadExtracted(item.file_id, 'md'));
    }
    if (status === 'failed') {
      addBtn('Retry', 'Retry extraction', () => retryUpload(item.file_id));
    }
    if (item.original_path || item.extracted_md) {
      addBtn('Original', 'Open original file', () => openUploadFile(item.file_id, 'original'));
    }
    addBtn('×', 'Remove from message', () => {
      state.uploads = state.uploads.filter((entry) => entry.file_id !== item.file_id);
      if (BRIDGE && typeof BRIDGE.file_detach === 'function') BRIDGE.file_detach(item.file_id).catch(() => {});
      renderUploads();
      updateSendButton();
    }, 'upload-chip-remove');
    row.appendChild(chip);
  });
  updateSendButton();
}

async function retryUpload(fileId) {
  if (!BRIDGE || typeof BRIDGE.retry_file !== 'function') return;
  const res = await BRIDGE.retry_file(fileId);
  if (!res || !res.ok) showToast((res && res.error) || 'Retry failed');
  else if (res.file) {
    const index = state.uploads.findIndex((item) => item.file_id === fileId);
    if (index >= 0) state.uploads[index] = res.file;
    renderUploads();
  }
}

async function openUploadFile(fileId, which) {
  if (!BRIDGE || typeof BRIDGE.file_open !== 'function') return;
  const res = await BRIDGE.file_open(fileId, which || 'original');
  if (!res || !res.ok) showToast((res && res.error) || 'Could not open file');
}

async function openExtractedView(fileId, format) {
  if (!BRIDGE || typeof BRIDGE.file_extracted !== 'function') return;
  const res = await BRIDGE.file_extracted(fileId, format || 'md');
  if (!res || !res.ok) { showToast((res && res.error) || 'Extracted content is not available'); return; }
  state.uploadModalFileId = fileId;
  state.uploadModalFormat = res.format || format || 'md';
  $('uploadModalTitle').textContent = (res.filename || 'Extracted document') + (res.format === 'md' ? ' · Markdown' : ' · Plain text');
  $('uploadModalContent').textContent = res.content || '';
  $('uploadModal').classList.add('open');
}

async function downloadExtracted(fileId, format) {
  if (!BRIDGE || typeof BRIDGE.file_download !== 'function') return;
  const res = await BRIDGE.file_download(fileId, format || 'md');
  if (!res || !res.ok) { showToast((res && res.error) || 'Download failed'); return; }
  const blob = new Blob([res.content || ''], { type: res.mime_type || 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = res.filename || 'extracted.md';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function syncFileSettingsControls() {
  const config = state.fileConfig || {};
  const auto = $('settingsAutoExtractSwitch');
  const ocr = $('settingsOcrSwitch');
  if (auto) auto.classList.toggle('on', config.auto_extract !== false);
  if (ocr) ocr.classList.toggle('on', config.ocr_enabled !== false);
  const threshold = $('settingsDirectThreshold');
  if (threshold && document.activeElement !== threshold) threshold.value = config.max_direct_context_tokens || 6000;
  const maxUpload = $('settingsMaxUploadMb');
  if (maxUpload && document.activeElement !== maxUpload) maxUpload.value = Math.round((config.max_upload_bytes || 52428800) / (1024 * 1024));
}

function saveFileSettings(patch) {
  state.fileConfig = Object.assign({}, state.fileConfig || {}, patch);
  syncFileSettingsControls();
  if (BRIDGE) {
    BRIDGE.save_settings({ file_processing: state.fileConfig }).then((result) => {
      if (result && result.file_processing) state.fileConfig = result.file_processing;
    }).catch((err) => showToast('Could not save document settings: ' + err.message));
  }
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
    sendBtn.disabled = !promptInput.value.trim() && state.attachments.length === 0 && readyUploadIds().length === 0;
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

function insertSlashCommand(cmd) {
  const value = promptInput.value || '';
  const pos = typeof promptInput.selectionStart === 'number' ? promptInput.selectionStart : value.length;
  const before = value.slice(0, pos);
  const after = value.slice(pos);
  const match = before.match(/(^|\s)(\/[^\s]*)$/);
  let next;
  let cursor;
  if (match) {
    const start = before.length - match[2].length;
    const prefix = before.slice(0, start);
    next = prefix + cmd + after;
    cursor = prefix.length + cmd.length;
  } else {
    const sep = value && !/\s$/.test(value) ? ' ' : '';
    next = before + sep + cmd + after;
    cursor = (before + sep + cmd).length;
  }
  promptInput.value = next;
  autoResize();
  updateSendButton();
  promptInput.focus();
  try { promptInput.setSelectionRange(cursor, cursor); } catch (err) { /* ignore */ }
  slashMenu.classList.remove('open');
}

function updateSlashMenu() {
  const value = promptInput.value || '';
  const pos = typeof promptInput.selectionStart === 'number' ? promptInput.selectionStart : value.length;
  const before = value.slice(0, pos);
  const match = before.match(/(^|\s)(\/[^\s]*)$/);
  if (!match) {
    slashMenu.classList.remove('open');
    return;
  }
  const query = match[2].toLowerCase();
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
  closeApprovalMenu();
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

async function stopGeneration(options) {
  if (!state.isGenerating) return;
  try { await BRIDGE.stop(); } catch (err) { /* ignore */ }
  finalizeStreaming();
  setGenerating(false);
  renderWorkspace();
  renderStatus();
  if (!(options && options.silent)) showToast('Stopped');
  if (!(options && options.skipQueue)) flushQueue();
}

function composerPayload(text) {
  const attached = state.attachments.length
    ? '\n\n[Attached files: ' + state.attachments.map((f) => '@' + f).join(', ') + ']'
    : '';
  return (text || 'Look at the attached files.') + attached;
}

function renderQueue() {
  const row = $('queueRow');
  if (!row) return;
  row.innerHTML = '';
  row.classList.toggle('has-items', state.queue.length > 0);
  state.queue.forEach((item, index) => {
    const chip = document.createElement('div');
    chip.className = 'queue-chip';
    const label = document.createElement('span');
    label.className = 'queue-chip-text';
    label.textContent = 'queued: ' + (item.text || '(attachments)');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Remove queued message');
    remove.addEventListener('click', () => {
      state.queue.splice(index, 1);
      renderQueue();
    });
    chip.append(label, remove);
    row.appendChild(chip);
  });
}

function enqueueComposer() {
  const text = promptInput.value.trim();
  if (!text && state.attachments.length === 0) return;
  state.queue.push({ text, attachments: state.attachments.slice() });
  clearComposer();
  renderQueue();
  showToast('Queued (' + state.queue.length + ')');
}

async function steerComposer() {
  const text = promptInput.value.trim();
  if (!text && state.attachments.length === 0) return;
  if (!BRIDGE) return;
  const payload = composerPayload(text);
  let res = null;
  try {
    res = await BRIDGE.steer_message(payload);
  } catch (err) {
    res = { ok: false, error: err.message };
  }
  if (res && res.ok) {
    clearComposer();
    showToast('Steering the running model');
    return;
  }
  showToast((res && res.error) || 'Could not steer');
}

async function stopAndSend() {
  const text = promptInput.value.trim();
  const attachments = state.attachments.slice();
  if (!text && attachments.length === 0) { stopGeneration(); return; }
  await stopGeneration({ silent: true, skipQueue: true });
  await sendMessage({ text, attachments });
}

let flushingQueue = false;
async function flushQueue() {
  if (flushingQueue || state.isGenerating) return;
  if (!state.queue.length) return;
  flushingQueue = true;
  try {
    const next = state.queue.shift();
    renderQueue();
    await sendMessage({ text: next.text, attachments: next.attachments || [], fromQueue: true });
  } finally {
    flushingQueue = false;
  }
}

async function sendMessage(options) {
  options = options || {};
  const fromQueue = !!options.fromQueue;
  if (state.isGenerating) {
    if (!fromQueue) stopGeneration();
    return;
  }
  let text = options.text != null ? String(options.text).trim() : promptInput.value.trim();
  let attachmentPool = options.attachments || state.attachments;
  if (!text && attachmentPool.length === 0 && readyUploadIds().length === 0) return;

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
  const uploadIds = (state.uploads || [])
    .filter((item) => item.status === 'ready' || item.status === 'failed')
    .map((item) => item.file_id);
  const attached = attachmentPool.length
    ? '\n\n[Attached files: ' + attachmentPool.map((f) => '@' + f).join(', ') + ']'
    : '';
  const uploadNote = uploadIds.length
    ? '\n\n[Uploaded files: ' + (state.uploads || []).filter((item) => uploadIds.includes(item.file_id)).map((item) => item.name).join(', ') + ']'
    : '';
  const payload = (text || 'Look at the attached files.') + attached + uploadNote;
  const savedAttachments = attachmentPool.slice();
  if (!fromQueue) clearComposer();

  setGenerating(true);
  const restoreComposer = () => {
    if (fromQueue) {
      state.queue.unshift({ text, attachments: savedAttachments });
      renderQueue();
      return;
    }
    if (promptInput.value.trim()) return;
    promptInput.value = text;
    autoResize();
    state.attachments = savedAttachments;
    renderAttachments();
  };
  try {
    const res = await BRIDGE.send_message(payload, uploadIds);
    if (!res || !res.ok) {
      setGenerating(false);
      restoreComposer();
      showToast((res && res.error) || 'Failed to send message');
      return;
    }
    if (res.session) state.activeSessionId = res.session;
    refreshSessions();
    renderSessions();
    refreshSubagentBar();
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

  if (type === 'file_status') {
    const record = event.file || {};
    const fileId = event.file_id || record.file_id;
    const existing = (state.uploads || []).find((item) => item.file_id === fileId);
    if (existing && record.file_id) {
      const index = state.uploads.indexOf(existing);
      state.uploads[index] = record;
    } else if (record.file_id) {
      state.uploads.unshift(record);
    }
    renderUploads();
    if (event.status === 'ready') showToast('Extracted: ' + (record.name || 'file'));
    if (event.status === 'failed') showToast('Extraction failed: ' + (record.name || 'file') + (event.detail ? ' — ' + event.detail : ''));
    return;
  }
  if (type === 'run_started') {
    state.resumableRunId = null;
    renderResumeBanner();
    if (!state.isGenerating) setGenerating(true);
    setRunStatus('running');
    return;
  }
  if (type === 'run_status') {
    const status = event.status || 'running';
    setRunStatus(status, event.continuing ? 'continuing' : '');
    const active = ['queued', 'running', 'waiting_for_model', 'executing_tools', 'recovering'].includes(status);
    if (active && !state.isGenerating) setGenerating(true);
    if (status === 'completed' || status === 'failed' || status === 'cancelled') {
      if (state.isGenerating) setGenerating(false);
    }
    return;
  }
  if (type === 'recovering') {
    setRunStatus('recovering', event.reason || '');
    showToast(event.temporary === false ? 'Provider error' : 'Recovering from a temporary error…');
    return;
  }
  if (type === 'continuation') {
    setRunStatus('running', 'continuing');
    return;
  }
  if (type === 'provider_switched') {
    showToast(event.message || 'Switched to fallback provider');
    return;
  }
  if (type === 'limit_reached') {
    if (event.resumable && event.run_id) {
      state.resumableRunId = event.run_id;
      renderResumeBanner();
    }
    if (event.message) showToast(event.message);
    return;
  }
  if (type === 'user_message') {
    if (!state.isGenerating) setGenerating(true);
    setRunStatus('running');
    pushMessage({ role: 'user', text: event.text || '' });
    renderWorkspace(true);
    return;
  }
  if (type === 'content') {
    const msg = ensureStreaming();
    if (msg.thinkingActive) {
      finishThinking(msg);
      msg.text = (msg.text || '') + (event.delta || '');
      renderWorkspace(isNearBottom());
      return;
    }
    msg.text = (msg.text || '') + (event.delta || '');
    updateStreamingNode(msg);
    return;
  }
  if (type === 'thinking_start') {
    const msg = ensureStreaming();
    msg.thinkingActive = true;
    if (!msg.thinkingStart) msg.thinkingStart = Date.now();
    markWork(msg);
    renderWorkspace();
    return;
  }
  if (type === 'thinking') {
    const msg = ensureStreaming();
    if (!msg.thinkingActive) {
      msg.thinkingActive = true;
      msg.thinkingStart = Date.now();
    }
    markWork(msg);
    msg.thinking = (msg.thinking || '') + (event.delta || '');
    if (!messagesEl.querySelector('.thinking-block[data-live="1"]')) renderWorkspace();
    else updateStreamingNode(msg);
    return;
  }
  if (type === 'tool_call_line') {
    const tool = ensureTool(event.call || {});
    markWork(findMsgOfTool(tool.id));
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
        msg = pushMessage({ role: 'assistant', text: '', tools: [], streaming: false, thinking: '', thinkingActive: false });
      }
    }
    if (event.content) msg.text = event.content;
    if (event.thinking) msg.thinking = event.thinking;
    finishThinking(msg);
    if (msg.workStart && !msg.workEnd) msg.workEnd = Date.now();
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
    tool.endedAt = Date.now();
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
  if (type === 'subagent_event') {
    // Lightweight: refresh the Subagents page and bar, but debounce.
    clearTimeout(window.__subagentRefreshTimer);
    window.__subagentRefreshTimer = setTimeout(() => {
      refreshSubagentBar();
      if (state.appView === 'subagents') loadSubagentsState();
      if (state.subagentModalId && $('subagentModal').classList.contains('open')) {
        // Keep an open subagent conversation fresh.
        openSubagentConversation(state.subagentModalId);
      }
    }, 400);
    return;
  }
  if (type === 'subagent_done') {
    refreshSubagentBar();
    if (state.appView === 'subagents') loadSubagentsState();
    return;
  }
  if (type === 'loop_stopped') {
    finalizeStreaming();
    pushMessage({ role: 'notice', text: event.message || 'Stopped: the model repeated itself.' });
    setGenerating(false);
    renderWorkspace(true);
    renderStatus();
    showToast('Stopped repeating action');
    return;
  }
  if (type === 'max_steps') {
    finalizeStreaming();
    setGenerating(false);
    renderWorkspace();
    renderStatus();
    showToast('Stopped after the step limit. Send a message to continue.');
    flushQueue();
    return;
  }
  if (type === 'error') {
    finalizeStreaming();
    pushMessage({ role: 'error', text: event.message || 'Unknown error' });
    setGenerating(false);
    setRunStatus('failed');
    renderWorkspace(true);
    renderStatus();
    showToast('Error: ' + (event.message || 'request failed'));
    flushQueue();
    return;
  }
  if (type === 'done') {
    finalizeStreaming();
    setGenerating(false);
    if (event.status) setRunStatus(event.status);
    else if (state.runStatus === 'idle') setRunStatus('idle');
    renderWorkspace();
    renderStatus();
    refreshSessions();
    refreshSubagentBar();
    if (state.inspectorTab === 'diff') loadDiff();
    refreshContextStats();
    flushQueue();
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
  state.autoUpdateSkills = data.auto_update_skills !== false;
  state.autoInvokeSkills = data.auto_invoke_skills !== false;
  state.onboardingDone = !!data.onboarding_done;
  state.model = data.model || '';
  state.models = data.models || [];
  state.workspaces = data.workspaces || [];
  state.workspaceId = data.current_workspace_id || '';
  state.workspaceName = data.workspace_name || '';
  state.conversationMode = data.conversation_mode || (state.workspaceId ? 'project' : 'general');
  state.projectPath = data.project_folder || '';
  state.uploads = data.uploaded_files || [];
  state.fileConfig = data.file_processing || state.fileConfig || {};
  state.contextStats = data.context_stats || state.contextStats || {};
  renderUploads();
  syncFileSettingsControls();
  state.sessions = data.sessions || [];
  state.activeSessionId = data.current_session || null;
  state.messages = [];
  state.streamingMsg = null;
  state.files = [];
  state.diff = null;
  state.sessionTokens = 0;

  refreshSubagentBar();
  applyTheme(data.theme || 'ember');
  applyTitlebar(data.titlebar !== false);
  updateProjectUI();
  renderAll();
  renderAttachments();
  $('settingsAutoSkillsSwitch').classList.toggle('on', state.autoUpdateSkills);
  const autoInvokeSwitch = $('settingsAutoInvokeSkillsSwitch');
  if (autoInvokeSwitch) autoInvokeSwitch.classList.toggle('on', state.autoInvokeSkills);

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
  if (Array.isArray(data.interrupted_runs) && data.interrupted_runs.length && !state.isGenerating) {
    const run = data.interrupted_runs[0];
    state.resumableRunId = run.run_id;
    renderResumeBanner();
    pushMessage({ role: 'notice', text: 'An unfinished run was interrupted. Open the Resume prompt below the chat to continue it.' });
    renderWorkspace(true);
  }
}

async function openSession(sid) {
  if (!sid) return;
  setAppView('chat');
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
    state.openToolGroups = new Set();
    state.openThinking = new Set();
    state.openWork = new Set();
    if (data.session) {
      if (data.session.mode === 'Act' || data.session.mode === 'Plan') {
        state.mode = data.session.mode === 'Act' ? 'Build' : 'Plan';
      }
      if (data.session.model) state.model = data.session.model;
      state.workspaceId = data.session.workspace_id || '';
      state.workspaceName = data.session.workspace_name || '';
      state.projectPath = data.session.workspace_id
        ? (data.session.workspace_root || data.session.project_folder || '')
        : '';
      state.conversationMode = state.workspaceId ? 'project' : 'general';
      state.gitBranch = '';
      state.files = [];
      state.diff = null;
      if (state.projectPath) {
        try { state.gitBranch = (await BRIDGE.get_git_branch()) || ''; } catch (err) { state.gitBranch = ''; }
      }
      updateProjectUI();
      if (state.projectPath) {
        refreshFiles();
        if (state.inspectorTab === 'diff') loadDiff();
      }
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

function applyWorkspaceState(res) {
  state.workspaceId = (res && res.workspace_id) || '';
  state.projectPath = (res && res.project_folder) || '';
  state.workspaceName = (res && res.workspace && res.workspace.name) || '';
  state.conversationMode = (res && res.conversation_mode) || (state.workspaceId ? 'project' : 'general');
  state.gitBranch = (res && res.branch) || '';
  state.files = [];
  state.diff = null;
  updateProjectUI();
}

function renderWorkspaceModal() {
  if (!$('workspaceModal')) return;
  const current = state.workspaces.find((w) => w.id === state.workspaceId);
  $('workspaceCurrent').textContent = state.workspaceId && state.projectPath
    ? 'This conversation is a project conversation using ' + (state.workspaceName || current?.name || 'workspace') + ' · ' + state.projectPath
    : 'This conversation is general. No workspace is attached.';
  $('workspaceDetachBtn').style.display = state.workspaceId ? 'inline-flex' : 'none';
  const list = $('workspaceList');
  list.innerHTML = '';
  if (!state.workspaces.length) {
    const empty = document.createElement('div');
    empty.className = 'inspector-note';
    empty.textContent = 'No workspaces yet. Add a folder below to create or link one.';
    list.appendChild(empty);
  }
  for (const workspace of state.workspaces) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'workspace-item' + (workspace.id === state.workspaceId ? ' active' : '');
    const name = document.createElement('span');
    name.className = 'workspace-item-name';
    name.textContent = workspace.name || basename(workspace.root_path || '') || 'Workspace';
    const path = document.createElement('span');
    path.className = 'workspace-item-path' + (workspace.exists === false ? ' workspace-item-missing' : '');
    path.textContent = workspace.root_path + (workspace.exists === false ? ' (folder not found)' : '');
    item.appendChild(name);
    item.appendChild(path);
    item.addEventListener('click', () => attachWorkspace(workspace.id));
    list.appendChild(item);
  }
  $('workspaceError').textContent = '';
}

async function refreshWorkspaces() {
  if (!BRIDGE || typeof BRIDGE.workspaces_list !== 'function') return;
  try {
    const res = await BRIDGE.workspaces_list();
    if (res && res.ok) state.workspaces = res.workspaces || [];
  } catch (err) { /* ignore */ }
}

async function openWorkspaceModal() {
  await refreshWorkspaces();
  renderWorkspaceModal();
  $('workspaceModal').classList.add('open');
}

async function attachWorkspace(workspaceId) {
  if (!BRIDGE || typeof BRIDGE.set_workspace !== 'function') return;
  try {
    const res = await BRIDGE.set_workspace(workspaceId);
    if (!res || !res.ok) {
      $('workspaceError').textContent = (res && res.error) || 'Could not change workspace.';
      return;
    }
    applyWorkspaceState(res);
    state.messages = state.messages || [];
    renderAll();
    if (state.projectPath) {
      refreshFiles();
      if (state.inspectorTab === 'diff') loadDiff();
    }
    $('workspaceModal').classList.remove('open');
    showToast(state.projectPath
      ? 'Workspace attached: ' + (state.workspaceName || basename(state.projectPath))
      : 'General conversation');
  } catch (err) {
    $('workspaceError').textContent = 'Workspace change failed: ' + err.message;
  }
}

async function chooseFolder() {
  await openWorkspaceModal();
}

async function browseWorkspaceFolder() {
  try {
    const path = await BRIDGE.select_folder();
    if (path) $('workspacePathInput').value = path;
  } catch (err) {
    $('workspaceError').textContent = 'Folder picker failed: ' + err.message;
  }
}

async function createWorkspaceFromModal() {
  const name = ($('workspaceNameInput').value || '').trim();
  const path = ($('workspacePathInput').value || '').trim();
  const createDir = !!$('workspaceCreateDirCheck').checked;
  $('workspaceError').textContent = '';
  if (!path) {
    $('workspaceError').textContent = 'Enter a folder path or browse for one.';
    return;
  }
  try {
    const res = await BRIDGE.create_workspace(name, path, createDir);
    if (!res || !res.ok) {
      $('workspaceError').textContent = (res && res.error) || 'Could not create workspace.';
      return;
    }
    state.workspaces = res.workspaces || state.workspaces;
    $('workspaceNameInput').value = '';
    $('workspacePathInput').value = '';
    $('workspaceCreateDirCheck').checked = false;
    await attachWorkspace(res.workspace.id);
  } catch (err) {
    $('workspaceError').textContent = 'Workspace creation failed: ' + err.message;
  }
}

async function newSession() {
  setAppView('chat');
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
  state.openToolGroups = new Set();
  state.openThinking = new Set();
  state.openWork = new Set();
  state.sessionTokens = 0;
  state.cost = 0;
  state.workspaceId = '';
  state.workspaceName = '';
  state.projectPath = '';
  state.conversationMode = 'general';
  state.gitBranch = '';
  state.files = [];
  state.diff = null;
  promptInput.focus();
  closeMobileSidebar();
  if (BRIDGE) {
    try { await BRIDGE.clear_session(); } catch (err) { /* ignore */ }
  }
  updateProjectUI();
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
  if (state.projectPath && state.files && state.files.length) renderInspector();
}

function applyTitlebar(enabled) {
  state.titlebar = enabled !== false;
  document.body.classList.toggle('native-titlebar', state.titlebar);
  const toggle = $('settingsTitlebarSwitch');
  if (toggle) toggle.classList.toggle('on', state.titlebar);
}

function setTitlebar(enabled) {
  applyTitlebar(!!enabled);
  if (BRIDGE) {
    BRIDGE.save_settings({ titlebar: state.titlebar }).then((result) => {
      if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Settings update failed.');
    }).catch((err) => showToast('Could not change the titlebar: ' + err.message));
  }
  showToast(state.titlebar ? 'Titlebar ON — system window titlebar' : 'Titlebar OFF — borderless window');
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

function closeApprovalMenu() {
  approvalMenu.classList.remove('open');
  const button = $('statusApprovalBtn');
  if (button) button.setAttribute('aria-expanded', 'false');
}

function openApprovalMenu() {
  const button = $('statusApprovalBtn');
  if (!button) return;
  slashMenu.classList.remove('open');
  closeModelMenu();
  const rect = button.getBoundingClientRect();
  const width = Math.min(290, Math.max(180, window.innerWidth - 16));
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  approvalMenu.style.width = width + 'px';
  approvalMenu.style.left = left + 'px';
  approvalMenu.style.bottom = Math.max(8, window.innerHeight - rect.top + 8) + 'px';
  approvalMenu.classList.add('open');
  button.setAttribute('aria-expanded', 'true');
}

function setApproval(policy) {
  const allowed = ['Manual', 'Smart', 'Auto'];
  state.perms = allowed.includes(policy) ? policy : 'Smart';
  closeApprovalMenu();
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

function setAutoUpdateSkills(value) {
  state.autoUpdateSkills = !!value;
  $('settingsAutoSkillsSwitch').classList.toggle('on', state.autoUpdateSkills);
  if (BRIDGE) {
    BRIDGE.save_settings({ auto_update_skills: state.autoUpdateSkills }).then((result) => {
      if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Settings update failed.');
    }).catch((err) => showToast('Could not save skill update setting: ' + err.message));
  }
}

function setAutoInvokeSkills(value) {
  state.autoInvokeSkills = !!value;
  const toggle = $('settingsAutoInvokeSkillsSwitch');
  if (toggle) toggle.classList.toggle('on', state.autoInvokeSkills);
  if (BRIDGE) {
    BRIDGE.save_settings({ auto_invoke_skills: state.autoInvokeSkills }).then((result) => {
      if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'Settings update failed.');
    }).catch((err) => showToast('Could not save skill invocation setting: ' + err.message));
  }
  showToast(state.autoInvokeSkills ? 'Auto-invoked skills ON' : 'Auto-invoked skills OFF');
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

function setLeftSidebarOpen(open) {
  state.leftSidebarOpen = !!open;
  const button = $('sidebarToggleBtn');
  if (window.innerWidth <= 720) {
    $('sidebar').classList.toggle('open', state.leftSidebarOpen);
    $('sidebarScrim').classList.toggle('open', state.leftSidebarOpen);
  } else {
    appEl.classList.toggle('left-collapsed', !state.leftSidebarOpen);
  }
  if (button) {
    button.classList.toggle('active', state.leftSidebarOpen);
    button.setAttribute('aria-expanded', String(state.leftSidebarOpen));
  }
}

// ---------- events ----------

function bindEvents() {
  $('inspectorToggleBtn').addEventListener('click', () => setInspectorOpen(!state.drawerOpen));
  $('sidebarToggleBtn').addEventListener('click', () => {
    if (window.innerWidth <= 720) setLeftSidebarOpen(!$('sidebar').classList.contains('open'));
    else setLeftSidebarOpen(!state.leftSidebarOpen);
  });
  $('subagentsBar').addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.subagentsBarOpen) closeSubagentsPopover();
    else openSubagentsPopover();
  });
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
  $('workspaceDetachBtn').addEventListener('click', () => attachWorkspace(null));
  $('workspaceBrowseBtn').addEventListener('click', browseWorkspaceFolder);
  $('workspaceCreateBtn').addEventListener('click', createWorkspaceFromModal);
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

  $('statusApprovalBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (approvalMenu.classList.contains('open')) closeApprovalMenu();
    else openApprovalMenu();
  });

  $$('.approval-opt').forEach((opt) => {
    opt.addEventListener('click', () => setApproval(opt.dataset.approval));
  });

  $$('[data-settings-approval]').forEach((btn) => {
    btn.addEventListener('click', () => setApproval(btn.dataset.settingsApproval));
  });

  $('persistBtn').addEventListener('click', () => setPersistent(!state.persistent));
  $('settingsAutoSkillsSwitch').addEventListener('click', () => setAutoUpdateSkills(!state.autoUpdateSkills));
  const autoInvokeToggle = $('settingsAutoInvokeSkillsSwitch');
  if (autoInvokeToggle) autoInvokeToggle.addEventListener('click', () => setAutoInvokeSkills(!state.autoInvokeSkills));
  const uploadBtn = $('uploadFileBtn');
  const uploadInput = $('fileUploadInput');
  if (uploadBtn && uploadInput) {
    uploadBtn.addEventListener('click', () => uploadInput.click());
    uploadInput.addEventListener('change', async () => {
      const files = Array.from(uploadInput.files || []);
      uploadInput.value = '';
      for (const file of files) await uploadFileFromInput(file);
    });
  }
  const autoExtract = $('settingsAutoExtractSwitch');
  if (autoExtract) autoExtract.addEventListener('click', () => saveFileSettings({ auto_extract: state.fileConfig.auto_extract === false }));
  const ocrSwitch = $('settingsOcrSwitch');
  if (ocrSwitch) ocrSwitch.addEventListener('click', () => saveFileSettings({ ocr_enabled: state.fileConfig.ocr_enabled === false }));
  const thresholdInput = $('settingsDirectThreshold');
  if (thresholdInput) thresholdInput.addEventListener('change', () => saveFileSettings({ max_direct_context_tokens: parseInt(thresholdInput.value, 10) || 6000 }));
  const maxUploadInput = $('settingsMaxUploadMb');
  if (maxUploadInput) maxUploadInput.addEventListener('change', () => saveFileSettings({ max_upload_bytes: Math.max(1, parseInt(maxUploadInput.value, 10) || 50) * 1024 * 1024 }));
  const modalMd = $('uploadModalMdBtn');
  if (modalMd) modalMd.addEventListener('click', () => { if (state.uploadModalFileId) openExtractedView(state.uploadModalFileId, 'md'); });
  const modalTxt = $('uploadModalTxtBtn');
  if (modalTxt) modalTxt.addEventListener('click', () => { if (state.uploadModalFileId) openExtractedView(state.uploadModalFileId, 'txt'); });
  const modalDownload = $('uploadModalDownloadBtn');
  if (modalDownload) modalDownload.addEventListener('click', () => { if (state.uploadModalFileId) downloadExtracted(state.uploadModalFileId, state.uploadModalFormat); });
  const modalOpen = $('uploadModalOpenBtn');
  if (modalOpen) modalOpen.addEventListener('click', () => { if (state.uploadModalFileId) openUploadFile(state.uploadModalFileId, 'original'); });
  $('settingsTitlebarSwitch').addEventListener('click', () => setTitlebar(!state.titlebar));

  $('skillsNavBtn').addEventListener('click', () => setAppView('skills'));
  $$('[data-skills-tab]').forEach((tab) => tab.addEventListener('click', () => {
    state.skillsTab = tab.dataset.skillsTab;
    state.skillsError = '';
    renderSkills();
    if (state.skillsTab === 'installed' && !state.skillsInstalled.length) loadSkillsState();
  }));
  $('skillsDiscoverBtn').addEventListener('click', () => discoverSkills());
  $$('[data-skills-repo]').forEach((button) => button.addEventListener('click', () => discoverSkills(button.dataset.skillsRepo)));
  $('skillsSearchInput').addEventListener('input', renderSkills);
  $('skillsCategorySelect').addEventListener('change', renderSkills);
  $('skillsList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-skill-action]');
    if (button) runSkillAction(button.dataset.skillAction, button);
  });
  $('skillsCheckUpdatesBtn').addEventListener('click', checkSkillUpdates);
  $('skillsUpdateAllBtn').addEventListener('click', updateAllSkills);

  // Subagents navigation and controls
  $('subagentsNavBtn').addEventListener('click', () => setAppView('subagents'));
  $$('[data-subagents-tab]').forEach((tab) => tab.addEventListener('click', () => {
    state.subagentsTab = tab.dataset.subagentsTab;
    state.subagentsError = '';
    renderSubagents();
    loadSubagentsState();
  }));
  $('subagentsRefreshBtn').addEventListener('click', loadSubagentsState);
  $('subagentsBody').addEventListener('click', (event) => {
    const cancel = event.target.closest('[data-subagent-cancel]');
    if (cancel) { cancelSubagent(cancel.dataset.subagentCancel); return; }
    const editModel = event.target.closest('[data-subagent-edit-model]');
    if (editModel) {
      const name = editModel.dataset.subagentEditModel;
      const existing = (state.subagentsConfig.models || []).find((m) => m.display_name === name);
      showModelForm(existing);
      return;
    }
    const addModel = event.target.closest('[data-subagent-add-model]');
    if (addModel) { showModelForm(null); return; }
    const testModel = event.target.closest('[data-subagent-test-model]');
    if (testModel) { testSubagentModel(testModel.dataset.subagentTestModel); return; }
    const toggleModel = event.target.closest('[data-subagent-toggle-model]');
    if (toggleModel) { toggleSubagentModel(toggleModel.dataset.subagentToggleModel); return; }
    const removeModel = event.target.closest('[data-subagent-remove-model]');
    if (removeModel) { removeSubagentModel(removeModel.dataset.subagentRemoveModel); return; }
    const editDefaults = event.target.closest('[data-subagent-edit-defaults]');
    if (editDefaults) { editSubagentDefaults(); return; }
    const report = event.target.closest('[data-subagent-report]');
    if (report) {
      const id = report.dataset.subagentReport;
      if (state.subagentsExpanded.has(id)) state.subagentsExpanded.delete(id);
      else state.subagentsExpanded.add(id);
      renderSubagents();
    }
  });
  $('openSubagentsSettingsBtn').addEventListener('click', () => {
    $('settingsModal').classList.remove('open');
    state.subagentsTab = 'models';
    setAppView('subagents');
    loadSubagentsState();
  });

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
        if (chosen) insertSlashCommand(chosen.dataset.cmd);
        return;
      }
    }
    if (e.key === 'Enter') {
      if (e.altKey) {
        e.preventDefault();
        if (state.isGenerating) stopAndSend();
        else sendMessage();
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (state.isGenerating) enqueueComposer();
        else sendMessage();
        return;
      }
      if (!e.shiftKey) {
        e.preventDefault();
        if (state.isGenerating) steerComposer();
        else sendMessage();
        return;
      }
    }
    if (e.key === 'Escape') {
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

  slashMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.slash-item');
    if (!item) return;
    insertSlashCommand(item.dataset.cmd);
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
    if (!e.target.closest('#statusApprovalBtn') && !e.target.closest('#approvalMenu')) closeApprovalMenu();
    if (!e.target.closest('.composer-shell')) slashMenu.classList.remove('open');
    if (!e.target.closest('.model-picker')) closeModelMenu();
    if (!e.target.closest('.subagents-bar-wrap')) closeSubagentsPopover();
  });

  window.addEventListener('resize', closeApprovalMenu);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    closeApprovalMenu();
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
  loadSkillsState();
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
