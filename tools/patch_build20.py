#!/usr/bin/env python3
"""build20 — 修 build19 真机闪退（190156.ips）：cave 函数尾声 `add wsp`（32 位）破坏 SP 高 32 位。

根因（190156.ips + AppSDK 逐指令 + 指令编码溯源实锤）：
  build19 修掉 KSCrash __bss 重叠后，被掩盖的原始崩溃现身：主线程 T0
  pc=AppSDK+0xa9ba4 = BTHttpManager httpPOST block_invoke_2 尾声
  `ldp x29,x30,[sp,#0x30]`，far=0x6d1fa340=sp+0x30（Translation fault，未映射低 4GB）。
  现场：sp=0x6d1fa310、fp=0x16d1fa340 —— fp 表明 block 入口 sp=0x16d1fa310（真实主线程栈），
  崩溃时 sp 高 32 位被清零（0x16d1fa310 -> 0x6d1fa310），即"写 WSP 零扩展"特征。

  溯源：cave 4 个函数（pvt_gate 0xCBE1E8 / pvt_login_invoke 0xCBE47C /
  pvt_cancel_invoke 0xCBE5CC / pvt_send 核心 0xCBE610）的尾声复位指令全部是
  `add wsp, wsp, #imm`（sf=0，32 位！写 WSP 把 SP 高 32 位清零），而非 `add sp, sp, #imm`
  （sf=1，64 位）。来源：patch_build13.py 编码器 `add_sp()` base 误用 0x11000000
  （32 位 ADD），正确应为 0x91000000（64 位）；同文件 `sub_sp()` 用 0xD1000000（64 位，正确）。
  崩溃链：官方平台死 -> httpPOST 失败回调 -> finished block 尾调用链 ->
  pushLoginVCisOutOPen(0x5E5E8) -> b pvt_gate(0xCBE1E8) -> gate present 登录 UI 后尾声
  `add wsp,wsp,#0x40`（0xCBE474）把 sp 高 32 位清零 -> ret 回 block 0xa9b98 ->
  block 尾声 ldp x29,x30,[sp,#0x30] 读 0x6d1fa340 -> EXC_BAD_ACCESS。
  数值核对：gate 帧 sp=0x16d1fa2d0，+0x40 零扩展 = 0x6d1fa310 = .ips sp ✓；
  far = sp+0x30 = 0x6d1fa340 = .ips far ✓；lr=0xa9ba0 = 0xa9b9c bl release 的返回地址 ✓。

  build13-18 期间该 bug 一直在（gate 一运行、一返回就坏 sp），但 build16-18 的崩溃被
  KSCrash _g_userInfoJSON=0xd 二次崩溃掩盖（见 build19 报告）；build19 搬走重叠结构体后
  KSCrash 报告写入器恢复正常，本崩溃才以完整 .ips 现身。**pre-existing（build13 引入），
  非 build19 修复引入；build19 的 __bss 修复本身有效（报告写入器已正常）。**

  其余 9 个 cave CFString 结构体（n=0..n=7 @0x1B4F680-0x1B4F77F、n=10 'textFields'
  @0x1B4F7C0-0x1B4F7DF）与 3 个静态 block（0x1B4F600-0x1B4F66F）经全二进制
  adrp#0x1b4f000 引用扫描确认仅 cave 代码引用、无全局重叠（0x1B4F7B0/0x1B4F7B9 为
  厂商代码对 KSCrash 全局的正常引用，build19 后 cave 已不写），build20 不搬动。

补丁位点（4 处，均 cave 区尾声，仅 sf 位 0->1，imm/Rn/Rd 不变）：
  0xCBE474  0x110103FF -> 0x910103FF  add sp,sp,#0x40  (pvt_gate 尾声)
  0xCBE5C4  0x110183FF -> 0x910183FF  add sp,sp,#0x60  (pvt_login_invoke 尾声)
  0xCBE608  0x1100C3FF -> 0x9100C3FF  add sp,sp,#0x30  (pvt_cancel_invoke 尾声)
  0xCBE6F4  0x110183FF -> 0x910183FF  add sp,sp,#0x60  (pvt_send 核心尾声)
  + Info.plist CFBundleVersion 19 -> 20

安全机制：输入 sha256 核对 / UUID 校验 / 环境断言（hook 0x5E5E8 与 gate 序言在位）/
原始字节逐点校验 / 写入后重解码 + capstone 交叉反汇编 / 判别性 sp 演算（修复前复现
.ips 的 sp，修复后复位）/ 全文件 diff 仅限 16 字节 / 幂等三态 / JSON+TXT 报告。
"""
from __future__ import annotations
import argparse, hashlib, json, plistlib, struct, sys, zipfile
from datetime import datetime, timezone
from pathlib import Path

