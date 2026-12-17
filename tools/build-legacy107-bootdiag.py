#!/usr/bin/env python3
"""Build an installable 1.0.7 boot-diagnostic candidate without changing startup behavior."""
import argparse
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import plistlib
from types import SimpleNamespace
from zipfile import ZIP_DEFLATED, ZipFile

PROJECT = Path(__file__).resolve().parents[1]
DEFAULT_IPA = Path('/root/yqzd-b67-release/yqzd_pvt_v1.0.16_b67.ipa')
DEFAULT_OUT = PROJECT / 'artifacts/legacy107-bootdiag/yqzd_pvt_v1.0.7_b68_bootdiag.ipa'
APP = 'Payload/mousegame-mobile.app/'
MAIN, LOADER, PLIST = APP+'main.js', APP+'hortor/load-manifest.js', APP+'Info.plist'
BASE_SHA = {
    MAIN: '66f8a89bf5166b6593c2c817047155cc4fdefa600afc74b2d60e713122bb3b18',
    LOADER: '562a0bfa53cda63fe4c0e6a41eccc33164be7e104d9058cb23feb7d93e49f5e2',
    PLIST: '21c1399da664920583baa6cce9f613c47db4a2ced3cda59a01cfdffc2fc4245a',
}
TELEMETRY = r'''
function yqzdBootReport(stage, outcome) {
    if (globalThis.yqzdBootSent === undefined) globalThis.yqzdBootSent = {};
    var key = stage + ':' + outcome;
    if (globalThis.yqzdBootSent[key]) return;
    globalThis.yqzdBootSent[key] = true;
    try {
        var url = String(globalThis.env.APP_CDN) + '/debug/boot?stage=' + encodeURIComponent(stage + '-' + outcome);
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.withCredentials = false;
        xhr.send();
    } catch (error) {
        console.warn('Boot diagnostic unavailable:', stage, error.name);
    }
}
'''.replace('\n', '\r\n')

def once(text, needle):
    if text.count(needle) != 1:
        raise ValueError('Expected unique anchor: ' + repr(needle[:90]))
    return text.replace(needle, needle + '\r\n' + insert.replace('{stage}', stage).replace('{outcome}', outcome), 1)

def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Expected unique replacement anchor: ' + old[:90])
    return text.replace(old, new, 1)

def build(ipa_path, output):
    with ZipFile(ipa_path) as source:
        original = {name: source.read(name) for name in source.namelist()}
        for name, expected in BASE_SHA.items():
            if sha256(original[name]).hexdigest() != expected:
                raise ValueError('Unexpected base member: ' + name)
        main = original[MAIN].decode('utf-8')
        loader = original[LOADER].decode('utf-8')
        main = replace_once(main, "require('./hortor/polyfill.js');", "require('./hortor/polyfill.js');" + TELEMETRY)
        main = replace_once(main, '\r\nglobalThis.hortorRequire = null;',
            '\r\nyqzdBootReport("js-entry", "start");' + '\r\nglobalThis.hortorRequire = null;')
        main = replace_once(main, '.catch().finally();', '.then(function(){ yqzdBootReport("sdk-init", "ok"); },'
            '\r\n    function(error){ yqzdBootReport("sdk-init", error && error.name === "AbortError" ? "timeout" : "error"); }).finally();')
        main = replace_once(main, '.then(() => {\r\n        return application.start();',
            '.then(() => {\r\n        yqzdBootReport("js-ready", "start");\r\n        return application.start();')
        main = replace_once(main, '.catch((err) => {\r\n    console.error(err.toString()',
            '.catch((err) => {\r\n    yqzdBootReport("startup", "error");\r\n    console.error(err.toString()')
        loader = replace_once(loader, '.then(function (v) { return v.json(); })',
            '.then(function (v) { yqzdBootReport("manifest-http", String(v && v.status)); return v.json(); })')
        loader = replace_once(loader, '.catch(function (e) {\n                if (--tryCount >= 0)',
            '.catch(function (e) {\n                yqzdBootReport("manifest-attempt", "error");\n                if (--tryCount >= 0)')
        plist = plistlib.loads(original[PLIST])
        if plist['CFBundleVersion'] != '67':
            raise ValueError('Expected base build 67')
        plist['CFBundleVersion'] = '68'
        changed = {
            MAIN: main.encode('utf-8'),
            LOADER: loader.encode('utf-8'),
            PLIST: plistlib.dumps(plist, fmt=plistlib.FMT_XML),
        }
        report = []
        buffer = BytesIO()
        with ZipFile(buffer, 'w') as result:
            for member in source.infolist():
                result.writestr(member, changed.get(member.filename, original[member.filename]))
                if member.filename in changed:
                    report.append({'path': member.filename,
                        'sha256': sha256(changed[member.filename]).hexdigest()})
    # Write candidate first, then verify instrumented members from disk.
    with output.open('xb') as f:
        f.write(buffer.getbuffer())
    with ZipFile(output) as result:
        if result.testzip() is not None:
            raise ValueError('Diagnostic archive CRC check failed')
        for name in (MAIN, LOADER):
            if sha256(result.read(name)).hexdigest() == BASE_SHA[name]:
                raise ValueError('Boot diagnostic not applied: ' + name)
        plist = plistlib.loads(result.read(PLIST))
        if plist['CFBundleVersion'] != '68' or plist['CFBundleIdentifier'] != 'com.hortor.yqzd.pvt':
            raise ValueError('Diagnostic plist metadata mismatch')
    return report

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ipa', type=Path, default=DEFAULT_IPA)
    parser.add_argument('--out', type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    report = build(args.ipa, args.out)
    print('Built diagnostic candidate:', args.out)
    for row in report:
        print('  changed:', row['path'], row['sha256'][:16])
