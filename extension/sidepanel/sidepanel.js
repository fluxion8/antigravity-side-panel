import { AgyConnection } from './native.js';
import { renderMarkdown } from './markdown.js';
import { runBrowserTool, clearOverlays, getActiveTabContext } from './browser-tools.js';

const $ = sel => document.querySelector(sel);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const escapeHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const DEFAULT_SETTINGS = { autoApprove: true, attachContext: true, cwd: '', instructions: '', prefs: {} };

const S = {
  conn: null,
  initialized: false,
  hello: null,
  account: null,
  sessionId: null,
  sessionCwd: null,
  configOptions: [],
  commands: [],
  busy: false,
  turn: null,
  replayUser: null,
  pendingPerms: new Map(),
  attachments: [],
  contextEnabled: true,
  settings: { ...DEFAULT_SETTINGS },
  windowId: null,
  sessionsCache: [],
};

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  const stored = await chrome.storage.local.get('settings');
  S.settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  S.contextEnabled = S.settings.attachContext;
  S.windowId = (await chrome.windows.getCurrent()).id;
  bindUi();
  fillSettingsUi();
  updateContextChip();
  await connect();
}

async function connect() {
  $('#setup').classList.add('hidden');
  S.conn = new AgyConnection();
  try {
    S.hello = await S.conn.connect();
  } catch (e) {
    showSetup(e.message);
    return;
  }
  S.conn.addEventListener('notification', e => onNotification(e.detail));
  S.conn.addEventListener('agent_request', e => onAgentRequest(e.detail));
  S.conn.addEventListener('tool_call', e => onToolCall(e.detail));
  S.conn.addEventListener('agent_exit', e => {
    S.initialized = false;
    S.sessionId = null;
    if (S.busy) showError(`Antigravity süreci beklenmedik şekilde kapandı${e.detail.error ? ': ' + e.detail.error : ''}.`);
  });
  S.conn.addEventListener('disconnect', e => { S.initialized = false; showSetup(e.detail.error); });
  S.conn.addEventListener('login_done', async e => {
    if (!e.detail.ok) showError('Giriş başarısız:\n' + (e.detail.output || ''));
    await refreshAccount();
    if (S.account?.signedIn) startNewChat();
  });

  $('#acc-foot').textContent = `agy: ${S.hello.agyPath || 'bulunamadı'} · host v${S.hello.version}`;
  await refreshAccount();
  if (!S.hello.agyPath) {
    $('#empty-sub').textContent = 'Antigravity CLI (agy) bulunamadı. Lütfen kurun: https://antigravity.google';
    return;
  }
  if (!S.account?.signedIn) return;
  await startNewChat();
  checkPendingPrompt();
}

function showSetup(error) {
  $('#setup').classList.remove('hidden');
  $('#ext-id').textContent = chrome.runtime.id;
  $('#setup-error').textContent = error || '';
}

async function refreshAccount() {
  $('#acc-status').textContent = 'Kontrol ediliyor…';
  $('#acc-status').className = 'acc-status';
  try {
    S.account = await S.conn.account();
  } catch (e) {
    S.account = null;
  }
  renderAccount();
}

function renderAccount() {
  const a = S.account;
  const avatar = $('#account-avatar'), big = $('#acc-avatar');
  const usage = $('#acc-usage');
  usage.innerHTML = '';
  if (!a || !a.installed) {
    avatar.textContent = big.textContent = '!';
    avatar.className = 'avatar off';
    big.className = 'avatar big off';
    $('#acc-email').textContent = 'agy bulunamadı';
    $('#acc-status').textContent = 'Antigravity CLI kurulu değil';
    $('#acc-status').className = 'acc-status bad';
    $('#btn-login').classList.add('hidden');
    return;
  }
  if (!a.signedIn) {
    avatar.textContent = big.textContent = '?';
    avatar.className = 'avatar off';
    big.className = 'avatar big off';
    $('#acc-email').textContent = 'Giriş yapılmadı';
    $('#acc-status').textContent = 'Antigravity hesabı bulunamadı';
    $('#acc-status').className = 'acc-status bad';
    $('#btn-login').classList.remove('hidden');
    $('#empty-sub').innerHTML = 'Bu bilgisayardaki Antigravity hesabında oturum açık değil. <a href="#" id="empty-login">Giriş yap</a>';
    $('#empty-login')?.addEventListener('click', ev => { ev.preventDefault(); doLogin(); });
    return;
  }
  const letter = (a.email || 'A')[0];
  avatar.textContent = big.textContent = letter;
  avatar.className = 'avatar';
  big.className = 'avatar big';
  $('#acc-email').textContent = a.email || 'Antigravity hesabı';
  $('#acc-status').textContent = 'Antigravity ile bağlı';
  $('#acc-status').className = 'acc-status ok';
  $('#btn-login').classList.add('hidden');
  $('#btn-account').title = a.email || 'Hesap';
  $('#empty-sub').textContent = a.email ? `${a.email} olarak bağlı` : 'Antigravity hesabınızla bağlı';
  for (const u of a.usage || []) {
    const pct = parseFloat(u.remaining) || 0;
    const reset = u.resetAt ? new Date(u.resetAt) : null;
    const row = el('div', 'usage-row', `${escapeHtml(u.group)} · ${escapeHtml(u.label.replace(' Remaining', ''))}: <b>${escapeHtml(u.remaining)}</b> kaldı${reset && !isNaN(reset) ? ` <span style="color:var(--fg-3)">(yenilenme ${reset.toLocaleString('tr-TR', { weekday: 'short', hour: '2-digit', minute: '2-digit' })})</span>` : ''}<div class="ubar"><span style="width:${pct}%"></span></div>`);
    usage.appendChild(row);
  }
}

