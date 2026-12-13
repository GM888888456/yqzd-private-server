#!/usr/bin/env bash
# Build the unsigned release IPA for 遗弃之地 1.16 A1 — build17 CAVE edition
# (账号密码登录版 · build16 崩溃修复): build14 baseline + build17 cave patch.
#
# build17 fixes the build16 real-device crash (.ips incident 0802F19E, iPhone15,4
# / iOS 27.0): EXC_BAD_ACCESS — -[UIAlertController
# addTextFieldWithConfigurationHandler:] unrecognized selector. Root cause: the
# cave's objc_msgSend calls passed RAW char* strings (cave data region) as the SEL
# argument; objc lookup is pointer-keyed, so a non-interned SEL never matches ->
# doesNotRecognizeSelector. (Receiver 0x112eade00 was a valid UIAlertController and
# the method exists — purely the un-interned selector. The b13 cave never ran
# on-device before — build13/14/16 died pre-login — so this latent bug surfaced
# only when build16 finally reached the login UI.)
#   Fix (tools/patch_b17_cave.py): load each SEL from the binary's existing
#   __objc_selrefs slot (adrp+ldr; dyld-bound interned pointer) instead of the raw
#   string; msgSend path unchanged. `textFields` has no selref/stub in AppSDK, so
#   login switches to [alert valueForKey:@"textFields"] (KVC; valueForKey: selref
#   present) + the existing objectAtIndexedSubscript: stubs. Verified: gate atcf x2
#   + login vkf/text x2/class/fmt all load interned SELs; b13 features intact.
#
# Derived from tools/build_b17_cave_release_ipa.sh (build16-cave, ~95% reused).
#
# Baseline: the archived, verified build14 package (GitHub release
#   pvt-v1.0.16-b14, sha256 pinned below — 3706ecb2…).
# build17-cave versus build14:
#   1. CFBundleVersion 14 -> 17   (遗弃之地 1.16 A1 naming; BundleID and
#                                  CFBundleShortVersionString stay unchanged)
#   2. residual framework _CodeSignature stripped (unsigned input for the
#      owner's re-signing flow; same flow proven with b13/b14/b15/b16)
#   3. build17 cave patch APPLIED + VERIFIED on AppSDK (tools/patch_b17_cave.py):
#      gate 0x5E5E8 -> b 0xCBE1E8; cave = UIAlertController account+password
#      login (manual static CFString structs, getTopViewController presenter,
#      ucenter query-credential login -> pvt_send JS bridge) with interned SELs.
#      NOTE: the b14 baseline carries the build13 cave (b13==b14 AppSDK lineage
#      since b9); the b17 patch OVERWRITES that cave region with the fixed version
#      (verified: b13 cave detected -> b17 overwrite; re-apply idempotent).
# Everything else stays byte-identical to build14: main.js pristine (R1 —
# 0 __pvtBootMark, == origin/main), native mousegame-mobile binary untouched.
#
# Scope note: D1+C1+C2 are SERVER-side fixes (deployed to the VPS separately;
# C1+C2 are what make the cave account+password login authenticate correctly —
# ucenter query credentials -> stable platformId, authUser info -> stable
# token). They are not part of this client package.
#
# Output: dist/yqzd_pvt_v1.0.16_b17_cave.ipa (unsigned). Override with OUTPUT_IPA.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

INPUT="$WORK/yqzd_pvt_v1.0.16_b14.ipa"
B14="$WORK/b14"          # pristine build14 unpack (comparison reference)
B17C="$WORK/b17c"        # working copy that becomes the release IPA
OUTPUT="${OUTPUT_IPA:-$ROOT/dist/yqzd_pvt_v1.0.16_b17_cave.ipa}"
URL="https://github.com/GM888888456/AbandonedLand/releases/download/pvt-v1.0.16-b14/yqzd_pvt_v1.0.16_b14.ipa"
B14_SHA256="3706ecb259deb65d519c181d9e6fcdb54ae8c6d0583b47ea3dab5bf46e58bcbe"
LOCAL_B14="/data/ios-build/yqzd-private-server/yqzd_pvt_v1.0.16_b14.ipa"
APPSDK_REL="Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"

mkdir -p "$B14" "$B17C" "$(dirname "$OUTPUT")"
# Input: pinned URL primary; local verified archive as offline fallback.
if [ -f "$LOCAL_B14" ] && echo "$B14_SHA256  $LOCAL_B14" | sha256sum -c - >/dev/null 2>&1; then
  echo "input: using local pinned archive $LOCAL_B14 (sha256 pin verified)"
  cp "$LOCAL_B14" "$INPUT"
