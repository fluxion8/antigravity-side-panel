#!/usr/bin/env node
// Antigravity Side Panel — Native Messaging Host
//
// Chrome extension  <-- native messaging (stdio, length-prefixed JSON) -->  this host
// this host         <-- ACP JSON-RPC over stdio -->                         `agy acp`
// `agy acp`         <-- MCP over HTTP (127.0.0.1) -->                        this host (browser tools)
//
// The host never touches credentials: `agy` itself uses the account that is
// already signed in on this machine.

import { spawn, execFile } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER_TOOLS, SYSTEM_PROMPT } from './tools.mjs';

const HOST_VERSION = '1.0.0';
const HOME = os.homedir();
const LOG_DIR = path.join(HOME, '.gemini', 'antigravity-sidepanel');
const DEFAULT_CWD = path.join(LOG_DIR, 'workspace');
fs.mkdirSync(DEFAULT_CWD, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, 'host.log');

function log(...args) {
  try {
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Native messaging I/O
// ---------------------------------------------------------------------------
function sendToExtension(msg) {
  const json = Buffer.from(JSON.stringify(msg), 'utf8');
  // Chrome limits host->extension messages to 1 MB.
  if (json.length > 1024 * 1024 - 16) {
    log('message too large, dropping', msg.type, json.length);
    if (msg.type === 'rpc_result') {
      return sendToExtension({ type: 'rpc_result', id: msg.id, error: { message: 'Response too large' } });
    }
    return;
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

let inBuf = Buffer.alloc(0);
function listenToExtension() {
process.stdin.on('data', chunk => {
  inBuf = Buffer.concat([inBuf, chunk]);
  while (inBuf.length >= 4) {
    const len = inBuf.readUInt32LE(0);
    if (inBuf.length < 4 + len) break;
    const body = inBuf.subarray(4, 4 + len).toString('utf8');
    inBuf = inBuf.subarray(4 + len);
    let msg;
    try { msg = JSON.parse(body); } catch (e) { log('bad json from extension', e.message); continue; }
    handleExtensionMessage(msg).catch(err => log('handler error', err.stack || String(err)));
  }
});
process.stdin.on('end', () => shutdown('stdin closed'));
}

function shutdown(reason) {
  log('shutdown:', reason);
  try { agent?.proc.kill(); } catch { /* ignore */ }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Locate agy
// ---------------------------------------------------------------------------
function findAgy() {
  const candidates = [
    process.env.AGY_PATH,
    path.join(HOME, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ].filter(Boolean);
  for (const c of candidates) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ }
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const c = path.join(dir, 'agy');
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ }
  }
  return null;
}
const AGY = findAgy();

function run(cmd, args, timeout = 20000) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, env: process.env }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// ---------------------------------------------------------------------------
// Account detection (non-secret info only)
// ---------------------------------------------------------------------------
async function getAccount() {
  if (!AGY) return { installed: false };
  let email = null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(HOME, '.gemini', 'google_accounts.json'), 'utf8'));
    email = j.active || null;
  } catch { /* not present */ }
  const status = await run(AGY, ['login', '--status'], 15000);
  const signedIn = status.code === 0;
  let usage = [];
  if (signedIn) {
    const u = await run(AGY, ['usage'], 20000);
    usage = u.stdout.split('\n').map(l => l.trim().split('\t')).filter(p => p.length >= 3)
      .map(([group, label, remaining, resetAt]) => ({ group, label, remaining, resetAt }));
  }
  return { installed: true, agyPath: AGY, signedIn, email: signedIn ? email : null, usage, statusText: (status.stdout || status.stderr).trim() };
}

// ---------------------------------------------------------------------------
// MCP server (HTTP, localhost) exposing browser tools to the agent
// ---------------------------------------------------------------------------
const MCP_TOKEN = crypto.randomBytes(16).toString('hex');
const pendingToolCalls = new Map();
let toolSeq = 0;

function callBrowserTool(name, args) {
  return new Promise(resolve => {
    const callId = `t${++toolSeq}`;
    const timer = setTimeout(() => {
      pendingToolCalls.delete(callId);
      resolve({ content: [{ type: 'text', text: `Tool "${name}" timed out (is the side panel still open?)` }], isError: true });
    }, 120000);
    pendingToolCalls.set(callId, result => { clearTimeout(timer); resolve(result); });
    sendToExtension({ type: 'tool_call', callId, name, args: args || {} });
  });
}

async function handleMcp(msg) {
  const { method, params } = msg;
  switch (method) {
    case 'initialize':
      return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'browser', version: HOST_VERSION } };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: BROWSER_TOOLS };
    case 'tools/call':
      return callBrowserTool(params?.name, params?.arguments);
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

const mcpServer = http.createServer((req, res) => {
  if (!req.url.startsWith(`/mcp/${MCP_TOKEN}`)) { res.writeHead(404); return res.end(); }
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', async () => {
    let msg;
    try { msg = JSON.parse(body); } catch { res.writeHead(400); return res.end(); }
    const handleOne = async m => {
      if (m.id === undefined || m.id === null) return null; // notification
      try { return { jsonrpc: '2.0', id: m.id, result: await handleMcp(m) }; }
      catch (e) { return { jsonrpc: '2.0', id: m.id, error: { code: e.code || -32603, message: e.message } }; }
    };
    const out = Array.isArray(msg) ? (await Promise.all(msg.map(handleOne))).filter(Boolean) : await handleOne(msg);
    if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  });
});
await new Promise(r => mcpServer.listen(0, '127.0.0.1', r));
const MCP_URL = `http://127.0.0.1:${mcpServer.address().port}/mcp/${MCP_TOKEN}`;