APP_PATH = 'Payload/mousegame-mobile.app'
APPSDK_REL = f'{APP_PATH}/Frameworks/AppSDK.framework/AppSDK'
PLIST_REL = f'{APP_PATH}/Info.plist'
EXPECT_UUID = '7d109872-7f16-38ed-98fb-791c5e964f89'
EXPECT_INPUT_SHA = '1d733739e279b4505d67d5b5dacac23612834f1d342cf293db0d89734aa2ae8b'

# (file_offset, original_word, new_word, description)
PATCHES = [
    (0xCBE474, 0x110103FF, 0x910103FF, "add wsp->add sp,sp,#0x40  (pvt_gate epilogue)"),
    (0xCBE5C4, 0x110183FF, 0x910183FF, "add wsp->add sp,sp,#0x60  (pvt_login_invoke epilogue)"),
    (0xCBE608, 0x1100C3FF, 0x9100C3FF, "add wsp->add sp,sp,#0x30  (pvt_cancel_invoke epilogue)"),
    (0xCBE6F4, 0x110183FF, 0x910183FF, "add wsp->add sp,sp,#0x60  (pvt_send core epilogue)"),
]

# 环境断言：hook 与 gate 序言必须在位（确认补丁打在正确二进制/布局上）
ENV_CHECKS = [
    (0x5E5E8, 0x14317F00, "hook: pushLoginVC 0x5E5E8 = b #0xCBE1E8 (gate)"),
    (0xCBE1E8, 0xD10103FF, "gate prologue: sub sp,sp,#0x40"),
    (0xCBE478, 0xD65F03C0, "gate epilogue ret"),
    (0xCBE5C8, 0xD65F03C0, "login_invoke epilogue ret"),
    (0xCBE60C, 0xD65F03C0, "cancel_invoke epilogue ret"),
    (0xCBE6F8, 0xD65F03C0, "pvt_send epilogue ret"),
]


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def find_appsdk_uuid(d: bytes) -> str | None:
    ncmds, = struct.unpack_from('<I', d, 16)
    off = 32
    for _ in range(ncmds):
        cmd, cmdsize = struct.unpack_from('<II', d, off)
        if cmd == 0x1B:
            u = d[off+8:off+24]
            return '%s-%s-%s-%s-%s' % (u[0:4].hex(), u[4:6].hex(), u[6:8].hex(),
                                        u[8:10].hex(), u[10:12].hex() + u[12:16].hex() + u[16:20].hex() + u[20:24].hex())
        off += cmdsize
    return None


def disasm_word(word: int, addr: int) -> str:
    try:
        from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
        md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
        ins = list(md.disasm(struct.pack('<I', word), addr))
        return f"{ins[0].mnemonic} {ins[0].op_str}" if ins else "<decode-fail>"
    except Exception as e:
        return f"<capstone-err {e}>"