else
  curl -fL --retry 3 --retry-delay 2 "$URL" -o "$INPUT"
fi

# --- Integrity 7 (input pin): the input must be the exact archived build14.
echo "$B14_SHA256  $INPUT" | sha256sum -c -

unzip -q "$INPUT" -d "$B14"
APP14="$B14/Payload/mousegame-mobile.app"
test -f "$APP14/Info.plist"
test -f "$APP14/main.js"
test -f "$APP14/mousegame-mobile"
test -f "$APP14/Frameworks/AppSDK.framework/AppSDK"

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
# Same triple guard as the anonymous build16 pipeline (hard failures):
#   a) this build branch's committed main.js == origin/main's main.js,
#   b) the build14 IPA's main.js == the committed build-branch main.js,
#   c) zero __pvtBootMark tokens in both.
# (The cave patch lives in AppSDK.framework/AppSDK, NOT main.js — R1 unaffected.)
git fetch --no-tags --depth=1 origin main
git show origin/main:game-resources/Payload/main.js > "$WORK/main-origin.js"
if ! cmp -s "$ROOT/game-resources/Payload/main.js" "$WORK/main-origin.js"; then
  echo "ERROR: committed main.js differs from origin/main — cut release branch from main (8fb2486 baseline)" >&2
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
    echo "ERROR: $f carries $n __pvtBootMark marker(s); build17 must be telemetry-free (R1)" >&2
    exit 1
  fi
done
echo "R1 guard OK: main.js pristine — 0 __pvtBootMark, identical to origin/main and to the IPA"

# --- Assemble build17-cave from the pristine build14 tree.
cp -a "$B14/Payload" "$B17C/Payload"
APP17="$B17C/Payload/mousegame-mobile.app"

# CFBundleVersion 14 -> 17 (遗弃之地 1.16 A1). BundleID com.hortor.yqzd.pvt
# and ShortVersion 1.0.16 stay unchanged.
python3 - "$APP17/Info.plist" <<'PY'
import plistlib, sys
path = sys.argv[1]
with open(path, "rb") as f:
    p = plistlib.load(f)
p["CFBundleVersion"] = "17"
with open(path, "wb") as f:
    plistlib.dump(p, f, fmt=plistlib.FMT_BINARY, sort_keys=False)
print("CFBundleVersion ->", p["CFBundleVersion"])
PY

# The IPA is intentionally unsigned; the owner re-signs it with their own
# certificate (proven flow, b13/b14/b15/b16). Strip residual signatures so the
# re-signing tool starts from a clean state.
find "$APP17" -type d -name _CodeSignature -prune -exec rm -rf {} +
find "$APP17" -type f -name embedded.mobileprovision -delete

# --- Step 7: build13 cave patch (账号密码登录) — apply + verify (idempotent).
# patch_b17_cave.py is the parameterized reuse of tools/patch_build13.py:
# gate 0x5E5E8 -> b 0xCBE1E8; cave = UIAlertController account+password login
# (manual static CFString structs, getTopViewController presenter, ucenter
# query-credential login, pvt_send JS bridge). Hard requirements:
#   - cave region all-zero (clean baseline) OR byte-identical to the generated
#     b13 blob (already patched) — anything else aborts;
#   - post-apply readback verifies gate, all 5 cave function heads, the 40
#     CFString-struct + 13 block-literal bss stores, invoke constants, the
#     getTopViewController presenter, and all 15 data strings.
APPSDK17="$APP17/Frameworks/AppSDK.framework/AppSDK"
echo "--- cave patch: pre-state check ---"
python3 "$ROOT/tools/patch_b17_cave.py" --check "$APPSDK17"
echo "--- cave patch: apply (idempotent) + readback ---"
python3 "$ROOT/tools/patch_b17_cave.py" "$APPSDK17"

# --- Integrity 4: diff audit vs build14.
# Permitted deviations from build14:
#   - Info.plist (version bump 14 -> 17)
#   - AppSDK.framework/AppSDK, and ONLY within the cave patch footprint:
#       gate word [0x5E5E8, 0x5E5EC) + cave blob [0xCBE1E8, 0xCBEAE8)
#     (on the b14 input the cave is already present => AppSDK unchanged; the
#     footprint check makes a clean baseline also acceptable)
#   - signature residue may disappear
# Everything else — above all the native mousegame-mobile binary and main.js —
# must be byte-identical to build14.
(cd "$B14/Payload" && find . -type f -exec sha256sum {} + | sort -k2) > "$WORK/h14.txt"
(cd "$B17C/Payload" && find . -type f -exec sha256sum {} + | sort -k2) > "$WORK/h17.txt"
python3 - "$WORK/h14.txt" "$WORK/h17.txt" "$B14/$APPSDK_REL" "$B17C/$APPSDK_REL" <<'PY'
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
appsdk14, appsdk16 = sys.argv[3], sys.argv[4]
added = sorted(set(b) - set(a))
removed = sorted(set(a) - set(b))
changed = sorted(k for k in set(a) & set(b) if a[k] != b[k])

