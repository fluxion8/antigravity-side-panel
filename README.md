<div align="center">

<img src="extension/icons/icon128.png" width="88" alt="logo">

# Antigravity Side Panel

**ChatGPT tarzı Chrome yan paneli — bilgisayarınızdaki Antigravity hesabıyla çalışır ve sekmelerinizi kontrol edebilir.**

A ChatGPT-style Chrome side panel powered by your locally installed **Antigravity CLI (`agy`)** — with model selection and full browser-tab control.

[Türkçe](#-türkçe) · [English](#-english)

<img src="docs/screenshot-chat.png" width="380" alt="screenshot">

</div>

---

## 🇹🇷 Türkçe

### Nedir?

Chrome'un sağ panelinde açılan, ChatGPT benzeri bir sohbet arayüzü. API anahtarı istemez: bilgisayarınızda kurulu
**Antigravity CLI (`agy`)** hangi hesapla giriş yaptıysa onu **otomatik algılar** ve kullanır.

Ajan, sohbet ettiğiniz sırada **sekmelerinizi görebilir ve kontrol edebilir**: sayfayı okur, tıklar, form doldurur,
gezinir, yeni sekme açar, ekran görüntüsü alır…

Mimari [codeg](https://github.com/spacering-net/codeg) ile aynı fikre dayanır: ajanla
**[Agent Client Protocol (ACP)](https://agentclientprotocol.com)** üzerinden konuşulur (`agy acp`).

### Özellikler

- 💬 ChatGPT benzeri arayüz (açık/koyu tema), akışlı yanıtlar, Markdown, kopyalanabilir kod blokları
- 👤 Oturum açık Antigravity hesabını otomatik algılama + kalan kota gösterimi
- 🧠 Model seçimi (Gemini, Claude, …), düşünme seviyesi ve mod (Default / Accept edits / Auto / Plan) — liste `agy`'den dinamik gelir
- 🌐 Sekme kontrolü: `list_tabs`, `read_page`, `find`, `click`, `type`, `press_key`, `select_option`, `hover`, `scroll`, `navigate`, `open_tab`, `switch_tab`, `close_tab`, `screenshot`, `execute_js`, `wait`
- 🟣 Ajan bir sekmeyi kontrol ederken sayfada görünür çerçeve ve rozet
- 🔐 İzin istekleri (İzin ver / Reddet), düşünce süreci, araç kartları, plan görünümü
- 🗂️ Sohbet geçmişi (Antigravity oturumları) — kaldığınız yerden devam
- ⌨️ `/` slash komutları (`/goal`, `/plan`, skill'ler…)
- 📎 Görsel ekleme (yapıştır / sürükle-bırak)
- 📄 Aktif sekme bağlamı (başlık, URL, seçili metin) mesaja otomatik eklenir
- 🖱️ Sağ tık menüsü: “Antigravity'ye sor”, “Bu sayfayı özetle”

### Gereksinimler

- macOS veya Linux
- Chrome 116+ (veya Brave, Edge, Chromium, Arc, Vivaldi)
- [Node.js](https://nodejs.org) 18+
- [Antigravity CLI](https://antigravity.google) kurulu ve giriş yapılmış (`agy login`)

### Kurulum

```bash
git clone https://github.com/<kullanici-adi>/antigravity-side-panel.git
cd antigravity-side-panel
./install.sh
```

1. `chrome://extensions` → **Geliştirici modu**nu açın
2. **Paketlenmemiş öğe yükle** → `extension` klasörünü seçin
3. Araç çubuğundaki ✦ simgesine tıklayın veya **⌘⇧Y** (Windows/Linux: **Ctrl+Shift+Y**)

`install.sh`, Chrome'un eklentiyle yerel `agy` arasında köprü kurmasını sağlayan **native messaging host**'u kaydeder.
Eklenti kimliği `manifest.json` içindeki `key` sayesinde sabittir, bu yüzden ek ayar gerekmez.
Kaldırmak için: `./install.sh --uninstall`

### Ayarlar

Sağ üstteki avatara tıklayın:

| Ayar | Açıklama |
| --- | --- |
| Tarayıcı araçlarını otomatik onayla | Kapalıysa her sekme işlemi için izin sorulur |
| Aktif sekme bilgisini mesaja ekle | Varsayılan: açık |
| Çalışma klasörü | Ajanın dosya/terminal işlemleri için klasör (varsayılan `~/.gemini/antigravity-sidepanel/workspace`) |
| Ek sistem talimatı | Her yeni sohbete eklenir |

### Sorun giderme

- **“Kurulum gerekli” ekranı** → `./install.sh` çalıştırıp paneli yeniden açın. Node sürümünü/yolunu değiştirirseniz tekrar çalıştırın.
- **Loglar** → `~/.gemini/antigravity-sidepanel/host.log` (köprü) ve `~/.gemini/antigravity-cli/log/` (agy)
- `chrome://` sayfaları ve Chrome Web Store tarayıcı tarafından korunur; araçlar orada çalışmaz.
- `execute_js`, `unsafe-eval`'e izin vermeyen CSP'li sitelerde çalışmaz; ajan diğer araçlarla devam eder.

---

## 🇬🇧 English

### What is it?

A ChatGPT-like chat UI in Chrome's side panel. No API key needed: it **automatically uses whatever account your local
Antigravity CLI (`agy`) is signed in with**. While you chat, the agent can **see and control your tabs** — read pages,
click, fill forms, navigate, open tabs, take screenshots and more.

Like [codeg](https://github.com/spacering-net/codeg), it talks to the agent over the
**[Agent Client Protocol (ACP)](https://agentclientprotocol.com)** (`agy acp`).

### How it works

```mermaid
flowchart LR
  P["Side panel UI"] -- "Native Messaging" --> H["Local bridge<br/>host/agy-host.mjs"]
  H -- "ACP JSON-RPC (stdio)" --> A["agy acp<br/>(signed-in account)"]
  A -- "MCP over HTTP (127.0.0.1)" --> H
  H -- "tool_call" --> P
  P -- "chrome.tabs / chrome.scripting" --> T["Your tabs"]
```

1. The side panel connects to a small Node.js **native messaging host**.
2. The host spawns **`agy acp`** and relays ACP JSON-RPC (sessions, prompts, streaming updates, permission requests).
3. The host also exposes a local **MCP server** (`browser`, bound to `127.0.0.1` with a random token) that is passed to
   every ACP session. When the agent calls a browser tool, the host forwards it to the panel, which executes it via
   `chrome.tabs` / `chrome.scripting` and returns the result.

**Credentials are never read or stored by the extension.** Account info is shown using `agy login --status`,
`agy usage` and the active e-mail in `~/.gemini/google_accounts.json`.

### Features

- Streaming chat with Markdown and code blocks, light/dark theme
- Auto-detected Antigravity account and quota
- Model, thinking-level and mode pickers (populated dynamically from `agy`)
- Browser tools: `list_tabs`, `read_page`, `find`, `click`, `type`, `press_key`, `select_option`, `hover`, `scroll`, `navigate`, `open_tab`, `switch_tab`, `close_tab`, `screenshot`, `execute_js`, `wait`
- Visible overlay on tabs being controlled by the agent
- Permission prompts, thinking blocks, tool-call cards, plans
- Conversation history (resume Antigravity sessions)
- Slash commands, image attachments, active-tab context, context-menu shortcuts

### Requirements

- macOS or Linux, Chrome 116+ (or another Chromium browser)
- Node.js 18+
- [Antigravity CLI](https://antigravity.google), signed in (`agy login`)

### Install

```bash
git clone https://github.com/<your-username>/antigravity-side-panel.git
cd antigravity-side-panel
./install.sh
```

Then open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the `extension` folder.
Open the panel with the toolbar icon or **⌘⇧Y / Ctrl+Shift+Y**. Uninstall the host with `./install.sh --uninstall`.

### Project structure

```
extension/
  manifest.json              MV3, side panel, native messaging
  background.js              Opens the panel, context menus
  sidepanel/
    sidepanel.html/.css/.js  Chat UI + ACP client
    native.js                Native host connection
    browser-tools.js         Tab-control tools
    markdown.js              Dependency-free Markdown renderer
host/
  agy-host.mjs               Native host: agy acp bridge + MCP (HTTP) server
  tools.mjs                  Browser tool definitions + system prompt
install.sh                   Registers the native messaging host
scripts/make-icons.mjs       Icon generator
```

No build step and no npm dependencies.

### Security notes

- Browser tools act on your real, logged-in browser. Keep **auto-approve browser tools** off if you want to confirm every action.
- The MCP server listens only on `127.0.0.1`, on a random port, behind a random per-process token.
- Only this extension's ID is allowed to start the native host (`allowed_origins`).
- Clicks and typing are DOM events (`isTrusted = false`); a few sites may ignore them.

### Disclaimer

This is an unofficial community project. It is not affiliated with or endorsed by Google. “Antigravity” is used only to
describe compatibility with the Antigravity CLI.

### License

[MIT](LICENSE)
