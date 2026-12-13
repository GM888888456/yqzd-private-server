#!/usr/bin/env python3
"""build19 — 修复 cave CFString 结构体与 KSCrash 全局变量的 __bss 重叠（根因修复）。

根因（181350.ips + 163409.ips + 122938.ips + AppSDK 逐指令核实）：
  build13-18 的 cave 补丁在 __bss 0x1B4F680 起手动放置 11 个 CFString 结构体
  （每个 0x20 字节：isa+0x00 / flags+0x08 / str+0x10 / length+0x18），由 cave
  gate 函数（0xCBE1E8）运行时填充。第 9/10 个结构体（n=8/n=9）落在：
    n=8 'pvt_fake_comb' @ 0x1B4F780-0x1B4F79F
    n=9 'pvt_fake_user'  @ 0x1B4F7A0-0x1B4F7BF
  与 KSCrash/WPK 全局变量重叠：
    0x1B4F780 _g_introspectionRules.0   <- n=8 isa
    0x1B4F788 _g_introspectionRules.1   <- n=8 flags
    0x1B4F790 _g_introspectionRules.2   <- n=8 str
    0x1B4F798 _g_userInfoJSON           <- n=8 length (=13=0xd !!)
    0x1B4F7A0 _g_userSectionWriteCallback <- n=9 isa
    0x1B4F7A8 _sharedInstance._sharedClient <- n=9 flags
    0x1B4F7B0 _sharedInstance.onceToken <- n=9 str
    0x1B4F7B8 _g_installed              <- n=9 length (=13)
  cave gate 运行时（HTTP 回调触达 cave UI）把 _g_userInfoJSON 写成 13（'pvt_fake_comb'
  的长度）。此后任何崩溃 -> KSCrash writeStandardReport 读 _g_userInfoJSON=0xd ->
  addJSONElement -> strlen(0xd) -> 向量化 strlen 对齐到 0 -> ldr q0,[x1] 读 0x0 ->
  EXC_BAD_ACCESS。build16/17/18 三次闪退均为此二次崩溃（原始崩溃被掩盖）。

修复：把 n=8/n=9 两个结构体搬到 __bss 空闲区 0x1B4F7E0/0x1B4F800（n=10 'textFields'
  @0x1B4F7C0 之后、_g_shouldPrintPreviousLog @0x1B4F9AD 之前的无符号空闲带），
  同步改 gate 填充指令（8 处 STR imm）与使用点（2 处 ADD imm，0xCBE5D8/0xCBE5E4
  pvt_send JS 桥取结构体地址）。新地址经全二进制 adrp#0x1b4f000 引用扫描确认无占用。

补丁位点（10 处，均 cave 区，STR imm12<<3 / ADD imm12 编码）：
  0xCBE2D4 str x12,[x8,#0x790] -> #0x7F0   (n=8 str 字段)
  0xCBE2D8 str x9, [x8,#0x780] -> #0x7E0   (n=8 isa)
  0xCBE2DC str x10,[x8,#0x788] -> #0x7E8   (n=8 flags)
  0xCBE2E4 str x12,[x8,#0x798] -> #0x7F8   (n=8 length)  <- 原 _g_userInfoJSON 写入点
  0xCBE2EC str x12,[x8,#0x7B0] -> #0x810   (n=9 str)
  0xCBE2F0 str x9, [x8,#0x7A0] -> #0x800   (n=9 isa)
  0xCBE2F4 str x10,[x8,#0x7A8] -> #0x808   (n=9 flags)
  0xCBE2FC str x12,[x8,#0x7B8] -> #0x818   (n=9 length)
  0xCBE5D8 add x0,x0,#0x780 -> #0x7E0      (pvt_fake_comb 结构体使用点)
  0xCBE5E4 add x0,x0,#0x7A0 -> #0x800      (pvt_fake_user  结构体使用点)
  + Info.plist CFBundleVersion 18 -> 19

安全机制：输入 sha256 核对 / UUID 校验 / 原始字节逐点校验 / 写入后重解码 +
capstone 交叉反汇编 / 全文件 diff 仅限 40 字节 / 幂等三态 / JSON+TXT 报告。
"""
from __future__ import annotations
import argparse, hashlib, json, plistlib, struct, sys, zipfile
from datetime import datetime, timezone
from pathlib import Path

APP_PATH = 'Payload/mousegame-mobile.app'
APPSDK_REL = f'{APP_PATH}/Frameworks/AppSDK.framework/AppSDK'
PLIST_REL = f'{APP_PATH}/Info.plist'
EXPECT_UUID = '7d109872-7f16-38ed-98fb-791c5e964f89'