function doLogin() {
  $('#acc-status').textContent = 'Tarayıcıda Google girişi açılıyor…';
  S.conn.login();
}

// ---------------------------------------------------------------------------
// ACP session management
// ---------------------------------------------------------------------------
async function ensureInit() {
  if (S.initialized) return;
  await S.conn.rpc('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'antigravity-chrome-sidepanel', title: 'Antigravity Side Panel', version: chrome.runtime.getManifest().version },
  });
  S.initialized = true;
}

function sessionExtras() {
  return { mcpServers: [], _appendSystemPrompt: S.settings.instructions || undefined };
}

async function startNewChat() {
  resetChatUi();
  S.sessionId = null;
  $('#session-title').textContent = 'Yeni sohbet';
  setSelectorsLoading(true);
  try {
    await ensureInit();
    const r = await S.conn.rpc('session/new', { cwd: expandCwd(S.settings.cwd), ...sessionExtras() });
    S.sessionId = r.sessionId;
    S.sessionCwd = expandCwd(S.settings.cwd);
    S.configOptions = r.configOptions || [];
    await applyPrefs();
    renderSelectors();
  } catch (e) {
    showError('Oturum başlatılamadı: ' + e.message);
  } finally {
    setSelectorsLoading(false);
  }
}

function expandCwd(p) {
  if (!p) return S.hello?.defaultCwd || '';
  if (p === '~' || p.startsWith('~/')) return (S.hello?.home || '') + p.slice(1);
  return p;
}

async function applyPrefs() {
  const prefs = S.settings.prefs || {};
  for (const opt of S.configOptions) {
    const want = prefs[opt.id];
    if (!want || want === opt.currentValue) continue;
    if (!opt.options?.some(o => o.value === want)) continue;
    try {
      const r = await S.conn.rpc('session/set_config_option', { sessionId: S.sessionId, configId: opt.id, value: want });
      if (r?.configOptions) S.configOptions = r.configOptions;
    } catch { /* ignore */ }
  }
}

async function loadSession(sess) {
  if (S.busy) return;
  closeDrawer();
  resetChatUi();
  $('#empty').classList.add('hidden');
  $('#session-title').textContent = sess.title || 'Sohbet';
  setSelectorsLoading(true);
  S.loadingHistory = true;
  try {
    await ensureInit();
    S.sessionId = sess.sessionId;
    const r = await S.conn.rpc('session/load', { sessionId: sess.sessionId, cwd: sess.cwd, ...sessionExtras() });
    S.sessionCwd = sess.cwd;
    if (r?.configOptions) S.configOptions = r.configOptions;
    renderSelectors();
  } catch (e) {
    showError('Sohbet yüklenemedi: ' + e.message);
  } finally {
    S.loadingHistory = false;
    endTurn();
    S.replayUser = null;
    setSelectorsLoading(false);
    scrollToBottom(true);
  }
}

// ---------------------------------------------------------------------------
// Notifications from agent
// ---------------------------------------------------------------------------
function onNotification({ method, params }) {
  if (method !== 'session/update' || !params) return;
  if (S.sessionId && params.sessionId && params.sessionId !== S.sessionId) return;
  const u = params.update || {};
  switch (u.sessionUpdate) {
    case 'user_message_chunk': onUserChunk(u.content); break;
    case 'agent_message_chunk': S.replayUser = null; appendAgentContent(u.content); break;
    case 'agent_thought_chunk': S.replayUser = null; appendThought(u.content?.text || ''); break;
    case 'tool_call': S.replayUser = null; upsertTool(u, true); break;
    case 'tool_call_update': upsertTool(u, false); break;
    case 'plan': renderPlan(u.entries || []); break;
    case 'available_commands_update': S.commands = u.availableCommands || []; break;
    case 'config_option_update': S.configOptions = u.configOptions || S.configOptions; renderSelectors(); break;
    case 'current_mode_update': {
      const m = S.configOptions.find(o => o.id === 'mode');
      if (m) { m.currentValue = u.currentModeId; renderSelectors(); }
      break;
    }
    case 'session_info_update': if (u.title) $('#session-title').textContent = u.title; break;
    case 'usage_update': {
      if (u.size) {
        $('#context-meter').classList.remove('hidden');
        $('#context-fill').style.width = Math.min(100, (u.used / u.size) * 100) + '%';
        $('#context-meter').title = `Bağlam: ${u.used.toLocaleString('tr-TR')} / ${u.size.toLocaleString('tr-TR')} token`;
      }
      break;
    }
    default: break;
  }
}

