#!/usr/bin/env python3
"""build 6 修复包（证据驱动的 Phase4 最小化修复，客户端侧）。

背景（Phase2/3 实锤）：
  私服 manifest 旧行为 404+JSON 体 -> hortor/load-manifest.js 的 fetch 不检查 v.ok
  -> 404 体被 v.json() 解析成 {error:...}（truthy）-> main.js onPostBaseInitDelegate
  -> Object.keys(overrideSettings.bundleVers) 对 undefined 抛 TypeError
  -> AsyncDelegate.dispatch 的 Promise.all reject -> cc.game.init() 链 reject
  -> cc.game.run() 永不执行 -> 游戏卡死无法初始化（弹窗之外的第二故障）。

本脚本 4 处修改（每处断言命中数==1 + 字节回读；全程二进制安全，不改行尾）：
  J1 hortor/load-manifest.js : fetch 后检查 v.ok，非 2xx throw -> catch 重试 -> 最终 null
                               -> delegate `if (!overrideSettings) return` 干净退出（用内置 settings）
  J2 main.js                 : delegate 守卫加 !overrideSettings.bundleVers（崩溃点直接防御，
                               任何畸形 manifest 都不再触发 TypeError）
  N1 AppSDK                  : 3 处 http://（非 https，build2 的 28 URL patch 只匹配 https://）
                               残留官方 host 原地改写指私服 + null 填充 + 回读
  V1 Info.plist              : CFBundleVersion 5 -> 6
"""
import sys, subprocess, re

ROOT = "/data/ios-build/yqzd_official/v_pvt_work_x1016_b6/Payload/mousegame-mobile.app"
PRIV = "http://103.149.93.127:8443"

def patch_text(path, pairs, js_check=True):
    data = open(path, "rb").read()
    for old, new, label in pairs:
        o, n = old.encode(), new.encode()
        c = data.count(o)
        if c != 1:
            print(f"[FAIL] {label}: 命中 {c}（期望 1）"); sys.exit(1)
        data = data.replace(o, n)
        print(f"[OK]   {label}")
    open(path, "wb").write(data)
    chk = open(path, "rb").read()
    for old, new, label in pairs:
        if new.encode() not in chk:
            print(f"[回读FAIL] {label}"); sys.exit(1)
    if js_check and path.endswith(".js"):
        r = subprocess.run(["node", "--check", path], capture_output=True, text=True)
        if r.returncode != 0:
            print(f"[FAIL] node --check {path}:\n{r.stderr[:500]}"); sys.exit(1)
        print(f"       回读 OK + node --check 语法 OK")
    else:
        print(f"       回读 OK（{len(chk)} 字节）")

# ---- J1 load-manifest.js: v.ok 检查 ----
patch_text(f"{ROOT}/hortor/load-manifest.js", [(
    ".then(function (v) { return v.json(); })",
    ".then(function (v) { if (!v.ok) throw new Error(\"manifest http \" + v.status); return v.json(); })",
    "J1 load-manifest v.ok 检查",
)])

# ---- J2 main.js: delegate 守卫（单行匹配，避开 CRLF）----
patch_text(f"{ROOT}/main.js", [(
    "if (!overrideSettings) return;",
    "if (!overrideSettings || !overrideSettings.bundleVers) return;",
    "J2 main.js delegate bundleVers 守卫",
)], js_check=True)

# ---- N1 AppSDK: 3 处 http:// 残留 ----
appsdk = f"{ROOT}/Frameworks/AppSDK.framework/AppSDK"
data = bytearray(open(appsdk, "rb").read())
resid_urls = [
    "http://platform-apm-test.hortorgames.com",
    "http://platform-apm-dev.hortorgames.com",
    "http://ucenter-app-admin-test.hortorgames.com/ucenter-app-admin/v1/account",
]
for old in resid_urls:
    rest = old.split(".com", 1)[1]
    new = (PRIV + rest).encode()
    ob = old.encode()
    c = bytes(data).count(ob)
    if c != 1:
        print(f"[FAIL] N1 {old}: 命中 {c}（期望 1）"); sys.exit(1)
    i = bytes(data).find(ob)
    data[i:i+len(ob)] = new + b"\x00" * (len(ob) - len(new))
    print(f"[OK]   N1 {old} -> {PRIV + rest} (len {len(ob)} -> {len(new)}+nul)")
open(appsdk, "wb").write(bytes(data))
chk = open(appsdk, "rb").read()
for old in resid_urls:
    rest = old.split(".com", 1)[1]
    if (PRIV + rest).encode() not in chk or old.encode() in chk:
        print(f"[回读FAIL] N1 {old}"); sys.exit(1)
resid = re.findall(rb"https?://[a-zA-Z0-9.-]*hortorgames\.com", chk)
print(f"       回读 OK；AppSDK 残留 hortorgames URL: {len(resid)}")
if resid:
    for r in resid[:5]: print("       残留:", r.decode())

# ---- V1 Info.plist: CFBundleVersion 5 -> 6 ----
patch_text(f"{ROOT}/Info.plist", [(
    "<key>CFBundleVersion</key>\n\t<string>5</string>",
    "<key>CFBundleVersion</key>\n\t<string>6</string>",
    "V1 CFBundleVersion 5->6",
)], js_check=False)

print("\nbuild 6 客户端 patch 全部完成 ✓")