// ---------------------------------------------------------------------------
// ACP agent process (`agy acp`)
// ---------------------------------------------------------------------------
let agent = null;

function startAgent() {
  if (!AGY) throw new Error('agy CLI bulunamadı. Antigravity CLI kurulu mu? (https://antigravity.google)');
  const proc = spawn(AGY, ['acp'], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env, cwd: DEFAULT_CWD });
  const a = { proc, seq: 0, pending: new Map(), buf: '' };
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', chunk => {
    a.buf += chunk;
    let i;
    while ((i = a.buf.indexOf('\n')) >= 0) {
      const line = a.buf.slice(0, i).trim();
      a.buf = a.buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { log('non-json from agy', line.slice(0, 200)); continue; }
      onAgentMessage(a, m);
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', d => log('agy stderr:', d.slice(0, 2000)));
  proc.on('exit', (code, signal) => {
    log('agy exited', code, signal);
    for (const [, p] of a.pending) p.reject(new Error('Antigravity süreci sonlandı'));
    a.pending.clear();
    if (agent === a) agent = null;
    sendToExtension({ type: 'agent_exit', code, signal });
  });
  proc.on('error', err => { log('spawn error', err.message); sendToExtension({ type: 'agent_exit', error: err.message }); });
  return a;
}

function onAgentMessage(a, m) {
  if (m.method && m.id !== undefined && m.id !== null) {
    // Request from agent -> client (e.g. session/request_permission)
    sendToExtension({ type: 'agent_request', id: m.id, method: m.method, params: m.params });
  } else if (m.method) {
    sendToExtension({ type: 'notification', method: m.method, params: m.params });
  } else if (m.id !== undefined && a.pending.has(m.id)) {
    const p = a.pending.get(m.id);
    a.pending.delete(m.id);
    if (m.error) p.reject(Object.assign(new Error(m.error.message || 'ACP error'), { data: m.error }));
    else p.resolve(m.result);
  }
}

function agentRequest(method, params) {
  if (!agent) agent = startAgent();
  const a = agent;
  return new Promise((resolve, reject) => {
    const id = ++a.seq;
    a.pending.set(id, { resolve, reject });
    a.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function agentWrite(obj) {
  if (!agent) return;
  agent.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
}

function decorateSessionParams(method, params = {}) {
  if (['session/new', 'session/load', 'session/resume', 'session/fork'].includes(method)) {
    const p = { ...params };
    let cwd = p.cwd || DEFAULT_CWD;
    if (cwd === '~' || cwd.startsWith('~/')) cwd = HOME + cwd.slice(1);
    try { fs.mkdirSync(cwd, { recursive: true }); } catch { /* agy will report */ }
    p.cwd = cwd;
    const extra = Array.isArray(p.mcpServers) ? p.mcpServers : [];
    p.mcpServers = [{ type: 'http', name: 'browser', url: MCP_URL, headers: [] }, ...extra.filter(s => s.name !== 'browser')];
    const append = [SYSTEM_PROMPT, p._appendSystemPrompt].filter(Boolean).join('\n\n');
    delete p._appendSystemPrompt;
    p._meta = { ...(p._meta || {}), antigravity: { ...(p._meta?.antigravity || {}), systemPrompt: { append } } };
    return p;
  }
  return params;
}

// ---------------------------------------------------------------------------
// Extension message handling
// ---------------------------------------------------------------------------
async function handleExtensionMessage(msg) {
  switch (msg.type) {
    case 'hello':
      sendToExtension({ type: 'hello', version: HOST_VERSION, agyPath: AGY, defaultCwd: DEFAULT_CWD, home: HOME, platform: process.platform });
      break;

    case 'account':
      sendToExtension({ type: 'account', requestId: msg.requestId, account: await getAccount() });
      break;

    case 'login': {
      if (!AGY) return sendToExtension({ type: 'login_done', ok: false, error: 'agy bulunamadı' });
      const r = await run(AGY, ['login'], 300000);
      sendToExtension({ type: 'login_done', ok: r.code === 0, output: (r.stdout + r.stderr).slice(-2000) });
      break;
    }

    case 'rpc': {
      try {
        const result = await agentRequest(msg.method, decorateSessionParams(msg.method, msg.params));
        sendToExtension({ type: 'rpc_result', id: msg.id, result });
      } catch (e) {
        sendToExtension({ type: 'rpc_result', id: msg.id, error: { message: e.message, data: e.data } });
      }
      break;
    }

    case 'notify': // client -> agent notification (e.g. session/cancel)
      agentWrite({ method: msg.method, params: msg.params });
      break;

    case 'agent_response': // client's answer to an agent request
      agentWrite(msg.error ? { id: msg.id, error: msg.error } : { id: msg.id, result: msg.result });
      break;

    case 'tool_result': {
      const resolve = pendingToolCalls.get(msg.callId);
      if (resolve) { pendingToolCalls.delete(msg.callId); resolve(msg.result); }
      break;
    }

    case 'restart_agent':
      try { agent?.proc.kill(); } catch { /* ignore */ }
      agent = null;
      sendToExtension({ type: 'agent_restarted' });
      break;

    default:
      log('unknown message', msg.type);
  }
}

listenToExtension();
log('host started', { agy: AGY, mcp: MCP_URL.replace(MCP_TOKEN, '***'), script: fileURLToPath(import.meta.url) });
