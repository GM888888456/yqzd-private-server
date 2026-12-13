#!/usr/bin/env python3
"""定位 AppSDK 内全部 *.hortorgames.com URL 字符串（偏移/长度/后续字节），
评估改指私服 http://103.149.93.127:8443 是否放得下（new<=old，null 填充）。"""
import re, sys
path = sys.argv[1] if len(sys.argv) > 1 else "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app/Frameworks/AppSDK.framework/AppSDK"
data = open(path, "rb").read()
PRIV = "http://103.149.93.127:8443"

# 匹配 https://<host>.hortorgames.com[/path]
pat = re.compile(rb"https://[a-zA-Z0-9.-]*hortorgames\.com(?:/[a-zA-Z0-9._/-]*)?")
seen = {}
for m in pat.finditer(data):
    s = m.group()
    off = m.start()
    end = m.end()
    nxt = data[end:end+1]  # 应 \x00
    # 构造私服 URL：保留 path
    full = s.decode()
    # 提取 path（第一个 / 之后）
    rest = full.split(".com", 1)[1] if ".com" in full else ""
    new = PRIV + rest
    fits = len(new) <= len(s)
    seen.setdefault(s.decode(), []).append((off, len(s), nxt == b"\x00", fits, len(new)))

print(f"{'URL':62} {'off':>9} {'len':>4} {'null':>5} {'fits':>5} {'newlen':>6}")
for url, occ in sorted(seen.items()):
    for (off, ln, isnull, fits, newlen) in occ:
        print(f"{url:62} {hex(off):>9} {ln:>4} {str(isnull):>5} {str(fits):>5} {newlen:>6}")
print(f"\n总计 {sum(len(v) for v in seen.values())} 处 URL，{len(seen)} 种")
nofit = [u for u,occ in seen.items() for (o,l,n,f,nl) in occ if not f]
print("放不下需特殊处理:", nofit if nofit else "无（全部可原地改写+null填充）")
nonull = [(u,o) for u,occ in seen.items() for (o,l,n,f,nl) in occ if not n]
print("后续非 \\x00（需确认）:", nonull if nonull else "无")