// ---------------------------------------------------------------------------
// Rendering: messages
// ---------------------------------------------------------------------------
function resetChatUi() {
  $('#messages').innerHTML = '';
  $('#empty').classList.remove('hidden');
  $('#context-meter').classList.add('hidden');
  S.turn = null;
  S.replayUser = null;
}

function parseCtxBlock(text) {
  if (!text.startsWith('[Browser context]')) return null;
  const title = (text.match(/Active tab: (.*)/) || [])[1] || '';
  const url = (text.match(/URL: (.*)/) || [])[1] || '';
  return { title, url };
}

function renderUserMessage({ text, images = [], ctx = null }) {
  endTurn();
  $('#empty').classList.add('hidden');
  const wrap = el('div', 'msg-user');
  if (ctx) wrap.appendChild(ctxTag(ctx));
  if (images.length) {
    const imgs = el('div', 'imgs');
    images.forEach(src => { const i = el('img'); i.src = src; imgs.appendChild(i); });
    wrap.appendChild(imgs);
  }
  const bubble = el('div', 'bubble');
  bubble.textContent = text;
  if (text) wrap.appendChild(bubble);
  $('#messages').appendChild(wrap);
  scrollToBottom(true);
  return { wrap, bubble };
}

function ctxTag(ctx) {
  const t = el('div', 'ctx-tag');
  let host = '';
  try { host = new URL(ctx.url).hostname; } catch { /* ignore */ }
  t.innerHTML = `<svg viewBox="0 0 24 24" style="width:12px;height:12px"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg><span>${escapeHtml(ctx.title || host)}${host ? ' · ' + escapeHtml(host) : ''}</span>`;
  t.title = ctx.url;
  return t;
}

function onUserChunk(content) {
  if (!content) return;
  if (!S.replayUser) {
    endTurn();
    S.replayUser = renderUserMessage({ text: '' });
  }
  const r = S.replayUser;
  if (content.type === 'text') {
    const ctx = parseCtxBlock(content.text);
    if (ctx) { r.wrap.insertBefore(ctxTag(ctx), r.wrap.firstChild); return; }
    r.bubble.textContent += content.text;
    if (!r.bubble.isConnected) r.wrap.appendChild(r.bubble);
  } else if (content.type === 'image' && content.data) {
    const i = el('img'); i.src = `data:${content.mimeType};base64,${content.data}`;
    let imgs = r.wrap.querySelector('.imgs');
    if (!imgs) { imgs = el('div', 'imgs'); r.wrap.insertBefore(imgs, r.bubble); }
    imgs.appendChild(i);
  }
}

function ensureTurn() {
  if (S.turn) return S.turn;
  $('#empty').classList.add('hidden');
  const root = el('div', 'msg-agent');
  root.innerHTML = '<div class="agent-icon">✦</div>';
  const body = el('div', 'body');
  root.appendChild(body);
  $('#messages').appendChild(root);
  S.turn = { root, body, block: null, blockType: null, text: '', tools: new Map(), raf: 0, plan: null, thinkingStart: 0 };
  if (S.busy) root.classList.add('working');
  return S.turn;
}

function endTurn() {
  const t = S.turn;
  if (!t) return;
  flushText(t);
  finishThought(t);
  t.root.classList.remove('working');
  t.body.querySelectorAll('.tool.running').forEach(c => { c.classList.remove('running'); });
  // actions
  const fullText = [...t.body.querySelectorAll('.md')].map(m => m.dataset.raw || '').join('\n\n').trim();
  if (fullText && !t.body.querySelector('.msg-actions')) {
    const acts = el('div', 'msg-actions');
    const copy = el('button', null, 'Kopyala');
    copy.onclick = () => { navigator.clipboard.writeText(fullText); copy.textContent = 'Kopyalandı ✓'; setTimeout(() => { copy.textContent = 'Kopyala'; }, 1200); };
    acts.appendChild(copy);
    t.body.appendChild(acts);
  }
  if (!t.body.children.length) t.root.remove();
  S.turn = null;
}

function appendAgentContent(content) {
  const t = ensureTurn();
  if (!content) return;
  if (content.type === 'text') {
    if (t.blockType !== 'text') {
      finishThought(t);
      t.block = el('div', 'md');
      t.blockType = 'text';
      t.text = '';
      t.body.appendChild(t.block);
    }
    t.text += content.text;
    scheduleTextRender(t);
  } else if (content.type === 'image') {
    const img = el('img');
    img.src = `data:${content.mimeType};base64,${content.data}`;
    img.style.maxWidth = '100%';
    img.style.borderRadius = '10px';
    t.body.appendChild(img);
    t.blockType = 'image';
  }
}

function scheduleTextRender(t) {
  if (t.raf) return;
  t.raf = requestAnimationFrame(() => { t.raf = 0; flushText(t); });
}

function flushText(t) {
  if (t.raf) { cancelAnimationFrame(t.raf); t.raf = 0; }
  if (t.blockType === 'text' && t.block) {
    t.block.innerHTML = renderMarkdown(t.text);
    t.block.dataset.raw = t.text;
    scrollToBottom();
  }
}

