#!/usr/bin/env bash
# Build the unsigned release IPA for 遗弃之地 1.16 A1 (build16, 正式可玩版).
#
# Derived from tools/build_b15_diagnostic_ipa.sh (diagnostic pipeline, ~90% reused).
#
# Baseline: the archived, verified build14 package (GitHub release
#   pvt-v1.0.16-b14, sha256 pinned below — rollback baseline 3706ecb2…).
# build16 changes exactly two things versus build14:
#   1. CFBundleVersion 14 -> 16   (遗弃之地 1.16 A1 naming; BundleID and
#                                  CFBundleShortVersionString stay unchanged)
#   2. residual framework _CodeSignature stripped (unsigned input for the
#      owner's re-signing flow; same flow proven with b13/b14/b15)
# Nothing else changes: main.js stays the pristine main-branch version
# (R1 — no client boot telemetry in build16), and every other file, including
# the native mousegame-mobile binary, is byte-identical to build14.
#
# Scope note: D1+C1+C2 + persistence (PR #1/#3/#4 stack) are SERVER-side
# fixes deployed to the VPS separately; they are not part of this client
# package. A1/A2 SIGKILL fixes are NOT included (pending real-device
# diagnosis); if diagnosis shows a native-binary fix is required, a separate
# patch_build16 pipeline must be built first (see docs/BUILD16_PACKAGING.md).
#
# Output: dist/yqzd_pvt_v1.0.16_b16.ipa (unsigned). Override with OUTPUT_IPA.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

INPUT="$WORK/yqzd_pvt_v1.0.16_b14.ipa"
B14="$WORK/b14"          # pristine build14 unpack (comparison reference)
B16="$WORK/b16"          # working copy that becomes the release IPA
OUTPUT="${OUTPUT_IPA:-$ROOT/dist/yqzd_pvt_v1.0.16_b16.ipa}"
URL="https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b14/yqzd_pvt_v1.0.16_b14.ipa"
B14_SHA256="3706ecb259deb65d519c181d9e6fcdb54ae8c6d0583b47ea3dab5bf46e58bcbe"

mkdir -p "$B14" "$B16" "$(dirname "$OUTPUT")"
curl -fL --retry 3 --retry-delay 2 "$URL" -o "$INPUT"

# --- Integrity 7 (input pin): the input must be the exact archived build14.
echo "$B14_SHA256  $INPUT" | sha256sum -c -

unzip -q "$INPUT" -d "$B14"
APP14="$B14/Payload/mousegame-mobile.app"
test -f "$APP14/Info.plist"
test -f "$APP14/main.js"
test -f "$APP14/mousegame-mobile"

# Baseline identity: must be the v1.0.16 private-server build, version 14.
python3 - "$APP14/Info.plist" <<'PY'
import plistlib, sys
with open(sys.argv[1], "rb") as f:
    p = plistlib.load(f)
assert p.get("CFBundleIdentifier") == "com.hortor.yqzd.pvt", p.get("CFBundleIdentifier")
assert p.get("CFBundleShortVersionString") == "1.0.16", p.get("CFBundleShortVersionString")
assert p.get("CFBundleVersion") == "14", p.get("CFBundleVersion")
assert p.get("CFBundleExecutable") == "mousegame-mobile", p.get("CFBundleExecutable")
print("build14 baseline identity OK:", p["CFBundleIdentifier"],
      p["CFBundleShortVersionString"], p["CFBundleVersion"])
PY

# --- R1 guard: main.js must be the pristine, telemetry-free version.
# The diagnostic build carried 15 __pvtBootMark tokens in main.js; build16
# reverts to the main-branch file. Requirements, all hard failures:
#   a) this build branch's committed main.js == origin/main's main.js
#      (release/b16-playable must be cut from the main baseline),
#   b) the build14 IPA's main.js == the committed build-branch main.js
#      (no diagnostic build leaked into the input),
#   c) zero __pvtBootMark tokens in both.
git fetch --no-tags --depth=1 origin main
git show origin/main:game-resources/Payload/main.js > "$WORK/main-origin.js"
if ! cmp -s "$ROOT/game-resources/Payload/main.js" "$WORK/main-origin.js"; then
  echo "ERROR: committed main.js differs from origin/main — cut release/b16-playable from main (712368a baseline)" >&2
  exit 1
fi
unzip -p "$INPUT" Payload/mousegame-mobile.app/main.js > "$WORK/main-from-ipa.js"
if ! cmp -s "$ROOT/game-resources/Payload/main.js" "$WORK/main-from-ipa.js"; then
  echo "ERROR: IPA main.js != committed build-branch main.js (diagnostic build? refusing to package)" >&2
  exit 1
fi
for f in "$ROOT/game-resources/Payload/main.js" "$WORK/main-from-ipa.js"; do
  n=$(grep -c "__pvtBootMark" "$f" || true)
  if [ "$n" -ne 0 ]; then
    echo "ERROR: $f carries $n __pvtBootMark marker(s); build16 must be telemetry-free (R1)" >&2
    exit 1
  fi
done
echo "R1 guard OK: main.js pristine — 0 __pvtBootMark, identical to origin/main and to the IPA"

# --- Assemble build16 from the pristine build14 tree.
cp -a "$B14/Payload" "$B16/Payload"
APP16="$B16/Payload/mousegame-mobile.app"

# CFBundleVersion 14 -> 16 (遗弃之地 1.16 A1). BundleID com.hortor.yqzd.pvt
# and ShortVersion 1.0.16 stay unchanged.
python3 - "$APP16/Info.plist" <<'PY'
import plistlib, sys
path = sys.argv[1]
with open(path, "rb") as f:
    p = plistlib.load(f)
