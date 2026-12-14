// Connection to the native host (which in turn runs `agy acp`).

export const HOST_NAME = 'com.antigravity.sidepanel';

export class AgyConnection extends EventTarget {
  constructor() {
    super();
    this.port = null;
    this.seq = 0;
    this.pending = new Map();
    this.connected = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      try {
        this.port = chrome.runtime.connectNative(HOST_NAME);
      } catch (e) {
        return reject(e);
      }
      this.port.onMessage.addListener(msg => {
        if (!settled && msg.type === 'hello') { settled = true; this.connected = true; resolve(msg); }
        this._onMessage(msg);
      });
      this.port.onDisconnect.addListener(() => {
        const err = chrome.runtime.lastError?.message || 'Native host bağlantısı kapandı';
        this.connected = false;
        for (const [, p] of this.pending) p.reject(new Error(err));
        this.pending.clear();
        if (!settled) { settled = true; reject(new Error(err)); }
        this._emit('disconnect', { error: err });
      });
      this.port.postMessage({ type: 'hello' });
    });
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  _onMessage(msg) {
    switch (msg.type) {
      case 'rpc_result': {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { data: msg.error.data }));
        else p.resolve(msg.result);
        break;
      }
      case 'account': {
        const p = this.pending.get(msg.requestId);
        if (p) { this.pending.delete(msg.requestId); p.resolve(msg.account); }
        break;
      }
      case 'notification': this._emit('notification', msg); break;
      case 'agent_request': this._emit('agent_request', msg); break;
      case 'tool_call': this._emit('tool_call', msg); break;
      case 'agent_exit': this._emit('agent_exit', msg); break;
      case 'login_done': this._emit('login_done', msg); break;
      default: break;
    }
  }

  post(msg) { this.port?.postMessage(msg); }

  rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.post({ type: 'rpc', id, method, params });
    });
  }

  notify(method, params) { this.post({ type: 'notify', method, params }); }

  respond(id, result, error) { this.post({ type: 'agent_response', id, result, error }); }

  toolResult(callId, result) { this.post({ type: 'tool_result', callId, result }); }

  account() {
    return new Promise((resolve, reject) => {
      const requestId = `acc${++this.seq}`;
      this.pending.set(requestId, { resolve, reject });
      this.post({ type: 'account', requestId });
    });
  }

  login() { this.post({ type: 'login' }); }

  restartAgent() { this.post({ type: 'restart_agent' }); }
}