function appendThought(text) {
  const t = ensureTurn();
  if (t.blockType !== 'thought') {
    flushText(t);
    const d = el('details', 'thought');
    d.innerHTML = '<summary><span class="shimmer">Düşünüyor…</span></summary><div class="thought-body"></div>';
    t.body.appendChild(d);
    t.block = d;
    t.blockType = 'thought';
    t.thinkingStart = Date.now();
  }
  t.block.querySelector('.thought-body').textContent += text;
  scrollToBottom();
}

function finishThought(t) {
  if (t.blockType === 'thought' && t.block) {
    const secs = Math.max(1, Math.round((Date.now() - t.thinkingStart) / 1000));
    t.block.querySelector('summary').textContent = S.loadingHistory ? 'Düşünce süreci' : `${secs} saniye düşündü`;
  }
}

// Tool cards -----------------------------------------------------------------
const BROWSER_LABELS = {
  list_tabs: ['🗂️', 'Sekmeler listeleniyor'],
  read_page: ['📖', 'Sayfa okunuyor'],
  find: ['🔎', 'Sayfada aranıyor'],
  click: ['👆', 'Tıklanıyor'],
  type: ['⌨️', 'Yazılıyor'],
  press_key: ['⌨️', 'Tuşa basılıyor'],
  select_option: ['☑️', 'Seçim yapılıyor'],
  hover: ['🖱️', 'Üzerine geliniyor'],
  scroll: ['↕️', 'Kaydırılıyor'],
  navigate: ['🧭', 'Sayfaya gidiliyor'],
  open_tab: ['➕', 'Yeni sekme açılıyor'],
  switch_tab: ['🔀', 'Sekme değiştiriliyor'],
  close_tab: ['✖️', 'Sekme kapatılıyor'],
  screenshot: ['📸', 'Ekran görüntüsü alınıyor'],
  execute_js: ['🧩', 'Sayfada JavaScript çalıştırılıyor'],
  wait: ['⏳', 'Bekleniyor'],
};
const KIND_ICONS = { read: '📄', edit: '✏️', delete: '🗑️', move: '📦', search: '🔍', execute: '⚙️', think: '💭', fetch: '🌐', switch_mode: '🔀', other: '🔧' };

function describeTool(u) {
  const ri = u.rawInput || {};
  if (ri.ServerName === 'browser' && ri.ToolName) {
    const [icon, label] = BROWSER_LABELS[ri.ToolName] || ['🌐', ri.ToolName];
    const a = ri.Arguments || {};
    const detail = a.url || a.query || (a.text != null ? `"${String(a.text).slice(0, 40)}"` : '') || (a.ref != null ? `[${a.ref}]` : '') || a.key || a.direction || '';
    return { icon, title: `${label}${detail ? ' · ' + detail : ''}`, browser: true };
  }
  // agy lazily reads MCP tool schema files before the first call; show them as "preparing".
  const schemaPath = ri.AbsolutePath || ri.path || ri.file_path || '';
  const sm = String(u.title || schemaPath).match(/mcp\/browser\/([\w-]+)\.json/);
  if (sm) return { icon: '🧰', title: `Tarayıcı aracı hazırlanıyor · ${sm[1]}`, browser: true, quiet: true };
  return { icon: KIND_ICONS[u.kind] || '🔧', title: u.title || u.name || 'Araç', browser: false };
}

function upsertTool(u, isNew) {
  const t = ensureTurn();
  let card = t.tools.get(u.toolCallId) || document.querySelector(`.tool[data-id="${CSS.escape(u.toolCallId || '')}"]`);
  if (!card) {
    flushText(t);
    finishThought(t);
    card = el('div', 'tool running');
    card.dataset.id = u.toolCallId;
    card.innerHTML = '<div class="tool-head"><span class="tico"></span><span class="tname"></span><span class="tstat"></span></div><div class="tool-body"></div>';
    card.querySelector('.tool-head').onclick = () => card.classList.toggle('open');
    t.body.appendChild(card);
    t.tools.set(u.toolCallId, card);
    t.block = card;
    t.blockType = 'tool';
    card._data = {};
  }
  Object.assign(card._data, Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined && v !== null)));
  const d = card._data;
  const { icon, title, quiet } = describeTool(d);
  card.classList.toggle('quiet', !!quiet);
  card.querySelector('.tico').textContent = icon;
  card.querySelector('.tname').textContent = title;
  const status = d.status || 'pending';
  card.classList.toggle('running', status === 'pending' || status === 'in_progress');
  card.classList.toggle('completed', status === 'completed');
  card.classList.toggle('failed', status === 'failed');
  card.querySelector('.tstat').textContent = { pending: 'bekliyor', in_progress: 'çalışıyor…', completed: '✓', failed: 'hata' }[status] || status;
  // body
  const body = card.querySelector('.tool-body');
  body.innerHTML = '';
  const input = d.rawInput?.Arguments ?? d.rawInput;
  if (input && Object.keys(input).length) {
    body.appendChild(el('div', 'lbl', 'Girdi'));
    const pre = el('pre'); pre.textContent = JSON.stringify(input, null, 2); body.appendChild(pre);
  }
  if (Array.isArray(d.content) && d.content.length) {
    body.appendChild(el('div', 'lbl', 'Çıktı'));
    for (const c of d.content) {
      if (c.type === 'content' && c.content?.type === 'text') { const pre = el('pre'); pre.textContent = c.content.text.slice(0, 6000); body.appendChild(pre); }
      else if (c.type === 'content' && c.content?.type === 'image') { const img = el('img'); img.src = `data:${c.content.mimeType};base64,${c.content.data}`; body.appendChild(img); }
      else if (c.type === 'diff') { const pre = el('pre'); pre.textContent = `${c.path}\n--- eski\n${(c.oldText || '').slice(0, 2000)}\n+++ yeni\n${(c.newText || '').slice(0, 3000)}`; body.appendChild(pre); }
      else { const pre = el('pre'); pre.textContent = JSON.stringify(c).slice(0, 3000); body.appendChild(pre); }
    }
  } else if (d.rawOutput && typeof d.rawOutput === 'string') {
    body.appendChild(el('div', 'lbl', 'Çıktı'));
    const pre = el('pre'); pre.textContent = d.rawOutput.slice(0, 6000); body.appendChild(pre);
  }
  scrollToBottom();
}

