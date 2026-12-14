// Browser tools executed on behalf of the agent (called through MCP -> host -> panel).
// Page-side functions passed to chrome.scripting.executeScript must be self-contained.

const touchedTabs = new Set();

// ---------------------------------------------------------------------------
// Page-side functions
// ---------------------------------------------------------------------------
function pageSnapshot(opts) {
  const { mode = 'both', maxChars = 15000, query = null } = opts || {};
  const MAX_EL = 500;
  const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,summary,label[for],[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[role=treeitem],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';

  const all = [];
  const collect = root => {
    root.querySelectorAll(SEL).forEach(el => all.push(el));
    root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) collect(el.shadowRoot); });
  };
  collect(document);

  const visible = el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity) > 0.05;
  };
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const labelOf = el => {
    const lb = el.getAttribute('aria-labelledby');
    let t = el.getAttribute('aria-label') || (lb && clean(lb.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ')));
    if (!t && el.labels && el.labels.length) t = clean(el.labels[0].innerText);
    if (!t) t = clean(el.innerText || el.textContent);
    if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.querySelector?.('img[alt]')?.alt || el.getAttribute('name') || '';
    return clean(t).slice(0, 100);
  };

  const prev = window.__agyRefs || [];
  prev.forEach(el => el && el.removeAttribute && el.removeAttribute('data-agy-ref'));
  const refs = [null];
  const lines = [];
  const seen = new Set();
  const vh = innerHeight, vw = innerWidth;
  for (const el of all) {
    if (refs.length > MAX_EL) break;
    if (seen.has(el) || !visible(el)) continue;
    // skip elements nested inside an already-listed simple control (e.g. span inside button)
    const owner = el.parentElement && el.parentElement.closest('a[href],button,summary,[role=button],[role=link],[role=option],[role=menuitem],[role=tab]');
    if (owner && seen.has(owner) && !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) continue;
    seen.add(el);
    const n = refs.length;
    refs.push(el);
    el.setAttribute('data-agy-ref', String(n));
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const type = el.getAttribute('type');
    let desc = role ? `${tag}[role=${role}]` : tag;
    if (type && tag === 'input') desc += `[type=${type}]`;
    const bits = [];
    const label = labelOf(el);
    if (tag === 'input' || tag === 'textarea') {
      if (el.placeholder) bits.push(`placeholder="${clean(el.placeholder).slice(0, 60)}"`);
      if (type === 'checkbox' || type === 'radio') bits.push(el.checked ? 'checked' : 'unchecked');
      else if (el.value) bits.push(`value="${String(el.value).slice(0, 80)}"`);
    }
    if (tag === 'select') bits.push(`selected="${clean(el.options[el.selectedIndex]?.text)}" options=[${[...el.options].slice(0, 15).map(o => clean(o.text)).join(' | ')}]`);
    if (tag === 'a') { const h = el.getAttribute('href') || ''; bits.push(`href=${h.length > 80 ? h.slice(0, 80) + '…' : h}`); }
    if (el.isContentEditable) bits.push('editable');
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') bits.push('disabled');
    if (el.getAttribute('aria-expanded')) bits.push(`expanded=${el.getAttribute('aria-expanded')}`);
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true') bits.push('selected');
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) bits.push('offscreen');
    lines.push(`[${n}] ${desc} "${label}"${bits.length ? ' ' + bits.join(' ') : ''}`);
  }
  window.__agyRefs = refs;

  let text = '';
  if (mode !== 'interactive' || query) {
    text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
  }
  const sel = clean(String(getSelection() || '')).slice(0, 2000);
  const scroll = document.scrollingElement;
  const meta = {
    url: location.href,
    title: document.title,
    viewport: `${vw}x${vh}`,
    scroll: scroll ? `${Math.round(scroll.scrollTop)}/${Math.max(0, scroll.scrollHeight - vh)}` : '0/0',
    selection: sel || undefined,
  };

  if (query) {
    const q = query.toLowerCase();
    const hits = lines.filter(l => l.toLowerCase().includes(q));
    const snippets = [];
    const lower = text.toLowerCase();
    let idx = lower.indexOf(q);
    while (idx >= 0 && snippets.length < 15) {
      snippets.push('…' + text.slice(Math.max(0, idx - 120), idx + q.length + 120).replace(/\s+/g, ' ') + '…');
      idx = lower.indexOf(q, idx + q.length);
    }
    return { meta, elements: hits.join('\n'), snippets };
  }

  return {
    meta,
    elements: mode === 'text' ? undefined : lines.join('\n'),
    text: mode === 'interactive' ? undefined : (text.length > maxChars ? text.slice(0, maxChars) + `\n…[truncated, ${text.length - maxChars} more chars]` : text),
  };
}

