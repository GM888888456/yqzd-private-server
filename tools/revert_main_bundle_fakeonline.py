#!/usr/bin/env python3
"""v1016 main bundle JS 假在线 patch 反向回退（强制 cave 弹窗）。
靶: resources/main/index.6585a.js
精确反转 tools/patch_main_bundle_fakeonline.py 的 6 处补丁（A/B/C/D/E1/E2），
回退到 build14 原始版（fakeonline 假成功调用 = 0）。
"""
import sys, subprocess

F = "/data/ios-build/yqzd-private-server/resources/main/index.6585a.js"
src = open(F, encoding="utf-8").read()
orig = len(src)
hits = []

def unpatch(new, old, label, expect=1):
    global src
    c = src.count(new)
    if c != expect:
        print(f"[FAIL] {label}: 命中 {c}（期望 {expect}）"); sys.exit(1)
    src = src.replace(new, old)
    hits.append(label); print(f"[OK]   {label}: {c} 处")

# A waitForNetworkReady 恢复真实网络检查
unpatch("(a=!0,!a)", "(a=0!==s.getNetworkType(),!a)", "A waitForNetworkReady 恢复")
# B getNetworkType bridge 恢复真实桥接
unpatch('getNetworkType:()=>(M("device.getNetworkType"),Promise.resolve(1))',
        'getNetworkType:()=>(M("device.getNetworkType"),l?Promise.resolve():d||u||c||t.isMT||m||w?HSDK.getNetworkType():Promise.reject(null))',
        "B getNetworkType 恢复真实桥接")
# C weakLogin 恢复真实调用（失败不再假成功）
unpatch('this.encryptUserInfo=await o.user.weakLogin(t).catch((()=>({encryptCombUser:"pvt_fake_comb",platformId:"pvt_fake_user"})))',
        "this.encryptUserInfo=await o.user.weakLogin(t)",
        "C weakLogin 恢复真实调用")
# D HSDK.init 恢复真实 init（不再提前返回假 initResult）
unpatch("async init(){try{this.initResult={rawInfo:{},channel:0};if(this.initResult)return this.initResult;var e;let s=globalThis.HSDK.initPromise;",
        "async init(){try{var e;let s=globalThis.HSDK.initPromise;",
        "D HSDK.init 恢复真实 init")
# E1 getLoginInfo 恢复真实调用
unpatch('getLoginInfo(){return o.getLoginInfo().catch((()=>({platformId:"pvt_fake_user",rawInfo:{}})))}',
        "getLoginInfo(){return o.getLoginInfo()}",
        "E1 getLoginInfo 恢复真实调用")
# E2 getPlatformLoginInfo 恢复真实调用
unpatch('getPlatformLoginInfo(){return o.getLoginInfo().catch((()=>({platformId:"pvt_fake_user",rawInfo:{}})))}',
        "getPlatformLoginInfo(){return o.getLoginInfo()}",
        "E2 getPlatformLoginInfo 恢复真实调用")

# 验证: fakeonline 假成功调用 = 0
leftover = src.count("pvt_fake")
print(f"\n残留 pvt_fake: {leftover} 处（期望 0）")
if leftover != 0:
    print("[FAIL] 仍有 pvt_fake 残留"); sys.exit(1)

open(F, "w", encoding="utf-8").write(src)
print(f"写入: {orig} -> {len(src)} 字节 ({len(src)-orig:+d})")

# node --check 整包语法校验
r = subprocess.run(["node", "--check", F], capture_output=True, text=True)
if r.returncode == 0:
    print("node --check: 语法 OK ✓")
else:
    print("node --check: 语法错误 ✗\n", r.stderr[:800]); sys.exit(1)

print("\n回退完成: fakeonline 假成功调用 = 0")