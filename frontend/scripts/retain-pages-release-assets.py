"""Retain immutable Vite assets from one previously deployed Pages artifact."""
from pathlib import Path
import argparse
import json
import re
import tarfile

MANIFEST = 'docspace-release-assets.json'
LEGACY_MANIFEST = 'pdf-hub-release-assets.json'
ASSET = re.compile(r'assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.[a-z0-9]{1,12}')
MAX_MANIFEST = 1024 * 1024
MAX_RETAINED = 128 * 1024 * 1024


def is_asset(path):
    return isinstance(path, str) and ASSET.fullmatch(path) is not None


def read_manifest(archive, member):
    if not member.isfile() or member.size > MAX_MANIFEST:
        raise ValueError('Invalid release asset manifest entry')
    with archive.extractfile(member) as stream:
        data = json.load(stream)
    paths = data.get('assets') if isinstance(data, dict) and data.get('schemaVersion') == 1 else None
    if not isinstance(paths, list) or not all(is_asset(path) for path in paths) or len(paths) != len(set(paths)):
        raise ValueError('Invalid release asset manifest contents')
    return paths


def retain(current, previous=None):
    if not (current / 'index.html').is_file():
        raise ValueError('Missing current Pages index')
    # Record only current build assets, never assets imported from the last
    # artifact. That caps retention at exactly one previous release.
    if (current / 'assets').is_symlink():
        raise ValueError('Current assets directory cannot be a symlink')
    current_assets = sorted(
        'assets/' + file.name for file in (current / 'assets').iterdir()
        if file.is_file() and not file.is_symlink() and is_asset('assets/' + file.name)
    )
    if not current_assets:
        raise ValueError('No fingerprinted assets in current Pages build')

    added = 0
    if previous:
        with tarfile.open(previous, 'r:*') as archive:
            entries = {}
            for item in archive:
                path = item.name.removeprefix('./')
                if not (is_asset(path) or path in {MANIFEST, LEGACY_MANIFEST}):
                    continue
                if path in entries or not item.isfile():
                    raise ValueError(f'Duplicate or nonregular release entry: {path}')
                entries[path] = item

            manifest = entries.get(MANIFEST) or entries.get(LEGACY_MANIFEST)
            # The last pre-rollout artifact has no manifest yet.
            paths = read_manifest(archive, manifest) if manifest else [path for path in entries if is_asset(path)]
            if any(path not in entries for path in paths):
                raise ValueError('Previous release manifest references a missing asset')
            if sum(entries[path].size for path in paths) > MAX_RETAINED:
                raise ValueError('Previous release assets exceed retention budget')
            for path in paths:
                member = entries[path]
                with archive.extractfile(member) as stream:
                    data = stream.read()
                target = current / path
                if target.is_symlink():
                    raise ValueError(f'Symlink at asset destination: {path}')
                if target.exists():
                    if target.read_bytes() != data:
                        raise ValueError(f'Fingerprint collision: {path}')
                else:
                    target.write_bytes(data)
                    added += 1

    (current / MANIFEST).write_text(
        json.dumps({'schemaVersion': 1, 'assets': current_assets}, indent=2) + '\n',
        encoding='utf-8',
    )
    return added


if __name__ == '__main__':
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('current', type=Path)
    parser.add_argument('--previous-tar', type=Path)
    args = parser.parse_args()
    print(f'Retained {retain(args.current, args.previous_tar)} previous-release Pages assets.')