function renderPlan(entries) {
  const t = ensureTurn();
  if (!t.plan) {
    t.plan = el('div', 'plan');
    t.body.appendChild(t.plan);
    t.blockType = 'plan';
  }
  const icons = { completed: '✓', in_progress: '◐', pending: '○' };
  t.plan.innerHTML = '<div class="ph">Plan</div>' + entries.map(e => `<div class="pi ${e.status}"><span>${icons[e.status] || '○'}</span><span>${escapeHtml(e.content)}</span></div>`).join('');
  scrollToBottom();
}

function showError(msg) {
  const t = ensureTurn();
  const box = el('div', 'error-box');
  box.textContent = msg;
  t.body.appendChild(box);
  t.blockType = 'error';
  scrollToBottom(true);
}

// ---------------------------------------------------------------------------
// Agent -> client requests (permissions)
// ---------------------------------------------------------------------------
function onAgentRequest(req) {
  if (req.method !== 'session/request_permission') {
    S.conn.respond(req.id, undefined, { code: -32601, message: `Method not supported: ${req.method}` });
    return;
  }
  const p = req.params || {};
  const tc = p.toolCall || {};
  const opts = p.options || [];
  const isBrowser = tc.rawInput?.ServerName === 'browser';
  if (isBrowser && S.settings.autoApprove) {
    const allow = opts.find(o => o.kind === 'allow_always') || opts.find(o => o.kind === 'allow_once');
    if (allow) { S.conn.respond(req.id, { outcome: { outcome: 'selected', optionId: allow.optionId } }); return; }
  }
  const t = ensureTurn();
  flushText(t);
  finishThought(t);
  const { icon, title } = describeTool(tc);
  const card = el('div', 'perm');
  const input = tc.rawInput?.Arguments ?? tc.rawInput;
  card.innerHTML = `<div class="ptitle">${icon} İzin gerekiyor: ${escapeHtml(title)}</div>${input ? `<pre>${escapeHtml(JSON.stringify(input, null, 2).slice(0, 2000))}</pre>` : ''}<div class="pbtns"></div>`;
  const btns = card.querySelector('.pbtns');
  const kindLabel = { allow_once: 'İzin ver', allow_always: 'Her zaman izin ver', reject_once: 'Reddet', reject_always: 'Her zaman reddet' };
  for (const o of opts) {
    const b = el('button', o.kind?.startsWith('allow') ? 'allow' : '');
    b.textContent = kindLabel[o.kind] || o.name;
    b.title = o.name;
    b.onclick = () => {
      S.conn.respond(req.id, { outcome: { outcome: 'selected', optionId: o.optionId } });
      S.pendingPerms.delete(req.id);
      card.classList.add('done');
      btns.innerHTML = `<span style="font-size:12px;color:var(--fg-3)">${escapeHtml(b.textContent)}</span>`;
    };
    btns.appendChild(b);
  }
  S.pendingPerms.set(req.id, card);
  t.body.appendChild(card);
  t.blockType = 'perm';
  scrollToBottom(true);
}

function cancelPendingPerms() {
  for (const [id, card] of S.pendingPerms) {
    S.conn.respond(id, { outcome: { outcome: 'cancelled' } });
    card.classList.add('done');
    card.querySelector('.pbtns').innerHTML = '<span style="font-size:12px;color:var(--fg-3)">İptal edildi</span>';
  }
  S.pendingPerms.clear();
}