def sp_arithmetic_check() -> dict:
    """判别性验证：用 190156.ips 的现场数值演算修复前/后的 sp。

    现场：block 入口 sp=0x16d1fa310（fp=0x16d1fa340=入口sp-0x10 反推），
    finished block 尾调用链 -> gate（0xCBE1E8，sub sp,#0x40 -> 帧 sp=0x16d1fa2d0），
    gate 尾声 add imm 复位。
    """
    entry_sp = 0x16D1FA310          # block 入口 sp（= 调用 gate 时的 sp，尾调用链不改 sp）
    gate_frame_sp = entry_sp - 0x40  # gate: sub sp,sp,#0x40
    out = {}
    for name, word in [('orig_0xCBE474', 0x110103FF), ('fixed_0xCBE474', 0x910103FF)]:
        sf = (word >> 31) & 1
        imm = (word >> 10) & 0xFFF
        if sf == 0:  # 32 位：结果零扩展到高 64 位
            res = (gate_frame_sp + imm) & 0xFFFFFFFF
        else:        # 64 位：完整保留
            res = gate_frame_sp + imm
        out[name] = {'decodes': disasm_word(word, 0xCBE474), 'sf': sf,
                     'result_sp': hex(res), 'matches_ips_sp': res == 0x6D1FA310}
    out['ips_sp'] = '0x6d1fa310'
    out['ips_far'] = '0x6d1fa340'
    out['verdict'] = ('修复前复现 .ips sp（0x6d1fa310，未映射->尾声 ldp Translation fault）；'
                      '修复后 sp 复位 0x16d1fa310，尾声 ldp [sp,#0x30]=0x16d1fa340 落在真实栈，不崩')
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('input_ipa')
    ap.add_argument('output_dir')
    ap.add_argument('--json-report')
    ap.add_argument('--txt-report')
    ap.add_argument('--expected-sha256', default=EXPECT_INPUT_SHA)
    ap.add_argument('--no-verify-input-sha', action='store_true')
    args = ap.parse_args()

    inp = Path(args.input_ipa)
    outdir = Path(args.output_dir)
    outdir.mkdir(parents=True, exist_ok=True)
    report = {'status': 'OK', 'time_utc': datetime.now(timezone.utc).isoformat(),
              'input': str(inp), 'patches': [], 'checks': {}}

    if not inp.exists():
        report.update(status='FAIL', error=f'input not found: {inp}')
        return dump(report, args), 1
    in_sha = sha256_file(inp)
    report['input_sha256'] = in_sha
    report['input_size'] = inp.stat().st_size
    if args.expected_sha256 and not args.no_verify_input_sha:
        report['checks']['input_sha_ok'] = (in_sha == args.expected_sha256)
        if in_sha != args.expected_sha256:
            report.update(status='FAIL', error=f'input sha256 mismatch: {in_sha}')
            return dump(report, args), 1

    # extract
    ext = outdir / 'extract'
    if ext.exists():
        import shutil; shutil.rmtree(ext)
    ext.mkdir(parents=True)
    with zipfile.ZipFile(inp) as z:
        bad = z.testzip()
        report['checks']['zip_integrity'] = (bad is None)
        if bad is not None:
            report.update(status='FAIL', error=f'zip corrupt at {bad}')
            return dump(report, args), 1
        z.extractall(ext)
    appsdk_p = ext / APPSDK_REL
    plist_p = ext / PLIST_REL
    if not appsdk_p.exists() or not plist_p.exists():
        report.update(status='FAIL', error='app bundle layout unexpected')
        return dump(report, args), 1

    d = bytearray(appsdk_p.read_bytes())
    report['appsdk_sha256_before'] = hashlib.sha256(bytes(d)).hexdigest()
    uuid = find_appsdk_uuid(bytes(d))
    report['appsdk_uuid'] = uuid
    report['checks']['uuid_ok'] = (uuid == EXPECT_UUID)
    if uuid != EXPECT_UUID:
        report.update(status='FAIL', error=f'UUID mismatch: {uuid}')
        return dump(report, args), 1

    # 环境断言（hook/gate 序言/ret 在位）
    env_ok = True
    for off, expect, desc in ENV_CHECKS:
        cur, = struct.unpack_from('<I', d, off)
        ok = (cur == expect)
        report['checks'][f'env_{off:x}'] = {'desc': desc, 'ok': ok, 'cur': hex(cur)}
        if not ok:
            env_ok = False
    report['checks']['env_asserts_ok'] = env_ok
    if not env_ok:
        report.update(status='FAIL', error='environment assertion failed (wrong binary/layout?)')
        return dump(report, args), 1

    # __TEXT vmaddr==fileoff==0 identity（build13-19 已验证，本二进制代码区 fileoff==va）
    # 补丁位点（file offset == vmaddr）
    already = 0
    for off, orig, new, desc in PATCHES:
        cur, = struct.unpack_from('<I', d, off)
        if cur == new:
            already += 1
            report['patches'].append({'off': hex(off), 'desc': desc, 'state': 'already-patched',
                                       'orig': disasm_word(orig, off), 'new': disasm_word(new, off)})
            continue
        if cur != orig:
            report.update(status='FAIL',
                          error=f'orig byte mismatch @ {off:#x}: cur={cur:#x} exp={orig:#x}')
            return dump(report, args), 1
        struct.pack_into('<I', d, off, new)
        report['patches'].append({'off': hex(off), 'desc': desc, 'state': 'patched',
                                   'orig': disasm_word(orig, off), 'new': disasm_word(new, off)})
    report['checks']['all_slots_resolved'] = (already + sum(1 for p in report['patches'] if p['state']=='patched') == len(PATCHES))

    # 写入 AppSDK
    appsdk_p.write_bytes(bytes(d))
    report['appsdk_sha256_after'] = hashlib.sha256(bytes(d)).hexdigest()

    # verify: 重读 + 重解码每个位点
    d2 = appsdk_p.read_bytes()
    verify_ok = True
    for off, orig, new, desc in PATCHES:
        cur, = struct.unpack_from('<I', d2, off)
        if cur != new:
            verify_ok = False
            report['checks'][f'verify_{off:x}'] = f'MISMATCH cur={cur:#x}'
        # capstone 交叉反汇编确认语义
        report['checks'][f'disas_{off:x}'] = disasm_word(cur, off)
    report['checks']['readback_ok'] = verify_ok

    # 全文件 diff 审计：只允许 4 个位点 16 字节
    orig_bytes = zipfile.ZipFile(inp).read(APPSDK_REL)
    diff_offs = [i for i in range(len(d2)) if d2[i] != orig_bytes[i]]
    expected_diff = set()
    for off, *_ in PATCHES:
        for k in range(4):
            expected_diff.add(off + k)
    report['checks']['diff_limited_to_slots'] = set(diff_offs) <= expected_diff
    report['diff_byte_count'] = len(diff_offs)

    # 判别性 sp 演算
    report['sp_arithmetic'] = sp_arithmetic_check()

    # Info.plist: CFBundleVersion 19 -> 20
    pl = plistlib.loads(plist_p.read_bytes())
    old_v = pl.get('CFBundleVersion')
    pl['CFBundleVersion'] = '20'
    plist_p.write_bytes(plistlib.dumps(pl, fmt=plistlib.FMT_BINARY))
    report['plist_CFBundleVersion'] = f'{old_v} -> 20'
    report['checks']['bundle_id'] = pl.get('CFBundleIdentifier')
    report['checks']['short_version'] = pl.get('CFBundleShortVersionString')

    # repackage（保持输入 zip 条目顺序与元数据）
    out_ipa = outdir / 'yqzd_pvt_v1.0.16_b20.ipa'
    if out_ipa.exists():
        out_ipa.unlink()
    with zipfile.ZipFile(inp) as zin, zipfile.ZipFile(out_ipa, 'w', zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            p = ext / item.filename
            if item.is_dir() or p.is_dir():
                zout.writestr(item, b'')
            else:
                zout.writestr(item, p.read_bytes())
    report['output_ipa'] = str(out_ipa)
    report['output_sha256'] = sha256_file(out_ipa)
    report['output_size'] = out_ipa.stat().st_size
    report['checks']['zip_integrity_ok'] = (zipfile.ZipFile(out_ipa).testzip() is None)
    report['checks']['entry_count'] = len(zipfile.ZipFile(out_ipa).namelist())
    report['checks']['input_entry_count'] = len(zipfile.ZipFile(inp).namelist())

    real_device = '未验证（需用户重签安装实测）'
    report['real_device'] = real_device
    return dump(report, args), 0


def dump(report, args):
    if args.json_report:
        Path(args.json_report).write_text(json.dumps(report, indent=2, ensure_ascii=False))
    if args.txt_report:
        lines = ['='*78, 'build20 patch report — cave 尾声 add wsp(32位) 破坏 SP 根因修复', '='*78,
                 f"状态: {report['status']}", f"输入: {report['input']}  sha256 {report.get('input_sha256')}",
                 f"输出: {report.get('output_ipa')}  sha256 {report.get('output_sha256')}",
                 f"AppSDK uuid: {report.get('appsdk_uuid')}",
                 f"AppSDK sha256 before: {report.get('appsdk_sha256_before')}",
                 f"AppSDK sha256 after : {report.get('appsdk_sha256_after')}",
                 f"diff 字节数: {report.get('diff_byte_count')} (应≤16：sf 位在各指令最高字节，实际每处 1 字节=4)",
                 f"Info.plist: {report.get('plist_CFBundleVersion')}", '']
        for p in report['patches']:
            lines.append(f"  [{p['state']}] {p['off']}: {p['desc']}")
            lines.append(f"      {p['orig']}  ->  {p['new']}")
        lines.append('')
        sa = report.get('sp_arithmetic', {})
        lines.append('判别性 sp 演算（190156.ips 现场数值）:')
        for k in ('orig_0xCBE474', 'fixed_0xCBE474'):
            v = sa.get(k, {})
            lines.append(f"  {k}: {v.get('decodes')}  sf={v.get('sf')}  result_sp={v.get('result_sp')}  matches_ips_sp={v.get('matches_ips_sp')}")
        lines.append(f"  ips: sp={sa.get('ips_sp')} far={sa.get('ips_far')}")
        lines.append(f"  结论: {sa.get('verdict')}")
        lines.append('')
        for k, v in report['checks'].items():
            lines.append(f"  check {k}: {v}")
        lines.append('')
        lines.append(f"真机: {report.get('real_device')}")
        Path(args.txt_report).write_text('\n'.join(lines))
    return None


if __name__ == '__main__':
    rc = main()[1]
    sys.exit(rc)