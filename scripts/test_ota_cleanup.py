import datetime
import hashlib
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
import uuid
from ota_cleanup import cleanup, DAY, NANOSECONDS_PER_SECOND, PUBLICATION_MARKER


class RetentionTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.now = time.time()
        for name in ['active', 'assets', 'releases']:
            (self.root / name).mkdir()

    def tearDown(self): self.temp.cleanup()

    def release(self, age, runtime='old-apk', pin=False, confirmed=True):
        ident = str(uuid.uuid4())
        key = hashlib.sha256(ident.encode()).hexdigest()
        asset = self.root / 'assets' / key
        asset.write_bytes(b'test')
        os.utime(asset, (self.now - age * DAY, self.now - age * DAY))
        manifest = {'id': ident, 'runtimeVersion': runtime, 'createdAt': datetime.datetime.fromtimestamp(self.now - age * DAY, datetime.timezone.utc).isoformat(), 'launchAsset': {'key': key}, 'assets': []}
        directory = self.root / 'releases' / ident
        directory.mkdir()
        manifest_path = directory / 'manifest.json'
        manifest_path.write_text(json.dumps(manifest))
        os.utime(manifest_path, (self.now - age * DAY, self.now - age * DAY))
        if pin:
            pointer = self.root / 'active' / (runtime + '.json')
            pointer.write_text(json.dumps(manifest))
            os.utime(pointer, (self.now - age * DAY, self.now - age * DAY))
        elif confirmed:
            (directory / PUBLICATION_MARKER).write_text(str(manifest_path.stat().st_mtime_ns), encoding='ascii')
        return directory, asset

    def test_only_latest_effective_release_is_kept_indefinitely(self):
        expired = [self.release(18, pin=True), self.release(20), self.release(14, 'other-apk', True)]
        latest = self.release(8, 'current-apk', True)
        fresh_orphaned_variant = expired[0][1].with_suffix('.gz')
        fresh_orphaned_variant.write_bytes(b'compressed recently')
        report = cleanup(self.root, self.now)
        self.assertEqual((report['removedActive'], report['activeRuntimes'], report['removedReleases']), (2, 1, 3))
        self.assertEqual(list((self.root / 'active').iterdir()), [self.root / 'active/current-apk.json'])
        self.assertTrue(all(not path.exists() and not asset.exists() for path, asset in expired))
        self.assertFalse(fresh_orphaned_variant.exists())
        cleanup(self.root, self.now + 100 * DAY)
        self.assertTrue(all(path.exists() for path in latest))

    def test_retention_boundary_uses_replacement_server_write_time(self):
        self.now = int(self.now)
        old, _ = self.release(20, pin=True)
        latest, _ = self.release(7, 'current-apk', True)
        pointer = self.root / 'active/current-apk.json'
        content = json.loads(pointer.read_bytes())
        content['createdAt'] = '2000-01-01T00:00:00+00:00'
        pointer.write_text(json.dumps(content))
        os.utime(pointer, (self.now - 7 * DAY, self.now - 7 * DAY))
        self.assertEqual(cleanup(self.root, self.now)['removedReleases'], 0)
        self.assertTrue(old.exists())
        self.assertEqual(cleanup(self.root, self.now + 1)['removedReleases'], 1)
        self.assertFalse(old.exists())
        self.assertTrue(latest.exists())

    def test_incomplete_newer_publication_does_not_replace_latest_effective_update(self):
        latest = self.release(20, pin=True)
        # A process can write a release manifest but fail before replacing the active pointer.
        abandoned, _ = self.release(10, confirmed=False)
        cleanup(self.root, self.now)
        self.assertFalse(abandoned.exists())
        self.assertTrue(all(path.exists() for path in latest))
        self.assertTrue((self.root / 'active/old-apk.json').exists())

    def test_cleanup_retries_partially_removed_release(self):
        old, old_asset = self.release(20)
        (old / 'manifest.json').unlink()
        latest = self.release(8, 'current-apk', True)
        result = cleanup(self.root, self.now)
        self.assertEqual(result['removedReleases'], 1)
        self.assertFalse(old.exists() or old_asset.exists())
        self.assertTrue(all(path.exists() for path in latest))

    def test_failed_publication_cannot_start_previous_releases_grace_period(self):
        old, old_asset = self.release(20, pin=True)
        abandoned, _ = self.release(10, confirmed=False)
        latest, _ = self.release(1, 'current-apk', True)
        cleanup(self.root, self.now)
        self.assertFalse(abandoned.exists())
        self.assertTrue(old.exists() and old_asset.exists())
        self.assertTrue((self.root / 'active/old-apk.json').exists())
        replacement_time = (self.root / 'active/current-apk.json').stat().st_mtime_ns / NANOSECONDS_PER_SECOND
        cleanup(self.root, replacement_time + 7 * DAY + 1)
        self.assertFalse(old.exists() or old_asset.exists())
        self.assertTrue(latest.exists())

    def test_orphan_assets_have_seven_day_grace(self):
        fresh = self.root / 'assets' / ('a' * 64); fresh.write_bytes(b'new')
        old = self.root / 'assets' / ('b' * 64); old.write_bytes(b'old')
        os.utime(old, (self.now - 8 * DAY, self.now - 8 * DAY))
        cleanup(self.root, self.now)
        self.assertTrue(fresh.exists()); self.assertFalse(old.exists())

    def test_dry_run_does_not_remove_files(self):
        releases = [self.release(15, pin=True), self.release(12), self.release(8, 'current-apk', True)]
        report = cleanup(self.root, self.now, dry_run=True)
        self.assertEqual(report['removedReleases'], 2)
        self.assertEqual(report['removedActive'], 1)
        self.assertTrue(report['preserveLatestActive'])
        self.assertTrue((self.root / 'active/old-apk.json').exists())
        self.assertTrue(all(path.exists() for path, _ in releases))

    def test_metro_key_retains_sha_storage_and_compressed_variant(self):
        old, asset = self.release(90)
        fresh, _ = self.release(8, pin=True)
        manifest_file = fresh / 'manifest.json'
        manifest = json.loads(manifest_file.read_bytes())
        manifest['assets'].append({'url': 'https://erp.chipmunks.fun/app-updates/assets/' + asset.name, 'key': 'a' * 32})
        manifest_file.write_text(json.dumps(manifest))
        os.utime(manifest_file, (self.now - 8 * DAY, self.now - 8 * DAY))
        pointer = self.root / 'active/old-apk.json'
        pointer.write_text(json.dumps(manifest))
        os.utime(pointer, (self.now - 8 * DAY, self.now - 8 * DAY))
        zipped = asset.with_suffix('.gz'); zipped.write_bytes(b'compressed')
        os.utime(zipped, (self.now - 90 * DAY, self.now - 90 * DAY))
        cleanup(self.root, self.now)
        self.assertFalse(old.exists())
        self.assertTrue(asset.exists()); self.assertTrue(zipped.exists())


if __name__ == '__main__': unittest.main()