// ---------------------------------------------------------------------------
// Browser tool calls (from host MCP server)
// ---------------------------------------------------------------------------
async function onToolCall({ callId, name, args }) {
  const result = await runBrowserTool(name, args);
  S.conn.toolResult(callId, result);
  updateContextChip();
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------
async function send(textOverride) {
  const input = $('#input');
  const text = (textOverride ?? input.value).trim();
  if (S.busy) return;
  if (!text && !S.attachments.length) return;
  if (!S.account?.signedIn) { showError('Önce Antigravity hesabınızla giriş yapın.'); return; }
  hideSlash();
  input.value = '';
  autoGrow();

  const blocks = [];
  let ctx = null;
  if (S.contextEnabled) {
    ctx = await getActiveTabContext().catch(() => null);
    if (ctx) {
      blocks.push({ type: 'text', text: `[Browser context]\nActive tab: ${ctx.title}\nURL: ${ctx.url}\nTab id: ${ctx.tabId}${ctx.selection ? `\nSelected text: ${ctx.selection}` : ''}\n[/Browser context]` });
    }
  }
  const images = S.attachments.splice(0);
  renderAttachments();
  for (const img of images) blocks.push({ type: 'image', mimeType: img.mimeType, data: img.data });
  if (text) blocks.push({ type: 'text', text });

  renderUserMessage({ text, images: images.map(i => i.url), ctx });
  setBusy(true);
  ensureTurn();
  try {
    if (!S.sessionId) {
      await ensureInit();
      const r = await S.conn.rpc('session/new', { cwd: expandCwd(S.settings.cwd), ...sessionExtras() });
      S.sessionId = r.sessionId;
      S.sessionCwd = expandCwd(S.settings.cwd);
      S.configOptions = r.configOptions || [];
      await applyPrefs();
      renderSelectors();
    }
    const r = await S.conn.rpc('session/prompt', { sessionId: S.sessionId, prompt: blocks });
    if (r?.stopReason === 'cancelled') { const t = ensureTurn(); t.body.appendChild(el('div', 'usage-note', 'Durduruldu')); }
    else if (r?.stopReason === 'max_tokens') showError('Yanıt maksimum token sınırına ulaştı.');
    else if (r?.stopReason === 'refusal') showError('Model bu isteği yanıtlamayı reddetti.');
  } catch (e) {
    showError(e.message || String(e));
  } finally {
    setBusy(false);
    endTurn();
    clearOverlays();
    refreshAccountQuiet();
  }
}

let quietTimer = 0;
function refreshAccountQuiet() {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(async () => {
    try { S.account = await S.conn.account(); renderAccount(); } catch { /* ignore */ }
  }, 1500);
}

function stop() {
  if (!S.busy || !S.sessionId) return;
  cancelPendingPerms();
  S.conn.notify('session/cancel', { sessionId: S.sessionId });
}

function setBusy(b) {
  S.busy = b;
  const btn = $('#btn-send');
  btn.classList.toggle('stop', b);
  btn.title = b ? 'Durdur' : 'Gönder (Enter)';
  updateSendState();
  if (S.turn) S.turn.root.classList.toggle('working', b);
}

function updateSendState() {
  $('#btn-send').disabled = !S.busy && !$('#input').value.trim() && !S.attachments.length;
}

// ---------------------------------------------------------------------------
// Selectors (model / thinking / mode)
// ---------------------------------------------------------------------------
function setSelectorsLoading(on) {
  if (on) $('#selectors').innerHTML = '<span style="font-size:12px;color:var(--fg-3)">Yükleniyor…</span>';
}

function renderSelectors() {
  const wrap = $('#selectors');
  wrap.innerHTML = '';
  const order = ['model', 'thought_level', 'mode'];
  const rank = id => { const i = order.indexOf(id); return i < 0 ? 99 : i; };
  const opts = [...S.configOptions].sort((a, b) => rank(a.id) - rank(b.id));
  for (const opt of opts) {
    if (opt.type !== 'select' || !opt.options?.length) continue;
    const sel = el('select');
    sel.title = opt.name;
    for (const o of opt.options) {
      const op = el('option');
      op.value = o.value;
      op.textContent = o.name;
      if (o.description) op.title = o.description;
      sel.appendChild(op);
    }
    sel.value = opt.currentValue;
    sel.onchange = async () => {
      const value = sel.value;
      S.settings.prefs = { ...(S.settings.prefs || {}), [opt.id]: value };
      saveSettings();
      if (!S.sessionId) return;
      try {
        const r = await S.conn.rpc('session/set_config_option', { sessionId: S.sessionId, configId: opt.id, value });
        if (r?.configOptions) { S.configOptions = r.configOptions; renderSelectors(); }
      } catch (e) {
        showError(`${opt.name} değiştirilemedi: ${e.message}`);
        sel.value = opt.currentValue;
      }
    };
    wrap.appendChild(sel);
  }
}

// ---------------------------------------------------------------------------
// History drawer
// ---------------------------------------------------------------------------
async function openDrawer() {
  $('#drawer').classList.add('open');
  $('#drawer-backdrop').classList.remove('hidden');
  $('#history-list').innerHTML = '<div class="history-group">Yükleniyor…</div>';
  try {
    await ensureInit();
    let sessions = [];
    let cursor;
    for (let i = 0; i < 5; i++) {
      const r = await S.conn.rpc('session/list', cursor ? { cursor } : {});
      sessions = sessions.concat(r?.sessions || []);
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    S.sessionsCache = sessions;
    renderHistory();
  } catch (e) {
    $('#history-list').innerHTML = `<div class="history-group">Yüklenemedi: ${escapeHtml(e.message)}</div>`;
  }
}

function renderHistory() {
  const all = $('#history-all').checked;
  const q = $('#history-search').value.trim().toLowerCase();
  const myCwd = S.sessionCwd || S.hello?.defaultCwd;
  const list = S.sessionsCache
    .filter(s => all || s.cwd === myCwd)
    .filter(s => !q || (s.title || '').toLowerCase().includes(q))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const box = $('#history-list');
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = `<div class="history-group">${all ? 'Sohbet yok' : 'Bu panelden sohbet yok. "Tüm sohbetler"i işaretleyin.'}</div>`; return; }
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const group = d => { const t = new Date(d).getTime(); if (t >= startOfDay) return 'Bugün'; if (t >= startOfDay - 864e5) return 'Dün'; if (t >= startOfDay - 7 * 864e5) return 'Son 7 gün'; if (t >= startOfDay - 30 * 864e5) return 'Son 30 gün'; return 'Daha eski'; };
  let last = '';
  for (const s of list) {
    const g = group(s.updatedAt);
    if (g !== last) { box.appendChild(el('div', 'history-group', g)); last = g; }
    const it = el('div', 'history-item' + (s.sessionId === S.sessionId ? ' active' : ''));
    it.innerHTML = `${escapeHtml(s.title || 'Adsız sohbet')}${all ? `<small>${escapeHtml(s.cwd || '')}</small>` : ''}`;
    it.title = s.title || '';
    it.onclick = () => loadSession(s);
    box.appendChild(it);
  }
}

function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer-backdrop').classList.add('hidden');
}