PLIST = "./mousegame-mobile.app/Info.plist"
MAIN = "./mousegame-mobile.app/main.js"
BIN = "./mousegame-mobile.app/mousegame-mobile"
APPSDK = "./mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"

problems = []
# The native binary must be byte-identical to build14 (cave patch is AppSDK-only).
if BIN not in a or BIN not in b:
    problems.append(f"missing native binary ({BIN in a}, {BIN in b})")
elif a[BIN] != b[BIN]:
    problems.append("native binary differs from build14 (unexpected client-side patch?)")
# main.js must be identical (R1: telemetry-free, main-branch version).
if MAIN not in a or MAIN not in b or a[MAIN] != b[MAIN]:
    problems.append("main.js differs from build14 (R1 violation)")
# Only Info.plist and the cave-patched AppSDK may change content.
for p in changed:
    if p != PLIST and p != APPSDK:
        problems.append(f"changed file outside Info.plist/AppSDK: {p}")
for p in removed:
    if not is_signature_residue(p):
        problems.append(f"removed file is not signature residue: {p}")
for p in added:
    problems.append(f"unexpected added file: {p}")

# If AppSDK changed, the delta must be confined to the cave patch footprint:
#   gate word  [0x5E5E8, 0x5E5EC)
#   cave blob  [0xCBE1E8, 0xCBEAE8)   (0xCBE1E8 + 0x900)
if a.get(APPSDK) != b.get(APPSDK):
    d14 = open(appsdk14, "rb").read()
    d16 = open(appsdk16, "rb").read()
    if len(d14) != len(d16):
        problems.append("AppSDK size changed (cave patch must not resize the binary)")
    else:
        GATE0, GATE1 = 0x5E5E8, 0x5E5EC
        CAVE0, CAVE1 = 0xCBE1E8, 0xCBEAE8
        diffs = [i for i in range(len(d14)) if d14[i] != d16[i]]
        outside = [i for i in diffs if not (GATE0 <= i < GATE1 or CAVE0 <= i < CAVE1)]
        if outside:
            problems.append(
                f"AppSDK differs outside cave footprint at {len(outside)} byte(s), "
                f"first: {hex(outside[0])}")
        else:
            print(f"AppSDK delta audit OK: {len(diffs)} byte(s) changed, all within "
                  f"gate word + cave blob footprint")

if problems:
    for p in problems:
        print("ERROR:", p, file=sys.stderr)
    sys.exit(1)
print(f"build14 diff audit OK: changed={changed} removed={len(removed)} "
      f"(all signature residue) added={len(added)}; "
      f"native binary + main.js byte-identical to build14")
PY

# --- Repackage unsigned.
rm -f "$OUTPUT"
(cd "$B17C" && zip -X -qry -y "$OUTPUT" Payload)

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
assert p.get("CFBundleVersion") == "17", p.get("CFBundleVersion")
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

# --- Step 11 (cave edition core guarantee): the FINAL artifact must carry the
# cave patch. Extract AppSDK from the shipped IPA and re-verify (hard fail).
unzip -qo "$OUTPUT" "$APPSDK_REL" -d "$WORK/final"
echo "--- final-artifact cave readback ---"
python3 "$ROOT/tools/patch_b17_cave.py" --check "$WORK/final/$APPSDK_REL"

# --- Integrity 7: checksum + sidecar for local archiving.
sha256sum "$OUTPUT" | tee "$OUTPUT.sha256"
echo
echo "Created unsigned release IPA: $OUTPUT"
echo "遗弃之地 1.16 A1 (build17-cave, 账号密码登录版 · build16 崩溃修复) — CFBundleVersion 17, BundleID com.hortor.yqzd.pvt"
echo "cave patch: gate 0x5E5E8 -> b 0xCBE1E8, UIAlertController account+password login VERIFIED in final artifact"
echo "Next: download -> re-sign with owner certificate (docs/BUILD16_PACKAGING.md §6)"
echo "      -> real-device install. Server side must already run the D1+C1+C2 stack."