// Browser tool definitions exposed to the Antigravity agent over MCP.
// They are executed inside the Chrome extension (side panel).

const tabId = { type: 'integer', description: 'Target tab id. Omit to use the active tab of the side panel window.' };
const ref = { type: 'integer', description: 'Element reference number from the latest read_page result, e.g. 12 for [12].' };

export const BROWSER_TOOLS = [
  {
    name: 'list_tabs',
    description: 'List open tabs in the current browser window (id, title, url, active flag).',
    inputSchema: { type: 'object', properties: { allWindows: { type: 'boolean', description: 'Include tabs from every window.' } } },
  },
  {
    name: 'read_page',
    description: 'Read the content of a tab. Returns the URL, title, readable text and a numbered list of visible interactive elements like [12] button "Sign in". Use these numbers as `ref` for click/type/select. Call again after the page changes, refs are refreshed on every call.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId,
        mode: { type: 'string', enum: ['both', 'interactive', 'text'], description: 'What to return. Default "both".' },
        maxChars: { type: 'integer', description: 'Max characters of page text to return (default 15000).' },
      },
    },
  },
  {
    name: 'find',
    description: 'Search the page for visible text or elements (case-insensitive). Returns matching interactive refs and text snippets.',
    inputSchema: { type: 'object', properties: { tabId, query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'click',
    description: 'Click an element by ref (from read_page). Alternatively pass x/y viewport coordinates (CSS pixels) taken from a screenshot.',
    inputSchema: { type: 'object', properties: { tabId, ref, x: { type: 'number' }, y: { type: 'number' }, double: { type: 'boolean' } } },
  },
  {
    name: 'type',
    description: 'Type text into an input, textarea, select-like or contenteditable element identified by ref. Works with React/Vue inputs.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId, ref,
        text: { type: 'string' },
        clear: { type: 'boolean', description: 'Clear existing value first (default true).' },
        submit: { type: 'boolean', description: 'Press Enter / submit the form after typing.' },
      },
      required: ['ref', 'text'],
    },
  },
  {
    name: 'press_key',
    description: 'Press a keyboard key (e.g. "Enter", "Escape", "Tab", "ArrowDown", "Backspace") on the focused element or on ref.',
    inputSchema: { type: 'object', properties: { tabId, ref, key: { type: 'string' } }, required: ['key'] },
  },
  {
    name: 'select_option',
    description: 'Choose an option in a <select> element by its value or visible label.',
    inputSchema: { type: 'object', properties: { tabId, ref, value: { type: 'string' } }, required: ['ref', 'value'] },
  },
  {
    name: 'hover',
    description: 'Move the mouse over an element (dispatches mouseover/mouseenter).',
    inputSchema: { type: 'object', properties: { tabId, ref }, required: ['ref'] },
  },
  {
    name: 'scroll',
    description: 'Scroll the page or an element. direction: up|down|left|right|top|bottom. Or pass ref to scroll that element into view.',
    inputSchema: { type: 'object', properties: { tabId, ref, direction: { type: 'string', enum: ['up', 'down', 'left', 'right', 'top', 'bottom'] }, amount: { type: 'integer', description: 'Pixels, default ~80% of viewport.' } } },
  },
  {
    name: 'navigate',
    description: 'Navigate a tab to a URL, or go back/forward/reload. Waits for the page to load.',
    inputSchema: {
      type: 'object',
      properties: { tabId, url: { type: 'string' }, action: { type: 'string', enum: ['goto', 'back', 'forward', 'reload'], description: 'Default "goto".' } },
    },
  },
  {
    name: 'open_tab',
    description: 'Open a new tab with the given URL. Returns the new tab id.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' }, active: { type: 'boolean', description: 'Focus the tab (default true).' } }, required: ['url'] },
  },
  {
    name: 'switch_tab',
    description: 'Activate (focus) a tab by id.',
    inputSchema: { type: 'object', properties: { tabId }, required: ['tabId'] },
  },
  {
    name: 'close_tab',
    description: 'Close a tab by id.',
    inputSchema: { type: 'object', properties: { tabId }, required: ['tabId'] },
  },
  {
    name: 'screenshot',
    description: 'Capture a screenshot of the visible part of a tab (the tab is focused first). Returns an image.',
    inputSchema: { type: 'object', properties: { tabId } },
  },
  {
    name: 'execute_js',
    description: 'Run JavaScript in the page (main world) and return the JSON-serialisable result of the last expression / returned value. Use for things the other tools cannot do. The code is wrapped in an async function body, so use `return`.',
    inputSchema: { type: 'object', properties: { tabId, code: { type: 'string' } }, required: ['code'] },
  },
  {
    name: 'wait',
    description: 'Wait for some milliseconds, or until the given text appears on the page (timeout ms, default 10000).',
    inputSchema: { type: 'object', properties: { tabId, ms: { type: 'integer' }, text: { type: 'string' }, timeout: { type: 'integer' } } },
  },
];

export const SYSTEM_PROMPT = `# Chrome side panel context
You are running inside a Chrome extension side panel ("Antigravity Side Panel"), chatting with the user next to the web page they are viewing.
You can see and control the user's browser tabs through the MCP server named "browser" (tools: ${BROWSER_TOOLS.map(t => t.name).join(', ')}).
- Each user message may start with a [Browser context] block describing the active tab (id, title, url) and any selected text. Use it to understand what "this page" refers to.
- To answer questions about a page, call read_page first. To act on a page, call read_page to get element refs, then click/type/etc. Re-read the page after it changes.
- Prefer these browser tools over your own built-in browser agent when the user talks about their tabs or "this page", because these act on the user's real, logged-in Chrome.
- Use screenshot when visual layout matters. Avoid destructive actions (purchases, deleting data, sending messages) unless the user clearly asked for them.
- Reply in the same language as the user. Keep answers well formatted with Markdown.

## Browser tool signatures (you can call them directly via call_mcp_tool with ServerName "browser"; no need to read their schema files first)
${BROWSER_TOOLS.map(t => `- ${t.name}(${Object.entries(t.inputSchema.properties || {}).map(([k, v]) => `${k}${(t.inputSchema.required || []).includes(k) ? '' : '?'}: ${v.enum ? v.enum.join('|') : v.type}`).join(', ')}): ${t.description.split('. ')[0].replace(/\.$/, '')}.`).join('\n')}`;