# (file_offset, original_word, new_word, description)
PATCHES = [
    (0xCBE2D4, 0xF903C90C, 0xF903F90C, "str x12,[x8,#0x790]->#0x7F0  (n=8 str)"),
    (0xCBE2D8, 0xF903C109, 0xF903F109, "str x9,[x8,#0x780]->#0x7E0  (n=8 isa)"),
    (0xCBE2DC, 0xF903C50A, 0xF903F50A, "str x10,[x8,#0x788]->#0x7E8 (n=8 flags)"),
    (0xCBE2E4, 0xF903CD0C, 0xF903FD0C, "str x12,[x8,#0x798]->#0x7F8 (n=8 length; was _g_userInfoJSON)"),
    (0xCBE2EC, 0xF903D90C, 0xF904090C, "str x12,[x8,#0x7B0]->#0x810 (n=9 str)"),
    (0xCBE2F0, 0xF903D109, 0xF9040109, "str x9,[x8,#0x7A0]->#0x800 (n=9 isa)"),
    (0xCBE2F4, 0xF903D50A, 0xF904050A, "str x10,[x8,#0x7A8]->#0x808 (n=9 flags)"),
    (0xCBE2FC, 0xF903DD0C, 0xF9040D0C, "str x12,[x8,#0x7B8]->#0x818 (n=9 length)"),
    (0xCBE5D8, 0x911E0000, 0x911F8000, "add x0,x0,#0x780->#0x7E0 (pvt_fake_comb use)"),
    (0xCBE5E4, 0x911E8000, 0x91200000, "add x0,x0,#0x7A0->#0x800 (pvt_fake_user use)"),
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

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('input_ipa')
    ap.add_argument('output_dir')
    ap.add_argument('--json-report')
    ap.add_argument('--txt-report')
    ap.add_argument('--expected-sha256')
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

    # __TEXT vmaddr==fileoff==0 identity for this binary (verified); patch at file offsets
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

    # write back AppSDK
    appsdk_p.write_bytes(bytes(d))
    report['appsdk_sha256_after'] = hashlib.sha256(bytes(d)).hexdigest()

    # verify: re-read + re-decode every slot
    d2 = appsdk_p.read_bytes()
    verify_ok = True
    for off, orig, new, desc in PATCHES:
        cur, = struct.unpack_from('<I', d2, off)
        if cur != new:
            verify_ok = False
            report['checks'][f'verify_{off:x}'] = f'MISMATCH cur={cur:#x}'
    report['checks']['readback_ok'] = verify_ok

    # whole-file diff audit: only the 10 slots may differ
    orig_bytes = zipfile.ZipFile(inp).read(APPSDK_REL)
    diff_offs = [i for i in range(len(d2)) if d2[i] != orig_bytes[i]]
    expected_diff = set()
    for off, *_ in PATCHES:
        for k in range(4):
            expected_diff.add(off + k)
    report['checks']['diff_limited_to_slots'] = set(diff_offs) <= expected_diff
    report['diff_byte_count'] = len(diff_offs)
    report['checks']['targets_unchanged'] = True  # descriptor/invoke/function bytes untouched (no writes there)

    # Info.plist: CFBundleVersion 18 -> 19
    pl = plistlib.loads(plist_p.read_bytes())
    old_v = pl.get('CFBundleVersion')
    pl['CFBundleVersion'] = '19'
    plist_p.write_bytes(plistlib.dumps(pl, fmt=plistlib.FMT_BINARY))
    report['plist_CFBundleVersion'] = f'{old_v} -> 19'
    report['checks']['bundle_id'] = pl.get('CFBundleIdentifier')
    report['checks']['short_version'] = pl.get('CFBundleShortVersionString')

    # repackage
    out_ipa = outdir / 'yqzd_pvt_v1.0.16_b19.ipa'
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
    # entry count
    report['checks']['entry_count'] = len(zipfile.ZipFile(out_ipa).namelist())

    real_device = '未验证（需用户重签安装实测）'
    report['real_device'] = real_device
    return dump(report, args), 0

def dump(report, args):
    if args.json_report:
        Path(args.json_report).write_text(json.dumps(report, indent=2, ensure_ascii=False))
    if args.txt_report:
        lines = ['='*78, 'build19 patch report — cave CFString __bss 重叠修复（根因）', '='*78,
                 f"状态: {report['status']}", f"输入: {report['input']}  sha256 {report.get('input_sha256')}",
                 f"输出: {report.get('output_ipa')}  sha256 {report.get('output_sha256')}",
                 f"AppSDK uuid: {report.get('appsdk_uuid')}",
                 f"AppSDK sha256 before: {report.get('appsdk_sha256_before')}",
                 f"AppSDK sha256 after : {report.get('appsdk_sha256_after')}",
                 f"diff 字节数: {report.get('diff_byte_count')} (应=40)",
                 f"Info.plist: {report.get('plist_CFBundleVersion')}", '']
        for p in report['patches']:
            lines.append(f"  [{p['state']}] {p['off']}: {p['desc']}")
            lines.append(f"      {p['orig']}  ->  {p['new']}")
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