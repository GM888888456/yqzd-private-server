#!/usr/bin/env python3
"""AppSDK 原生层全部 *.hortorgames.com URL -> 私服（连接门/平台登录门真指向私服）。
逐字符串原地改写：https://<host>[/path] -> http://103.149.93.127:8443[/path]，null 填充（new<=old 已核验）。
覆盖 HSDK 平台登录门（ucenter/platform/kms/sapi）+ 推送/客服/政策 + 官网，杜绝任何残留官方服请求。
字节级回读验证。SERVER_URL 可注入（默认 http://103.149.93.127:8443）。"""
import re, sys, os
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
PRIV = os.environ.get("SERVER_URL", "http://103.149.93.127:8443").rstrip("/")
data = bytearray(open(path, "rb").read())
pat = re.compile(rb"https://[a-zA-Z0-9.-]*hortorgames\.com(?:/[a-zA-Z0-9._/-]*)?")

patched = []
for m in list(pat.finditer(bytes(data))):
    s = m.group(); off = m.start(); ln = len(s)
    full = s.decode()
    rest = full.split(".com", 1)[1] if ".com" in full else ""
    new = (PRIV + rest).encode()
    assert len(new) <= ln, f"放不下: {full} ({len(new)}>{ln})"
    # 原地改写 + null 填充到原长度
    data[off:off+ln] = new + b"\x00" * (ln - len(new))
    patched.append((full, off, ln, PRIV + rest))

open(path, "wb").write(bytes(data))
print(f"改写 {len(patched)} 处 URL -> {PRIV}")
# 字节回读验证
chk = open(path, "rb").read()
ok = 0
for (old, off, ln, new) in patched:
    seg = chk[off:off+ln]
    if seg.startswith(new.encode()) and seg[len(new):] == b"\x00" * (ln - len(new)):
        ok += 1
    else:
        print(f"  [回读FAIL] {old} @{hex(off)}: {seg[:40]}")
# 确认无残留 https://...hortorgames.com
resid = pat.findall(chk)
print(f"回读验证: {ok}/{len(patched)} 命中；残留官方 URL: {len(resid)}")
for r in resid[:5]: print("  残留:", r.decode())