function pageAction(action, a) {
  const getEl = ref => {
    if (ref == null) return null;
    const el = (window.__agyRefs && window.__agyRefs[ref]) || document.querySelector(`[data-agy-ref="${ref}"]`);
    if (!el || !el.isConnected) throw new Error(`Element [${ref}] not found. Call read_page again to refresh refs.`);
    return el;
  };
  const flash = el => {
    try {
      const r = el.getBoundingClientRect();
      const d = document.createElement('div');
      d.style.cssText = `position:fixed;left:${r.left - 3}px;top:${r.top - 3}px;width:${r.width + 6}px;height:${r.height + 6}px;border:2px solid #7c5cff;border-radius:6px;box-shadow:0 0 12px #7c5cffaa;z-index:2147483647;pointer-events:none;transition:opacity .6s`;
      document.documentElement.appendChild(d);
      setTimeout(() => { d.style.opacity = '0'; }, 500);
      setTimeout(() => d.remove(), 1200);
    } catch { /* ignore */ }
  };
  const center = el => { const r = el.getBoundingClientRect(); return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; };
  const mouse = (el, type, pt, extra = {}) => {
    const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: type.endsWith('down') ? 1 : 0, pointerType: 'mouse', isPrimary: true, ...pt, ...extra }));
  };
  const keyInfo = key => {
    const map = { Enter: [13, 'Enter'], Escape: [27, 'Escape'], Tab: [9, 'Tab'], Backspace: [8, 'Backspace'], Delete: [46, 'Delete'], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'], Space: [32, 'Space'], ' ': [32, 'Space'], Home: [36, 'Home'], End: [35, 'End'], PageUp: [33, 'PageUp'], PageDown: [34, 'PageDown'] };
    const [code, c] = map[key] || [key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0, key.length === 1 ? `Key${key.toUpperCase()}` : key];
    return { key: key === 'Space' ? ' ' : key, code: c, keyCode: code, which: code };
  };
  const press = (el, key) => {
    const k = keyInfo(key);
    const opts = { bubbles: true, cancelable: true, composed: true, ...k };
    const down = new KeyboardEvent('keydown', opts);
    const notPrevented = el.dispatchEvent(down);
    if (key.length === 1 || key === 'Enter') el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
    return notPrevented;
  };
  const setNativeValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
  };
  const describe = el => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 60)}"`;

  switch (action) {
    case 'click': {
      let el, pt;
      if (a.ref != null) {
        el = getEl(a.ref);
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        pt = center(el);
        const top = document.elementFromPoint(pt.clientX, pt.clientY);
        if (top && (el.contains(top) || top.contains(el))) el = el.contains(top) ? top : el;
      } else if (a.x != null && a.y != null) {
        pt = { clientX: a.x, clientY: a.y };
        el = document.elementFromPoint(a.x, a.y);
        if (!el) throw new Error(`No element at (${a.x}, ${a.y})`);
      } else throw new Error('Provide ref or x/y');
      flash(el);
      mouse(el, 'pointerover', pt); mouse(el, 'mouseover', pt);
      mouse(el, 'pointerdown', pt); mouse(el, 'mousedown', pt);
      if (el.focus) el.focus({ preventScroll: true });
      mouse(el, 'pointerup', pt); mouse(el, 'mouseup', pt);
      if (typeof el.click === 'function') el.click(); else mouse(el, 'click', pt);
      if (a.double) { el.click?.(); mouse(el, 'dblclick', pt, { detail: 2 }); }
      return `Clicked ${describe(el)}`;
    }
    case 'hover': {
      const el = getEl(a.ref);
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const pt = center(el);
      flash(el);
      ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'].forEach(t => mouse(el, t, pt));
      return `Hovered ${describe(el)}`;
    }
    case 'type': {
      const el = getEl(a.ref);
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      flash(el);
      el.focus();
      const clear = a.clear !== false;
      if (el.isContentEditable) {
        if (clear) { document.execCommand('selectAll', false); document.execCommand('delete', false); }
        if (!document.execCommand('insertText', false, a.text)) {
          el.textContent = (clear ? '' : el.textContent) + a.text;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: a.text }));
        }
      } else if ('value' in el) {
        const value = (clear ? '' : el.value) + a.text;
        el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: a.text }));
        setNativeValue(el, value);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: a.text }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else throw new Error(`Element [${a.ref}] is not editable`);
      let note = '';
      if (a.submit) {
        const handled = !press(el, 'Enter');
        if (!handled && el.form) { el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit(); note = ' and submitted the form'; }
        else note = ' and pressed Enter';
      }
      return `Typed into ${describe(el)}${note}`;
    }
    case 'press_key': {
      const el = a.ref != null ? getEl(a.ref) : (document.activeElement || document.body);
      if (a.ref != null) el.focus?.();
      const notPrevented = press(el, a.key);
      if (a.key === 'Enter' && notPrevented && el.form && /^(INPUT)$/.test(el.tagName)) el.form.requestSubmit?.();
      return `Pressed ${a.key} on ${describe(el)}`;
    }
    case 'select_option': {
      const el = getEl(a.ref);
      if (el.tagName !== 'SELECT') throw new Error(`Element [${a.ref}] is not a <select>; click it and then click the option instead.`);
      const v = String(a.value).toLowerCase();
      const opt = [...el.options].find(o => o.value.toLowerCase() === v) || [...el.options].find(o => o.text.trim().toLowerCase() === v) || [...el.options].find(o => o.text.toLowerCase().includes(v));
      if (!opt) throw new Error(`Option "${a.value}" not found. Options: ${[...el.options].map(o => o.text.trim()).join(', ')}`);
      flash(el);
      setNativeValue(el, opt.value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return `Selected "${opt.text.trim()}"`;
    }
    case 'scroll': {
      if (a.ref != null && !a.direction) {
        const el = getEl(a.ref);
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        flash(el);
        return `Scrolled ${describe(el)} into view`;
      }
      let target = a.ref != null ? getEl(a.ref) : null;
      if (!target) {
        const se = document.scrollingElement;
        if (se && se.scrollHeight > innerHeight + 10) target = se;
        else {
          let best = null, area = 0;
          document.querySelectorAll('*').forEach(el => {
            if (el.scrollHeight > el.clientHeight + 10) {
              const s = getComputedStyle(el).overflowY;
              if (s === 'auto' || s === 'scroll') { const ar = el.clientWidth * el.clientHeight; if (ar > area) { area = ar; best = el; } }
            }
          });
          target = best || se;
        }
      }
      const amt = a.amount || Math.round((target === document.scrollingElement ? innerHeight : target.clientHeight) * 0.8);
      const d = a.direction || 'down';
      if (d === 'top') target.scrollTo({ top: 0, behavior: 'instant' });
      else if (d === 'bottom') target.scrollTo({ top: target.scrollHeight, behavior: 'instant' });
      else target.scrollBy({ top: d === 'down' ? amt : d === 'up' ? -amt : 0, left: d === 'right' ? amt : d === 'left' ? -amt : 0, behavior: 'instant' });
      return `Scrolled ${d}. Position: ${Math.round(target.scrollTop)}/${Math.max(0, target.scrollHeight - target.clientHeight)}`;
    }
    case 'has_text':
      return (document.body?.innerText || '').toLowerCase().includes(String(a.text).toLowerCase());
    case 'viewport':
      return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio };
    default:
      throw new Error(`Unknown action ${action}`);
  }
}

