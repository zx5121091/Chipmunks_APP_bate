"""Keep the latest effective OTA release; retire superseded releases after seven days."""
import argparse
import json
from pathlib import Path
import re
import shutil
import time
import uuid
from ota_storage import storage_lock

DAY = 86400
RETENTION_DAYS = 7
NANOSECONDS_PER_SECOND = 1_000_000_000
PUBLICATION_MARKER = 'published-at-ns'


def asset_keys(manifest):
    keys = set()
    for asset in [manifest['launchAsset'], *manifest['assets']]:
        # Metro cache keys may be MD5; server filenames always use SHA256.
        key = asset.get('url', '').rsplit('/assets/', 1)[-1] if asset.get('url') else asset['key']
        if not re.fullmatch(r'[a-f0-9]{64}', key):
            raise ValueError('Invalid asset reference; cleanup stopped')
        keys.add(key)
    return keys


def cleanup(root, now=None, dry_run=False):
    root = Path(root).resolve()
    now_ns = time.time_ns() if now is None else int(now * NANOSECONDS_PER_SECOND)
    cutoff = now_ns - RETENTION_DAYS * DAY * NANOSECONDS_PER_SECOND
    report = {'removedReleases': 0, 'removedAssets': 0, 'freedBytes': 0,
              'removedActive': 0, 'activeRuntimes': 0, 'retentionDays': RETENTION_DAYS,
              'preserveLatestActive': True, 'dryRun': dry_run}
    with storage_lock(root):
        active, releases, assets = (root / name for name in ('active', 'releases', 'assets'))
        if any(not path.is_dir() or path.is_symlink() for path in (active, releases, assets)):
            raise ValueError('Unsafe OTA storage directory')
        release_assets, publication_times = {}, {}
        stale_unconfirmed = set()
        for path in releases.iterdir():
            if not path.is_dir() or path.is_symlink():
                continue
            try:
                uuid.UUID(path.name)
            except ValueError:
                continue
            manifest_file = path / 'manifest.json'
            if manifest_file.is_symlink():
                raise ValueError('Unsafe release manifest')
            has_manifest = manifest_file.is_file()
            if has_manifest:
                release_assets[path] = asset_keys(json.loads(manifest_file.read_bytes()))
            marker = path / PUBLICATION_MARKER
            if marker.is_symlink():
                raise ValueError('Unsafe publication marker')
            if marker.exists():
                stamp = marker.read_text(encoding='ascii').strip()
                # A previous cleanup may have removed the manifest before it was interrupted.
                if not re.fullmatch(r'[0-9]{1,20}', stamp):
                    raise ValueError('Invalid publication marker')
                publication_times[path] = int(stamp)
            elif (manifest_file if has_manifest else path).stat().st_mtime_ns < cutoff:
                stale_unconfirmed.add(path)

        pointers = []
        for path in active.glob('*.json'):
            if path.is_symlink() or not path.is_file():
                raise ValueError('Unsafe active manifest')
            manifest = json.loads(path.read_bytes())
            uuid.UUID(manifest['id'])
            release = releases / manifest['id']
            pointers.append((path, release, path.stat().st_mtime_ns, asset_keys(manifest)))

        # A manifest can exist even if publication failed before replacing the active
        # pointer. Only a pointer or a recorded prior pointer can supersede the old release.
        obsolete = stale_unconfirmed - {release for _, release, _, _ in pointers}
        if pointers:
            _, latest, latest_stamp, _ = max(pointers, key=lambda entry: (entry[2], entry[0].name))
            # Sort oldest first so duplicate pointers use the most recent write.
            for _, release, stamp, _ in sorted(pointers, key=lambda entry: entry[2]):
                publication_times[release] = stamp
            timeline = sorted(
                ((path, stamp) for path, stamp in publication_times.items() if stamp <= latest_stamp),
                key=lambda entry: (entry[1], entry[0] == latest, entry[0].name),
            )
            for (release, _), (_, replacement_stamp) in zip(timeline, timeline[1:]):
                if replacement_stamp < cutoff:
                    obsolete.add(release)

        expired_assets, referenced = set(), set()
        for path, keys in release_assets.items():
            (expired_assets if path in obsolete else referenced).update(keys)
        expired_pointers = []
        for path, release, _, keys in pointers:
            if release in obsolete:
                expired_pointers.append(path)
                expired_assets.update(keys)
            else:
                referenced.update(keys)
                report['activeRuntimes'] += 1

        # Stop advertising expired content before removing its release and assets.
        for path in expired_pointers:
            report['removedActive'] += 1
            if not dry_run:
                path.unlink()
        for path in obsolete:
            if path.is_dir() and not path.is_symlink():
                report['removedReleases'] += 1
                if not dry_run:
                    shutil.rmtree(path)
        for path in assets.iterdir():
            if path.is_symlink() or not path.is_file() or not re.fullmatch(r'[a-f0-9]{64}(?:\.gz)?(?:\.tmp)?', path.name):
                continue
            key = path.name[:64]
            if key in referenced or (key not in expired_assets and path.stat().st_mtime_ns >= cutoff):
                continue
            report['freedBytes'] += path.stat().st_size
            report['removedAssets'] += 1
            if not dry_run:
                path.unlink()
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', default='/var/lib/warehouse-ota')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    print(json.dumps(cleanup(args.root, dry_run=args.dry_run)))
