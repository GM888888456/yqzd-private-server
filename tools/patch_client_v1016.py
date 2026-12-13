#!/usr/bin/env python3
"""遗弃之地 v1.0.16 瘦客户端 -> 私服版 patch（最终形态，替代单机 v7）
靶子: /data/ios-build/yqzd_official/v_pvt_work_x1016（x_v1016 副本）

改动:
  A. env.js       : APP_SERVER / APP_SERVER_AUDIT / APP_CDN / APP_CDNS -> 私服（游戏服+资源+audit 统一）
  B. settings.json: assets.server (remoteServerAddress) -> 私服（远程 bundle 基址）
  C. Info.plist   : CFBundleIdentifier -> com.hortor.yqzd.pvt（与官方共存）
                    CFBundleShortVersionString -> 1.0.16, CFBundleVersion -> bump（更新可识别）
  D. AppSDK       : HTAFNetworkReachabilityManager 三函数机器码 patch（v7 同款，双保险防设备 reachability 弹窗）
                    isReachable / networkReachabilityStatus / startMonitoring（地址由 tools/find_reachability2.py 定位，字节断言）
  E. bundleID 引用扫描: keychain access group / UserDefaults suite / 存档路径 等硬编码引用报告

私服地址经 SERVER_URL 注入（默认 http://103.149.93.127:8443）。
"""
import sys, os, json, re, plistlib

ROOT = "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app"
SERVER_URL = os.environ.get("SERVER_URL", "http://103.149.93.127:8443").rstrip("/")
# 资源基址（remote bundle）: <SERVER>/ios/  （客户端拼 remote/<bundle>/cc.config.<ver>.json）
RES_BASE = SERVER_URL + "/ios/"
NEW_BUNDLE_ID = "com.hortor.yqzd.pvt"
NEW_SHORT_VER = "1.0.16"
NEW_BUILD_VER = os.environ.get("BUILD_VER", "1")

hits = []
def patch_file(path, old, new, label, expect=1, binary=False):
    if binary:
        data = open(path, "rb").read()
        ob, nb = old.encode(), new.encode()
    else:
        data = open(path, encoding="utf-8").read()
        ob, nb = old, new
    c = data.count(ob)
    if c != expect:
        print(f"[FAIL] {label}: 命中 {c} 处（期望 {expect}）"); sys.exit(1)
    out = data.replace(ob, nb)
    mode = "wb" if binary else "w"
    kw = {} if binary else {"encoding": "utf-8"}
    open(path, mode, **kw).write(out)
    hits.append(label); print(f"[OK]   {label}: {c} 处")

# ---------------- A. env.js ----------------
envjs = os.path.join(ROOT, "hortor/env.js")
patch_file(envjs, "env.APP_SERVER = 'https://sw-yqzd-ios.hortorgames.com';",
           f"env.APP_SERVER = '{SERVER_URL}';", "A1 env APP_SERVER -> 私服")
patch_file(envjs, "env.APP_SERVER_AUDIT = 'https://sw-yqzd-ios-audit.hortorgames.com';",
           f"env.APP_SERVER_AUDIT = '{SERVER_URL}';", "A2 env APP_SERVER_AUDIT -> 私服")
patch_file(envjs, "env.APP_CDN = 'https://sw-yqzd-res.hortorgames.com/ios';",
           f"env.APP_CDN = '{SERVER_URL}/ios';", "A3 env APP_CDN -> 私服")
patch_file(envjs, 'env.APP_CDNS = ["https://sw-yqzd-res-v1.hortorgames.com/ios"];',
           f'env.APP_CDNS = ["{SERVER_URL}/ios"];', "A4 env APP_CDNS -> 私服")

