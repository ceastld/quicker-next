import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, call

import activate

SHA = 'a' * 40


def bundle(extra=()):
    files = dict.fromkeys(activate.REQUIRED, b'file')
    files['version.json'] = json.dumps({'commit': SHA}).encode()
    files['public/dist/index.html'] = b'<script src="/dist/app-12345678.js"></script>'
    files['public/dist/app-12345678.js'] = b'ok'
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz') as archive:
        for name, body in [*files.items(), *extra]:
            member = tarfile.TarInfo(name)
            member.size = len(body)
            if body == b'link':
                member.type = tarfile.SYMTYPE
                member.linkname = '/tmp'
            archive.addfile(member, io.BytesIO(body))
    return buf.getvalue()


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.live = self.root / 'releases' / 'previous'
        dist = self.live / 'public/dist'
        dist.mkdir(parents=True)
        (dist / 'app-00000000.js').write_text('old')
        (dist / 'index.html').write_text('old')
        (self.live / '.data').symlink_to(activate.DATA)
        (self.root / 'current').symlink_to(self.live)
        fixture = patch.object(activate, 'ROOT', self.root)
        fixture.start()
        self.addCleanup(fixture.stop)

    def test_invalid_input(self):
        for entry in ['.data/secrets', 'public/../config', '/etc/passwd', 'public/dist/unknown', 'ci/identity.py']:
            with self.subTest(name=entry), self.assertRaises(ValueError):
                activate.publish(bundle([(entry, b'bad')]), 'bootstrap', SHA)
        with self.assertRaises(ValueError):
            activate.publish(bundle([('public/a.js', b'link')]), 'bootstrap', SHA)
        with self.assertRaises(ValueError):
            activate.publish(bundle(), 'bootstrap', 'b' * 40)
        with self.assertRaises(ValueError):
            activate.publish(bundle(), 'f' * 40, SHA)
        self.assertEqual(list(self.live.parent.iterdir()), [self.live])

    @patch('activate.check', side_effect=[RuntimeError('bad'), None])
    @patch('activate.switch')
    def test_rollback(self, switch, check):
        with self.assertRaises(RuntimeError):
            activate.publish(bundle(), 'bootstrap', SHA)
        self.assertEqual(switch.call_count, 2)
        self.assertEqual(switch.call_args, call(self.live))
        release = switch.call_args_list[0].args[0]
        self.assertEqual((release / '.data').readlink(), activate.DATA)
        self.assertEqual((release / 'public/dist/app-00000000.js').read_text(), 'old')
        self.assertNotEqual((release / 'public/dist/index.html').read_text(), 'old')
        self.assertEqual(check.call_args_list, [call(SHA), call(None)])