function pageOverlay(on) {
  const id = '__agy_overlay__';
  let el = document.getElementById(id);
  if (!on) { el?.remove(); return; }
  if (el) return;
  el = document.createElement('div');
  el.id = id;
  el.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;box-shadow:inset 0 0 0 3px #7c5cff, inset 0 0 28px #7c5cff88;border-radius:2px;animation:__agyPulse 1.6s ease-in-out infinite';
  const badge = document.createElement('div');
  badge.textContent = '✦ Antigravity bu sekmeyi kontrol ediyor';
  badge.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#1b1530ee;color:#fff;font:600 12px/1 system-ui,sans-serif;padding:8px 12px;border-radius:999px;border:1px solid #7c5cff;box-shadow:0 4px 16px #0006';
  const style = document.createElement('style');
  style.textContent = '@keyframes __agyPulse{0%,100%{opacity:.65}50%{opacity:1}}';
  el.append(style, badge);
  document.documentElement.appendChild(el);
}

// Runs in the MAIN world.
async function pageEval(code) {
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function(`return (async () => { ${code} \n})()`);
    const v = await fn();
    try { return { ok: true, value: JSON.parse(JSON.stringify(v ?? null)) }; } catch { return { ok: true, value: String(v) }; }
  } catch (e) {
    const msg = String(e && e.stack || e);
    return { ok: false, error: /unsafe-eval|Content Security Policy/i.test(msg) ? `${msg}\n(This page's Content-Security-Policy blocks eval; use read_page/click/type tools instead.)` : msg };
  }
}

