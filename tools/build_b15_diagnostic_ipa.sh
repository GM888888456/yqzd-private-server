#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

INPUT="$WORK/yqzd_pvt_v1.0.16_b14.ipa"
UNPACK="$WORK/unpacked"
OUTPUT="$ROOT/dist/yqzd_pvt_v1.0.16_b15_diag.ipa"
URL="https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b14/yqzd_pvt_v1.0.16_b14.ipa"

mkdir -p "$UNPACK" "$ROOT/dist"
curl -fL --retry 3 --retry-delay 2 "$URL" -o "$INPUT"
unzip -q "$INPUT" -d "$UNPACK"

APP="$UNPACK/Payload/mousegame-mobile.app"
test -f "$APP/Info.plist"
test -f "$APP/main.js"

# Verify this is the expected v1.0.16 private-server build14 package.
python3 - "$APP/Info.plist" <<'PY'
import plistlib, sys
with open(sys.argv[1], "rb") as f:
    p = plistlib.load(f)
assert p.get("CFBundleIdentifier") == "com.hortor.yqzd.pvt", p.get("CFBundleIdentifier")
assert p.get("CFBundleShortVersionString") == "1.0.16", p.get("CFBundleShortVersionString")
print("Input IPA identity:", p.get("CFBundleIdentifier"), p.get("CFBundleShortVersionString"), p.get("CFBundleVersion"))
PY

# Guard against applying this patch to a different main.js than the archived source.
git fetch --no-tags --depth=1 origin main
git show origin/main:game-resources/Payload/main.js > "$WORK/main-original.js"
unzip -p "$INPUT" Payload/mousegame-mobile.app/main.js > "$WORK/main-from-ipa.js"
cmp "$WORK/main-original.js" "$WORK/main-from-ipa.js"

cp "$ROOT/game-resources/Payload/main.js" "$APP/main.js"
python3 - "$APP/Info.plist" <<'PY'
import plistlib, sys
path = sys.argv[1]
with open(path, "rb") as f:
    p = plistlib.load(f)
p["CFBundleVersion"] = "15"
with open(path, "wb") as f:
    plistlib.dump(p, f, fmt=plistlib.FMT_BINARY, sort_keys=False)
PY

# The IPA is intentionally unsigned; the owner must re-sign it with their own certificate.
find "$APP" -type d -name _CodeSignature -prune -exec rm -rf {} +
find "$APP" -type f -name embedded.mobileprovision -delete

rm -f "$OUTPUT"
(cd "$UNPACK" && zip -X -qry -y "$OUTPUT" Payload)
unzip -t "$OUTPUT" >/dev/null
echo "Created unsigned diagnostic IPA: $OUTPUT"
sha256sum "$OUTPUT"
