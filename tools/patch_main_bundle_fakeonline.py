#!/usr/bin/env python3
"""v1016 main bundle JS 假在线 patch（v6 式，belt-and-suspenders 第 4 层）。
靶: resources/main/index.6585a.js（私服资源下发，本地覆盖 CDN）
5 处:
  A waitForNetworkReady  : 0!==s.getNetworkType() -> !0        （网络等待恒过，不进等待循环）
  B getNetworkType bridge : 整个三元 -> Promise.resolve(1)      （网络类型恒 LAN=1 在线）
  C weakLogin            : .catch(假 encryptUserInfo)           （平台弱登录失败时假成功）
  D HSDK.init            : 提前返回假 initResult                （HSDK 初始化假成功，绕过原生 init）
  E getLoginInfo         : .catch(假 platformId)                （平台登录信息假成功）
每处断言命中数；改完 node --check 整包语法校验。
"""
import sys, subprocess, os
F = "/data/ios-build/yqzd-private-server/resources/main/index.6585a.js"
src = open(F, encoding="utf-8").read()
orig = len(src)
hits = []
def patch(old, new, label, expect=1):
    global src
    c = src.count(old)
    if c != expect:
        print(f"[FAIL] {label}: 命中 {c}（期望 {expect}）"); sys.exit(1)
    src = src.replace(old, new)
    hits.append(label); print(f"[OK]   {label}: {c} 处")

# A waitForNetworkReady 恒过
patch("(a=0!==s.getNetworkType(),!a)", "(a=!0,!a)", "A waitForNetworkReady 恒过")
# B getNetworkType bridge 恒 LAN
patch('getNetworkType:()=>(M("device.getNetworkType"),l?Promise.resolve():d||u||c||t.isMT||m||w?HSDK.getNetworkType():Promise.reject(null))',
      'getNetworkType:()=>(M("device.getNetworkType"),Promise.resolve(1))',
      "B getNetworkType 恒 LAN(1)")
# C weakLogin 假成功（失败时返回假 encryptUserInfo）
patch("this.encryptUserInfo=await o.user.weakLogin(t)",
      'this.encryptUserInfo=await o.user.weakLogin(t).catch((()=>({encryptCombUser:"pvt_fake_comb",platformId:"pvt_fake_user"})))',
      "C weakLogin 假成功")
# D HSDK.init 假成功（提前返回假 initResult，绕过原生 init/onLogout/onShow）
patch("async init(){try{var e;let s=globalThis.HSDK.initPromise;",
      "async init(){try{this.initResult={rawInfo:{},channel:0};if(this.initResult)return this.initResult;var e;let s=globalThis.HSDK.initPromise;",
      "D HSDK.init 假成功")
# E getLoginInfo / getPlatformLoginInfo 假成功
patch("getLoginInfo(){return o.getLoginInfo()}",
      'getLoginInfo(){return o.getLoginInfo().catch((()=>({platformId:"pvt_fake_user",rawInfo:{}})))}',
      "E1 getLoginInfo 假成功")
patch("getPlatformLoginInfo(){return o.getLoginInfo()}",
      'getPlatformLoginInfo(){return o.getLoginInfo().catch((()=>({platformId:"pvt_fake_user",rawInfo:{}})))}',
      "E2 getPlatformLoginInfo 假成功")

open(F, "w", encoding="utf-8").write(src)
print(f"\n写入: {orig} -> {len(src)} 字节 (+{len(src)-orig})")

# node --check 整包语法校验
r = subprocess.run(["node", "--check", F], capture_output=True, text=True)
if r.returncode == 0:
    print("node --check: 语法 OK ✓")
else:
    print("node --check: 语法错误 ✗\n", r.stderr[:800]); sys.exit(1)