// ---------------------------------------------------------------------------
// Panel-side helpers
// ---------------------------------------------------------------------------
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function resolveTab(tabId) {
  if (tabId != null) return chrome.tabs.get(tabId);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('No active tab');
  return tab;
}

function assertScriptable(tab) {
  const url = tab.url || tab.pendingUrl || '';
  if (/^(chrome|edge|about|devtools|chrome-extension|view-source):/.test(url) || url.startsWith('https://chromewebstore.google.com')) {
    throw new Error(`Cannot access this page (${url || 'unknown'}). Browser-internal pages are protected; navigate to a normal website first.`);
  }
}

async function exec(tab, func, args = [], world = 'ISOLATED') {
  assertScriptable(tab);
  touchedTabs.add(tab.id);
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args, world });
  if (!res) throw new Error('Script returned no result');
  return res.result;
}

async function waitForLoad(tabId, timeout = 15000) {
  const start = Date.now();
  await sleep(300);
  while (Date.now() - start < timeout) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return;
    if (t.status === 'complete') return;
    await sleep(250);
  }
}

function normalizeUrl(u) {
  u = String(u || '').trim();
  if (!u) throw new Error('url is required');
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(u) || u.startsWith('localhost')) return 'https://' + u.replace(/^https?:\/\//, '');
  return 'https://www.google.com/search?q=' + encodeURIComponent(u);
}

const text = t => ({ content: [{ type: 'text', text: t }] });
const json = o => text(typeof o === 'string' ? o : JSON.stringify(o, null, 2));

function formatSnapshot(s) {
  const m = s.meta;
  const parts = [`URL: ${m.url}`, `Title: ${m.title}`, `Viewport: ${m.viewport}  Scroll: ${m.scroll}`];
  if (m.selection) parts.push(`Selected text: ${m.selection}`);
  if (s.elements !== undefined) parts.push(`\n## Interactive elements\n${s.elements || '(none)'}`);
  if (s.snippets) parts.push(`\n## Text matches\n${s.snippets.join('\n') || '(none)'}`);
  if (s.text !== undefined) parts.push(`\n## Page text\n${s.text}`);
  return parts.join('\n');
}

async function afterInteraction(tab) {
  await sleep(350);
  const t = await chrome.tabs.get(tab.id).catch(() => null);
  if (t && t.status === 'loading') await waitForLoad(tab.id);
}

async function screenshot(tab) {
  if (!tab.active) {
    await chrome.tabs.update(tab.id, { active: true });
    await sleep(250);
  }
  const win = await chrome.windows.get(tab.windowId);
  if (!win.focused) { await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {}); await sleep(150); }
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  // Downscale to CSS pixels so x/y coordinates match click(x, y).
  let vp = { w: 0, h: 0 };
  try { vp = await exec(tab, pageAction, ['viewport', {}]); } catch { /* protected page */ }
  const blob = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  let w = bmp.width, h = bmp.height;
  if (vp.w && vp.w < w) { h = Math.round(h * vp.w / w); w = vp.w; }
  const MAX = 1600;
  if (w > MAX) { h = Math.round(h * MAX / w); w = MAX; }
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
  const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(out); });
  return { b64, w, h, vp };
}

