#!/usr/bin/env python3
"""Build or verify the immutable A52 (1.0.7 base) resource mirror."""

import argparse
from collections import Counter
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from zipfile import ZipFile

PROJECT = Path(__file__).resolve().parent.parent
DEFAULT_IPA = Path('/root/yqzd-b67-release/yqzd_pvt_v1.0.16_b67.ipa')
APP_VERSION = '0.1.12'
SOURCE_SHA = '0c6ea66d2a6956096ac6e211c45a2b492723f07319ab6e90341794ecdd9e9db7'
REVISION = SOURCE_SHA[:12]
SOURCE_SIZE = 147868459
FILE_COUNT = 2435
TOTAL_BYTES = 220408769
ASSETS = 'Payload/mousegame-mobile.app/assets/'
INVENTORY = '.inventory.json'
SEGMENT = re.compile(r'[A-Za-z0-9_@-][A-Za-z0-9._@-]*', re.ASCII)
EXTENSIONS = {'.astc', '.atlas', '.bin', '.jpg', '.js', '.json', '.mp4', '.plist', '.png', '.ttf'}


def fingerprint(stream, sink=None):
    digest = hashlib.sha256()
    size = 0
    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
        digest.update(chunk)
        size += len(chunk)
        if sink is not None:
            sink.write(chunk)
    return {'size': size, 'sha256': digest.hexdigest()}


def audited_members(archive):
    names = Counter(i.filename for i in archive.infolist())
    if any(count != 1 for count in names.values()):
        raise ValueError('ZIP contains duplicate member names')
    files = {}
    for info in archive.infolist():
        if not info.filename.startswith(ASSETS):
            continue
        raw = info.filename[len(ASSETS):]
        mode = stat.S_IFMT(info.external_attr >> 16)
        if info.is_dir():
            # This archive marks empty directory placeholders as UNIX regular
            # files. They are never extracted; only verify name, type and size.
            if (mode not in (stat.S_IFDIR, stat.S_IFREG) or info.file_size != 0
                    or (raw and not all(SEGMENT.fullmatch(s) for s in raw[:-1].split('/')))):
                raise ValueError(f'Invalid asset directory: {info.filename!r}')
            continue
        parts = raw.split('/')
        if (info.create_system != 3 or mode != stat.S_IFREG or info.flag_bits & 1
                or len(parts) < 2 or not all(SEGMENT.fullmatch(s) for s in parts)
                or Path(parts[-1]).suffix not in EXTENSIONS):
            raise ValueError(f'Invalid asset file: {info.filename!r}')
        files[raw] = info
    if len(files) != FILE_COUNT or sum(i.file_size for i in files.values()) != TOTAL_BYTES:
        raise ValueError('ZIP asset count or size differs from audited source')
    if any(parent.as_posix() in files for name in files for parent in Path(name).parents):
        raise ValueError('Asset file/directory collision')
    return files


def verify_tree(root, expected):
    if not root.is_dir() or root.resolve(strict=True) != root:
        raise ValueError(f'Invalid mirror root: {root}')
    inventory_path = root / INVENTORY
    if not stat.S_ISREG(inventory_path.lstat().st_mode):
        raise ValueError('Invalid mirror inventory')
    if json.loads(inventory_path.read_text(encoding='utf-8')) != expected:
        raise ValueError('Inventory does not match the audited source')
    seen = set()
    for name in root.rglob('*'):
        mode = name.lstat().st_mode
        if stat.S_ISDIR(mode):
            continue
        rel = name.relative_to(root).as_posix()
        if not stat.S_ISREG(mode):
            raise ValueError(f'Unexpected file type: {rel}')
        if rel == INVENTORY:
            continue
        with name.open('rb') as source:
            if fingerprint(source) != expected['files'].get(rel):
                raise ValueError(f'Unexpected file or digest: {rel}')
        seen.add(rel)
    if seen != expected['files'].keys():
        raise ValueError('Mirror is missing expected resources')


def write_or_verify(archive, members, root, stage=None):
    records = {}
    for name, info in sorted(members.items()):
        with archive.open(info) as stream:
            if stage is None:
                records[name] = fingerprint(stream)
            else:
                target = stage / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open('xb') as sink:
                    records[name] = fingerprint(stream, sink)
                target.chmod(0o444)
            if records[name]['size'] != info.file_size:
                raise ValueError(f'Unexpected member size: {name}')
    inventory = {
        'schema_version': 1, 'app_version': APP_VERSION, 'revision': REVISION,
        'source_ipa': {'size': SOURCE_SIZE, 'sha256': SOURCE_SHA},
        'file_count': FILE_COUNT, 'total_bytes': TOTAL_BYTES, 'files': records,
    }
    if stage is not None:
        index = stage / INVENTORY
        with index.open('x', encoding='utf-8') as out:
            json.dump(inventory, out, indent=2)
            out.write('\n')
        index.chmod(0o444)
    verify_tree(root if stage is None else stage, inventory)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ipa', type=Path, default=DEFAULT_IPA, help='archive with the pinned A52 revision')
    parser.add_argument('--verify-only', action='store_true', help='fail if the mirror does not exist')
    args = parser.parse_args()
    base = PROJECT / 'resources-legacy107'
    parent = base / APP_VERSION
    root = parent / REVISION
    with args.ipa.open('rb') as source:
        if fingerprint(source) != {'size': SOURCE_SIZE, 'sha256': SOURCE_SHA}:
            raise ValueError('IPA size or SHA-256 differs from audited A52 release')
        source.seek(0)
        with ZipFile(source) as archive:
            members = audited_members(archive)
            for directory in (base, parent):
                if directory.is_symlink():
                    raise ValueError(f'Unexpected symlink: {directory}')
                if not args.verify_only:
                    directory.mkdir(exist_ok=True)
            if parent.resolve(strict=True) != parent:
                raise ValueError('Mirror parent is not the intended path')
            fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                if root.exists() or root.is_symlink() or args.verify_only:
                    write_or_verify(archive, members, root)
                else:
                    with tempfile.TemporaryDirectory(prefix='.staging-', dir=parent) as tmp:
                        scratch = Path(tmp)
                        if scratch.resolve(strict=True) != scratch or scratch.parent != parent:
                            raise ValueError('Unexpected generated staging path')
                        stage = scratch / REVISION
                        stage.mkdir()
                        write_or_verify(archive, members, root, stage)
                        if (stage.resolve(strict=True) != stage or root.parent != parent
                                or root.exists() or root.is_symlink()):
                            raise ValueError('Staging or destination directory changed')
                        stage.rename(root)
            finally:
                os.close(fd)
    print(f'Verified {FILE_COUNT} files, {TOTAL_BYTES} bytes, revision {REVISION}')


if __name__ == '__main__':
    main()