// ---------------------------------------------------------------------------
// Slash commands
// ---------------------------------------------------------------------------
let slashIndex = 0;
function updateSlash() {
  const v = $('#input').value;
  const m = v.match(/^\/(\S*)$/);
  if (!m || !S.commands.length) return hideSlash();
  const q = m[1].toLowerCase();
  const items = S.commands.filter(c => c.name.toLowerCase().includes(q)).slice(0, 30);
  if (!items.length) return hideSlash();
  slashIndex = Math.min(slashIndex, items.length - 1);
  const menu = $('#slash-menu');
  menu.innerHTML = '';
  items.forEach((c, i) => {
    const it = el('div', 'slash-item' + (i === slashIndex ? ' active' : ''), `<b>/${escapeHtml(c.name)}</b><div>${escapeHtml(c.description || '')}</div>`);
    it.onmousedown = ev => { ev.preventDefault(); pickSlash(c); };
    menu.appendChild(it);
  });
  menu._items = items;
  menu.classList.remove('hidden');
}
function hideSlash() { $('#slash-menu').classList.add('hidden'); slashIndex = 0; }
function pickSlash(c) { $('#input').value = `/${c.name} `; hideSlash(); $('#input').focus(); autoGrow(); }

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------
async function addFiles(files) {
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    if (f.size > 8 * 1024 * 1024) { showError(`${f.name} çok büyük (en fazla 8 MB).`); continue; }
    const url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
    S.attachments.push({ url, mimeType: f.type, data: String(url).split(',')[1] });
  }
  renderAttachments();
}

function renderAttachments() {
  const box = $('#attachments');
  box.innerHTML = '';
  S.attachments.forEach((a, i) => {
    const d = el('div', 'att');
    d.innerHTML = `<img src="${a.url}"><button title="Kaldır">✕</button>`;
    d.querySelector('button').onclick = () => { S.attachments.splice(i, 1); renderAttachments(); };
    box.appendChild(d);
  });
  updateSendState();
}

// ---------------------------------------------------------------------------
// Context chip (active tab)
// ---------------------------------------------------------------------------
async function updateContextChip() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: S.windowId ?? chrome.windows.WINDOW_ID_CURRENT });
  const chip = $('#context-chip');
  if (!tab) { chip.classList.add('hidden'); return; }
  chip.classList.remove('hidden');
  chip.classList.toggle('off', !S.contextEnabled);
  $('#context-title').textContent = tab.title || tab.url;
  const fav = $('#context-favicon');
  if (tab.favIconUrl && /^https?:|^data:/.test(tab.favIconUrl)) { fav.src = tab.favIconUrl; fav.style.display = ''; } else fav.style.display = 'none';
  $('#context-toggle').textContent = S.contextEnabled ? '✕' : '＋';
  chip.title = S.contextEnabled ? 'Aktif sekme bilgisi mesajla gönderilecek (kapatmak için ✕)' : 'Sekme bağlamı kapalı (açmak için ＋)';
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
function fillSettingsUi() {
  $('#set-autoapprove').checked = !!S.settings.autoApprove;
  $('#set-context').checked = !!S.settings.attachContext;
  $('#set-cwd').value = S.settings.cwd || '';
  $('#set-instructions').value = S.settings.instructions || '';
}

function saveSettings() { chrome.storage.local.set({ settings: S.settings }); }

