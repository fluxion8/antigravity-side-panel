#!/usr/bin/env bash
# Installs the native messaging host so the Chrome extension can talk to the
# locally installed Antigravity CLI (`agy`).
#
#   ./install.sh            -> install for every Chromium browser found
#   ./install.sh --uninstall
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_NAME="com.antigravity.sidepanel"
HOST_DIR="$ROOT/host"
WRAPPER="$HOST_DIR/agy-host-launcher.sh"

case "$(uname -s)" in
  Darwin)
    BASES=(
      "$HOME/Library/Application Support/Google/Chrome"
      "$HOME/Library/Application Support/Google/Chrome Beta"
      "$HOME/Library/Application Support/Google/Chrome Canary"
      "$HOME/Library/Application Support/Chromium"
      "$HOME/Library/Application Support/BraveSoftware/Brave-Browser"
      "$HOME/Library/Application Support/Microsoft Edge"
      "$HOME/Library/Application Support/Arc/User Data"
      "$HOME/Library/Application Support/Vivaldi"
    ) ;;
  Linux)
    BASES=(
      "$HOME/.config/google-chrome"
      "$HOME/.config/google-chrome-beta"
      "$HOME/.config/chromium"
      "$HOME/.config/BraveSoftware/Brave-Browser"
      "$HOME/.config/microsoft-edge"
      "$HOME/.config/vivaldi"
    ) ;;
  *) echo "Desteklenmeyen işletim sistemi: $(uname -s)"; exit 1 ;;
esac

if [[ "${1:-}" == "--uninstall" ]]; then
  for b in "${BASES[@]}"; do rm -f "$b/NativeMessagingHosts/$HOST_NAME.json"; done
  rm -f "$WRAPPER"
  echo "Kaldırıldı."
  exit 0
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "❌ Node.js bulunamadı (>= 18 gerekli). https://nodejs.org"
  exit 1
fi
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 18 )); then
  echo "❌ Node.js $NODE_MAJOR çok eski, >= 18 gerekli."
  exit 1
fi

AGY_BIN="$(command -v agy || true)"
[[ -z "$AGY_BIN" && -x "$HOME/.local/bin/agy" ]] && AGY_BIN="$HOME/.local/bin/agy"
if [[ -z "$AGY_BIN" ]]; then
  echo "⚠️  agy (Antigravity CLI) bulunamadı. Kurulumdan sonra paneli yeniden açın."
fi

# Extension id is derived from the "key" in manifest.json, so it is stable.
EXT_ID="$("$NODE_BIN" -e '
const fs=require("fs"),c=require("crypto");
const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const h=c.createHash("sha256").update(Buffer.from(m.key,"base64")).digest("hex").slice(0,32);
process.stdout.write([...h].map(x=>String.fromCharCode(97+parseInt(x,16))).join(""));
' "$ROOT/extension/manifest.json")"

# Chrome starts native hosts with a minimal PATH, so pin absolute paths.
cat > "$WRAPPER" <<EOF
#!/usr/bin/env bash
export PATH="$(dirname "$NODE_BIN"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:\$PATH"
${AGY_BIN:+export AGY_PATH="$AGY_BIN"}
exec "$NODE_BIN" "$HOST_DIR/agy-host.mjs" "\$@"
EOF
chmod +x "$WRAPPER"

MANIFEST=$(cat <<EOF
{
  "name": "$HOST_NAME",
  "description": "Antigravity Side Panel native host (bridges Chrome to agy acp)",
  "path": "$WRAPPER",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF
)

installed=0
for b in "${BASES[@]}"; do
  if [[ -d "$b" ]]; then
    mkdir -p "$b/NativeMessagingHosts"
    printf '%s\n' "$MANIFEST" > "$b/NativeMessagingHosts/$HOST_NAME.json"
    echo "✅ $b"
    installed=$((installed+1))
  fi
done
if (( installed == 0 )); then
  echo "❌ Desteklenen bir Chromium tarayıcı profili bulunamadı."
  exit 1
fi

[[ -f "$ROOT/extension/icons/icon128.png" ]] || "$NODE_BIN" "$ROOT/scripts/make-icons.mjs"

cat <<EOF

Kurulum tamamlandı.
  Uzantı kimliği : $EXT_ID
  Node           : $NODE_BIN
  agy            : ${AGY_BIN:-bulunamadı}

Sonraki adımlar:
  1. chrome://extensions → "Geliştirici modu"nu açın
  2. "Paketlenmemiş öğe yükle" → $ROOT/extension
  3. Araç çubuğundaki ✦ simgesine tıklayın (veya ⌘⇧Y)
EOF
