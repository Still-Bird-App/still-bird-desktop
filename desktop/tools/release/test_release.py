"""Offline checks for the production gates and the update pointer."""
import gzip
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import sync_desktop as publisher
import verify_downloads as downloads


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class DownloadTest(unittest.TestCase):
    def test_checks_both_manifests_and_unpacked_model_content(self):
        def manifest(name):
            return dict(version='v1', files=[dict(name=name, bytes=3, sha256=sha256(b'abc'))])

        bodies = {'bird-regions/v1/pack.bin': b'abc',
                  'bird-models/v1/model.onnx.gz': gzip.compress(b'abc')}
        with tempfile.TemporaryDirectory() as tmp, patch.object(downloads, 'fetch', lambda key: io.BytesIO(bodies[key])):
            root = Path(tmp)
            (root / 'region-packs.json').write_text(json.dumps([manifest('pack.bin')]))
            (root / 'bird-models.json').write_text(json.dumps(manifest('model.onnx')))
            downloads.verify(root)
            bodies['bird-models/v1/model.onnx.gz'] = gzip.compress(b'bad')
            with self.assertRaisesRegex(ValueError, 'bird-models'):
                downloads.verify(root)
            bodies['bird-regions/v1/pack.bin'] = b'bad'
            with self.assertRaisesRegex(ValueError, 'bird-regions'):
                downloads.verify(root)
            (root / 'region-packs.json').write_text('[]')
            with self.assertRaisesRegex(ValueError, 'Empty'):
                downloads.verify(root)
            (root / 'region-packs.json').write_text(json.dumps([manifest('../outside')]))
            with self.assertRaisesRegex(ValueError, 'Invalid path'):
                downloads.verify(root)

    def test_public_checks_match_single_range_to_verified_payload(self):
        def response(body, status, headers):
            data = io.BytesIO(body)
            data.status, data.headers = status, headers
            return data

        for first in (b'a', b'b'):
            with patch.object(publisher, 'urlopen', side_effect=[
                response(b'', 200, {'Content-Length': '3'}),
                response(first, 206, {'Content-Range': 'bytes 0-0/3'}),
                response(b'abc', 200, {}),
            ]) as get:
                def verify():
                    publisher.verify_public('https://stillbird.app', 'file', 3, sha256(b'abc'))
                if first == b'a':
                    verify()
                else:
                    with self.assertRaisesRegex(ValueError, 'Range mismatch'):
                        verify()
                requests = [call.args[0] for call in get.call_args_list]
                self.assertEqual(requests[0].get_method(), 'HEAD')
                self.assertEqual(requests[1].get_header('Range'), 'bytes=0-0')
                for request in requests:
                    self.assertEqual(request.get_header('User-agent'), 'StillBirdingReleasePromoter/1.0')


class PromotionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.store = Mock()
        self.store.read_current.return_value = (dict(version='0.1.9', highestVersion='0.1.9'), 'etag')
        self.verify = Mock()

    def promote(self, version, rollback_from=None):
        name = f'Still-Bird-{version}-win-x64.exe'
        inventory = dict(version=version, commit='a' * 40, minimumSystemVersion='13.0',
                         files=[dict(name=name, size=3, sha256=sha256(b'abc'))])
        (self.root / 'release-files.json').write_bytes(publisher.json_bytes(inventory))
        publisher.sync(self.root, 'Notes', self.store, self.verify, rollback_from)

    def test_failed_public_check_keeps_old_pointer_and_retry_uses_etag(self):
        self.verify.side_effect = [None, None, ConnectionError('offline')]
        with self.assertRaises(ConnectionError):
            self.promote('0.1.10')
        self.store.promote.assert_not_called()
        self.verify.side_effect = None
        self.promote('0.1.10')
        self.store.promote.assert_called_once_with(dict(version='0.1.10', highestVersion='0.1.10'), 'etag')
        metadata = json.loads((self.root / 'desktop-release.json').read_bytes())
        self.assertNotIn('betaExpiresAt', metadata)
        self.assertEqual(metadata['artifacts'][0]['url'], '/updates/electron/Still-Bird-0.1.10-win-x64.exe')

    def test_rollback_checks_active_version_and_never_reuploads(self):
        for expected in (None, '0.1.10'):
            with self.assertRaises(ValueError):
                self.promote('0.1.8', expected)
        self.store.promote.assert_not_called()
        self.promote('0.1.8', '0.1.9')
        self.store.stage.assert_not_called()
        self.store.promote.assert_called_once_with(dict(version='0.1.8', highestVersion='0.1.9'), 'etag')
        self.store.read_current.return_value = (dict(version='0.1.8', highestVersion='0.1.9'), 'next')
        with self.assertRaisesRegex(ValueError, 'highest'):
            self.promote('0.1.9')