p["CFBundleVersion"] = "16"
with open(path, "wb") as f:
    plistlib.dump(p, f, fmt=plistlib.FMT_BINARY, sort_keys=False)
print("CFBundleVersion ->", p["CFBundleVersion"])
PY

# The IPA is intentionally unsigned; the owner re-signs it with their own
# certificate (proven flow, b13/b14/b15). Strip residual signatures so the
# re-signing tool starts from a clean state.
find "$APP16" -type d -name _CodeSignature -prune -exec rm -rf {} +
find "$APP16" -type f -name embedded.mobileprovision -delete

# --- Integrity 4: diff audit vs build14.
# build16 contains no client-side fixes, so the ONLY permitted deviations from
# build14 are: Info.plist (version bump) and stripped signature residue.
# Everything else — above all the native mousegame-mobile binary and main.js —
# must be byte-identical to build14.
(cd "$B14/Payload" && find . -type f -exec sha256sum {} + | sort -k2) > "$WORK/h14.txt"
(cd "$B16/Payload" && find . -type f -exec sha256sum {} + | sort -k2) > "$WORK/h16.txt"
python3 - "$WORK/h14.txt" "$WORK/h16.txt" <<'PY'
import sys

def load(path):
    hashes = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            h, _, name = line.rstrip("\n").partition("  ")
            hashes[name] = h
    return hashes

def is_signature_residue(p):
    return ("_CodeSignature" in p or p.endswith("CodeResources")
            or p.endswith("embedded.mobileprovision"))

a, b = load(sys.argv[1]), load(sys.argv[2])
added = sorted(set(b) - set(a))
removed = sorted(set(a) - set(b))
changed = sorted(k for k in set(a) & set(b) if a[k] != b[k])

PLIST = "./mousegame-mobile.app/Info.plist"
MAIN = "./mousegame-mobile.app/main.js"
BIN = "./mousegame-mobile.app/mousegame-mobile"

problems = []
# The native binary must be byte-identical to build14 (no binary patch in b16).
if BIN not in a or BIN not in b:
    problems.append(f"missing native binary ({BIN in a}, {BIN in b})")
elif a[BIN] != b[BIN]:
    problems.append("native binary differs from build14 (unexpected client-side patch?)")
# main.js must be identical (R1: telemetry-free, main-branch version).
if MAIN not in a or MAIN not in b or a[MAIN] != b[MAIN]:
    problems.append("main.js differs from build14 (R1 violation)")
# Only Info.plist may change content; only signature residue may disappear.
for p in changed:
    if p != PLIST:
        problems.append(f"changed file outside Info.plist: {p}")
for p in removed:
    if not is_signature_residue(p):
        problems.append(f"removed file is not signature residue: {p}")
for p in added:
    problems.append(f"unexpected added file: {p}")

if problems:
    for p in problems:
        print("ERROR:", p, file=sys.stderr)
    sys.exit(1)
print(f"build14 diff audit OK: changed={changed} removed={len(removed)} "
      f"(all signature residue) added={len(added)}; "
      "native binary + main.js byte-identical to build14")
PY

# --- Repackage unsigned.
rm -f "$OUTPUT"
(cd "$B16" && zip -X -qry -y "$OUTPUT" Payload)

# --- Integrity 1: archive integrity.
unzip -t "$OUTPUT" >/dev/null
echo "zip integrity OK: $OUTPUT"

# --- Integrity 2: final plist assertions (read back from the built artifact).
unzip -p "$OUTPUT" Payload/mousegame-mobile.app/Info.plist > "$WORK/final.plist"
python3 - "$WORK/final.plist" <<'PY'
import plistlib, sys
with open(sys.argv[1], "rb") as f:
    p = plistlib.load(f)
assert p.get("CFBundleIdentifier") == "com.hortor.yqzd.pvt", p.get("CFBundleIdentifier")
assert p.get("CFBundleShortVersionString") == "1.0.16", p.get("CFBundleShortVersionString")
assert p.get("CFBundleVersion") == "16", p.get("CFBundleVersion")
assert p.get("CFBundleExecutable") == "mousegame-mobile", p.get("CFBundleExecutable")
print("final plist OK:", p["CFBundleIdentifier"],
      p["CFBundleShortVersionString"], p["CFBundleVersion"])
PY

# --- Integrity 5: unsigned confirmation (no signature residue in the artifact).
unzip -l "$OUTPUT" | grep -E "_CodeSignature|embedded\.mobileprovision" && {
  echo "ERROR: signature residue found in built IPA" >&2; exit 1; } || true
echo "unsigned OK: no _CodeSignature / embedded.mobileprovision in artifact"

# --- Integrity 6: client entry syntax (artifact-level). The CI node-checks
# workflow runs the authoritative `node --check` on the release branch.
unzip -p "$OUTPUT" Payload/mousegame-mobile.app/main.js > "$WORK/main-final.js"
if command -v node >/dev/null 2>&1; then
  node --check "$WORK/main-final.js"
  echo "node --check OK: packaged main.js syntax valid"
else
  echo "note: node not available here; syntax check covered by CI node-checks"
fi

# --- Integrity 7: checksum + sidecar for local archiving.
sha256sum "$OUTPUT" | tee "$OUTPUT.sha256"
echo
echo "Created unsigned release IPA: $OUTPUT"
echo "遗弃之地 1.16 A1 (build16) — CFBundleVersion 16, BundleID com.hortor.yqzd.pvt"
echo "Next: download -> re-sign with owner certificate (docs/BUILD16_PACKAGING.md §6)"
echo "      -> real-device install. Server side must already run the PR #1/#3/#4 stack."