# ---------------- B. settings assets.server (remoteServerAddress) ----------------
settings = os.path.join(ROOT, "src/settings.674c3.json")
s = json.load(open(settings, encoding="utf-8"))
old_server = s["assets"]["server"]
s["assets"]["server"] = RES_BASE
json.dump(s, open(settings, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
hits.append(f"B1 settings assets.server {old_server} -> {RES_BASE}")
print(f"[OK]   B1 settings assets.server -> {RES_BASE}")

# ---------------- C. Info.plist bundleID + 版本 ----------------
plist_path = os.path.join(ROOT, "Info.plist")
with open(plist_path, "rb") as f: pl = plistlib.load(f)
old_bid = pl.get("CFBundleIdentifier"); old_sv = pl.get("CFBundleShortVersionString"); old_bv = pl.get("CFBundleVersion")
pl["CFBundleIdentifier"] = NEW_BUNDLE_ID
pl["CFBundleShortVersionString"] = NEW_SHORT_VER
pl["CFBundleVersion"] = NEW_BUILD_VER
# ATS 已 NSAllowsArbitraryLoads=true（http/ws 直连私服放行），无需再改
with open(plist_path, "wb") as f: plistlib.dump(pl, f)
hits.append(f"C1 CFBundleIdentifier {old_bid} -> {NEW_BUNDLE_ID}")
hits.append(f"C2 CFBundleShortVersionString {old_sv} -> {NEW_SHORT_VER}")
hits.append(f"C3 CFBundleVersion {old_bv} -> {NEW_BUILD_VER}")
print(f"[OK]   C  Info.plist bundleID={NEW_BUNDLE_ID} shortVer={NEW_SHORT_VER} buildVer={NEW_BUILD_VER} (ATS 已允许任意加载)")

# ---------------- D. AppSDK native reachability patch ----------------
appsdk = os.path.join(ROOT, "Frameworks/AppSDK.framework/AppSDK")
data = bytearray(open(appsdk, "rb").read())
# v1016 定位（tools/find_reachability2.py，字节与 v7 完全一致）
PATCHES = [
    ("isReachable", 0x82294, bytes.fromhex("f4 4f be a9 fd 7b 01 a9".replace(" ", "")),
     bytes.fromhex("20 00 80 52 c0 03 5f d6".replace(" ", "")), "mov w0,#1; ret"),
    ("networkReachabilityStatus", 0x82754, bytes.fromhex("00 04 40 f9 c0 03 5f d6".replace(" ", "")),
     bytes.fromhex("40 00 80 52 c0 03 5f d6".replace(" ", "")), "mov w0,#2; ret"),
    ("startMonitoring", 0x82304, bytes.fromhex("ff 83 03 d1".replace(" ", "")),
     bytes.fromhex("c0 03 5f d6".replace(" ", "")), "ret"),
]
for name, off, old, new, effect in PATCHES:
    cur = bytes(data[off:off+len(old)])
    if cur != old:
        print(f"[FAIL] D {name}: 偏移 {hex(off)} 字节不匹配\n  期望 {old.hex(' ')}\n  实际 {cur.hex(' ')}"); sys.exit(1)
    data[off:off+len(old)] = new
    hits.append(f"D {name}@{hex(off)} -> {effect}")
    print(f"[OK]   D {name}@{hex(off)}: {old.hex(' ')} -> {new.hex(' ')}  ({effect})")
open(appsdk, "wb").write(bytes(data))

# ---------------- E. bundleID 硬编码引用扫描 ----------------
print("\n=== E. bundleID / 存档容器 引用扫描 ===")
scan_dirs = ["hortor", "src", "assets"]
bid_refs = []
for d in scan_dirs:
    dp = os.path.join(ROOT, d)
    for base, _, files in os.walk(dp):
        for fn in files:
            fp = os.path.join(base, fn)
            try:
                if os.path.getsize(fp) > 8_000_000: continue
                txt = open(fp, "rb").read()
            except Exception: continue
            for m in re.finditer(rb"com\.hortor\.yqzd[A-Za-z0-9._]*", txt):
                bid_refs.append((os.path.relpath(fp, ROOT), m.group().decode()))
if bid_refs:
    from collections import Counter
    for ref, cnt in Counter(bid_refs).most_common(20):
        print(f"  {cnt}x  {ref[1]}  @ {ref[0]}")
else:
    print("  JS/plist 内无硬编码 com.hortor.yqzd 引用（bundleID 仅 Info.plist 定义）")
print("  注: AppSDK 原生层 keychain access group / UserDefaults suite 若硬编码旧 bid，")
print("      因私服版与官方 bid 不同 -> 存档容器天然隔离（互不干扰），签名对 bid 不敏感。")

print(f"\n写入完成: {len(hits)} 处 patch")
for h in hits: print("  -", h)