// ---------------------------------------------------------------------------
// Scrolling
// ---------------------------------------------------------------------------
function nearBottom() { const s = $('#scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < 120; }
function scrollToBottom(force) {
  const s = $('#scroll');
  if (force || nearBottom()) { s.style.scrollBehavior = 'auto'; s.scrollTop = s.scrollHeight; s.style.scrollBehavior = ''; }
}

function autoGrow() {
  const i = $('#input');
  i.style.height = 'auto';
  i.style.height = Math.min(i.scrollHeight, 220) + 'px';
  updateSendState();
}

// ---------------------------------------------------------------------------
// Pending prompt from context menu
// ---------------------------------------------------------------------------
async function checkPendingPrompt() {
  const { pendingPrompt } = await chrome.storage.session.get('pendingPrompt');
  if (!pendingPrompt || pendingPrompt.windowId !== S.windowId || Date.now() - pendingPrompt.at > 60000) return;
  await chrome.storage.session.remove('pendingPrompt');
  const go = () => (S.sessionId && !S.busy ? send(pendingPrompt.prompt) : setTimeout(go, 300));
  go();
}

// ---------------------------------------------------------------------------
// UI bindings
// ---------------------------------------------------------------------------
function bindUi() {
  const input = $('#input');
  input.addEventListener('input', () => { autoGrow(); updateSlash(); });
  input.addEventListener('keydown', e => {
    const menu = $('#slash-menu');
    if (!menu.classList.contains('hidden')) {
      if (e.key === 'ArrowDown') { e.preventDefault(); slashIndex = Math.min(slashIndex + 1, menu._items.length - 1); updateSlash(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); slashIndex = Math.max(slashIndex - 1, 0); updateSlash(); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); pickSlash(menu._items[slashIndex]); return; }
      if (e.key === 'Escape') { hideSlash(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    if (e.key === 'Escape' && S.busy) stop();
  });
  input.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  const composer = $('#composer');
  composer.addEventListener('dragover', e => { e.preventDefault(); composer.classList.add('drag'); });
  composer.addEventListener('dragleave', () => composer.classList.remove('drag'));
  composer.addEventListener('drop', e => { e.preventDefault(); composer.classList.remove('drag'); addFiles([...e.dataTransfer.files]); });

  $('#btn-send').onclick = () => (S.busy ? stop() : send());
  $('#btn-attach').onclick = () => $('#file-input').click();
  $('#file-input').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  $('#btn-new').onclick = () => { if (!S.busy) startNewChat(); };
  $('#btn-drawer-new').onclick = () => { closeDrawer(); if (!S.busy) startNewChat(); };
  $('#btn-history').onclick = openDrawer;
  $('#btn-close-drawer').onclick = closeDrawer;
  $('#drawer-backdrop').onclick = closeDrawer;
  $('#history-all').onchange = renderHistory;
  $('#history-search').oninput = renderHistory;

  $('#btn-account').onclick = e => { e.stopPropagation(); $('#account-pop').classList.toggle('hidden'); };
  document.addEventListener('click', e => { if (!$('#account-pop').contains(e.target) && e.target !== $('#btn-account')) $('#account-pop').classList.add('hidden'); });
  $('#btn-login').onclick = doLogin;
  $('#btn-refresh-account').onclick = refreshAccount;
  $('#btn-restart').onclick = () => { S.conn.restartAgent(); S.initialized = false; S.sessionId = null; setTimeout(startNewChat, 300); $('#account-pop').classList.add('hidden'); };
  $('#btn-retry').onclick = connect;

  $('#set-autoapprove').onchange = e => { S.settings.autoApprove = e.target.checked; saveSettings(); };
  $('#set-context').onchange = e => { S.settings.attachContext = e.target.checked; S.contextEnabled = e.target.checked; saveSettings(); updateContextChip(); };
  $('#set-cwd').onchange = e => { S.settings.cwd = e.target.value.trim(); saveSettings(); };
  $('#set-instructions').onchange = e => { S.settings.instructions = e.target.value; saveSettings(); };

  $('#context-toggle').onclick = () => { S.contextEnabled = !S.contextEnabled; updateContextChip(); };

  document.querySelectorAll('.suggestions button').forEach(b => { b.onclick = () => send(b.dataset.prompt); });

  $('#messages').addEventListener('click', e => {
    const btn = e.target.closest('.copy-code');
    if (!btn) return;
    const code = btn.closest('.code-block').querySelector('code').textContent;
    navigator.clipboard.writeText(code);
    btn.textContent = 'Kopyalandı ✓';
    setTimeout(() => { btn.textContent = 'Kopyala'; }, 1200);
  });

  const scroll = $('#scroll');
  scroll.addEventListener('scroll', () => $('#scroll-down').classList.toggle('hidden', nearBottom()));
  $('#scroll-down').onclick = () => scrollToBottom(true);

  chrome.tabs.onActivated.addListener(info => { if (info.windowId === S.windowId) updateContextChip(); });
  chrome.tabs.onUpdated.addListener((id, change, tab) => { if (tab.windowId === S.windowId && tab.active && (change.title || change.url || change.favIconUrl)) updateContextChip(); });
  chrome.runtime.onMessage.addListener(msg => { if (msg?.type === 'pending_prompt') checkPendingPrompt(); });
}

boot();