// ---------------------------------------------------------------------------
// Tool dispatcher
// ---------------------------------------------------------------------------
export async function runBrowserTool(name, args = {}) {
  try {
    switch (name) {
      case 'list_tabs': {
        const tabs = await chrome.tabs.query(args.allWindows ? {} : { currentWindow: true });
        return json(tabs.map(t => ({ tabId: t.id, windowId: t.windowId, active: t.active, title: t.title, url: t.url })));
      }
      case 'read_page': {
        const tab = await resolveTab(args.tabId);
        const s = await exec(tab, pageSnapshot, [{ mode: args.mode || 'both', maxChars: args.maxChars || 15000 }]);
        return text(`Tab ${tab.id}\n` + formatSnapshot(s));
      }
      case 'find': {
        const tab = await resolveTab(args.tabId);
        const s = await exec(tab, pageSnapshot, [{ query: args.query }]);
        return text(`Tab ${tab.id}\n` + formatSnapshot(s));
      }
      case 'click': case 'type': case 'press_key': case 'select_option': case 'hover': case 'scroll': {
        const tab = await resolveTab(args.tabId);
        await exec(tab, pageOverlay, [true]);
        const msg = await exec(tab, pageAction, [name, args]);
        if (name !== 'scroll' && name !== 'hover') await afterInteraction(tab);
        const t = await chrome.tabs.get(tab.id).catch(() => tab);
        return text(`${msg}\nTab ${t.id}: ${t.title} — ${t.url}`);
      }
      case 'navigate': {
        const tab = await resolveTab(args.tabId);
        const action = args.action || (args.url ? 'goto' : 'reload');
        if (action === 'goto') await chrome.tabs.update(tab.id, { url: normalizeUrl(args.url) });
        else if (action === 'back') await chrome.tabs.goBack(tab.id);
        else if (action === 'forward') await chrome.tabs.goForward(tab.id);
        else await chrome.tabs.reload(tab.id);
        touchedTabs.add(tab.id);
        await waitForLoad(tab.id);
        const t = await chrome.tabs.get(tab.id);
        return text(`Navigated (${action}). Tab ${t.id}: ${t.title} — ${t.url}`);
      }
      case 'open_tab': {
        const t = await chrome.tabs.create({ url: normalizeUrl(args.url), active: args.active !== false });
        touchedTabs.add(t.id);
        await waitForLoad(t.id);
        const t2 = await chrome.tabs.get(t.id);
        return text(`Opened tab ${t2.id}: ${t2.title} — ${t2.url}`);
      }
      case 'switch_tab': {
        const t = await chrome.tabs.update(args.tabId, { active: true });
        await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
        return text(`Switched to tab ${t.id}: ${t.title} — ${t.url}`);
      }
      case 'close_tab': {
        await chrome.tabs.remove(args.tabId);
        touchedTabs.delete(args.tabId);
        return text(`Closed tab ${args.tabId}`);
      }
      case 'screenshot': {
        const tab = await resolveTab(args.tabId);
        const { b64, w, h, vp } = await screenshot(tab);
        return { content: [{ type: 'image', data: b64, mimeType: 'image/jpeg' }, { type: 'text', text: `Screenshot of tab ${tab.id} (${tab.url}), ${w}x${h}px${vp.w ? `, viewport ${vp.w}x${vp.h} CSS px (1 image px = ${(vp.w / w).toFixed(2)} CSS px)` : ''}.` }] };
      }
      case 'execute_js': {
        const tab = await resolveTab(args.tabId);
        const r = await exec(tab, pageEval, [String(args.code || '')], 'MAIN');
        if (!r.ok) return { content: [{ type: 'text', text: `Error: ${r.error}` }], isError: true };
        const out = typeof r.value === 'string' ? r.value : JSON.stringify(r.value, null, 2);
        return text(out.length > 20000 ? out.slice(0, 20000) + '…[truncated]' : out);
      }
      case 'wait': {
        if (args.text) {
          const tab = await resolveTab(args.tabId);
          const timeout = args.timeout || 10000;
          const start = Date.now();
          while (Date.now() - start < timeout) {
            if (await exec(tab, pageAction, ['has_text', { text: args.text }]).catch(() => false)) return text(`Text "${args.text}" appeared after ${Date.now() - start}ms`);
            await sleep(400);
          }
          return { content: [{ type: 'text', text: `Timed out after ${timeout}ms waiting for "${args.text}"` }], isError: true };
        }
        const ms = Math.min(args.ms || 1000, 30000);
        await sleep(ms);
        return text(`Waited ${ms}ms`);
      }
      default:
        return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
    }
  } catch (e) {
    return { content: [{ type: 'text', text: `Error: ${e.message || e}` }], isError: true };
  }
}

export async function clearOverlays() {
  for (const id of touchedTabs) {
    chrome.scripting.executeScript({ target: { tabId: id }, func: pageOverlay, args: [false] }).catch(() => {});
  }
  touchedTabs.clear();
}

export async function getActiveTabContext() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || (tab.url || '').startsWith(`chrome-extension://${chrome.runtime.id}/`)) return null;
  let selection = '';
  try {
    assertScriptable(tab);
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => String(getSelection() || '').trim().slice(0, 4000) });
    selection = r?.result || '';
  } catch { /* protected page */ }
  return { tabId: tab.id, title: tab.title, url: tab.url, favIconUrl: tab.favIconUrl, selection };
}
