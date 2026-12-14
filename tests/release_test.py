"""Run with npm run test:release after npm run package. Only mutate temporary copies."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import release  # noqa: E402


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve() / '再現 test'
        self.out = self.root / 'downloads'
        self.out.mkdir(parents=True)
        self.zip = self.out / 'Headquarters.zip'
        self.sums = self.out / 'SHA256SUMS.txt'
        names = release.source_names(ROOT)
        for name in names + [f'node_modules/{m}/LICENSE' for m in release.MODULES]:
            dest = self.root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        shutil.copytree(ROOT / 'dist', self.root / 'dist', ignore=shutil.ignore_patterns('*.zip'))

    def run_packager(self, *args, success=True):
        result = subprocess.run(
            [sys.executable, '-B', 'scripts/release.py', '--out', self.out, *args],
            cwd=self.root, capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stderr

    def test_reviewed_sources_cover_every_shippable_file(self):
        approved = set(release.source_names(ROOT))
        if (ROOT / '.git').exists():
            tracked = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT)
            expected = set(tracked.decode().split('\0')) - {'', '.openai/hosting.json'}
            self.assertEqual(approved, expected, 'Review the release file list after adding or moving sources')
        self.assertIn('companion/check-install.cjs', approved)
        self.assertNotIn('.openai/hosting.json', approved)
        self.assertNotIn('release.json', approved)

    def test_unlisted_files_are_excluded_and_repeated_packages_match(self):
        self.run_packager()
        original = self.zip.read_bytes()
        for name in ['src/scratch.md', 'src/fixture/state.local', 'companion/.fixture/session.json',
                     'launchers/.temporary', 'launchers/Other.command', 'dist/SHA256SUMS.txt']:
            extra = self.root / name
            extra.parent.mkdir(parents=True, exist_ok=True)
            extra.write_bytes(b'synthetic-only')
        self.run_packager()
        self.assertEqual(release.digest(original), release.digest(self.zip.read_bytes()))
        self.assertEqual(self.sums.read_bytes(), (release.digest(original) + '  Headquarters.zip\n').encode())
        self.assertEqual(release.digest(original), release.digest((ROOT / 'dist/Headquarters.zip').read_bytes()))

    def test_payload_hashes_modes_launchers_and_record_order(self):
        self.run_packager()
        with zipfile.ZipFile(self.zip) as archive:
            names = archive.namelist()
            self.assertEqual(names, sorted(set(names)))
            data = json.loads(archive.read('Headquarters/release.json'))
            self.assertEqual(data['format'], 1)
            self.assertEqual(data['version'], json.loads((ROOT / 'package.json').read_bytes())['version'])
            expected = {'Headquarters/' + name for name in data['files']}
            self.assertEqual(set(names), expected | {'Headquarters/release.json'})
            for name, digest in data['files'].items():
                self.assertEqual(hashlib.sha256(archive.read('Headquarters/' + name)).hexdigest(), digest)
            for ext in ('command', 'sh', 'cmd'):
                info = archive.getinfo('Headquarters/Start Headquarters.' + ext)
                content = archive.read(info)
                if ext == 'cmd':
                    self.assertIn(b'\r\n', content)
                    self.assertNotIn(b'\n', content.replace(b'\r\n', b''))
                else:
                    self.assertTrue(info.external_attr >> 16 & 0o111)
                    self.assertNotIn(b'\r', content)
                    self.assertTrue(content.startswith(b'#!/bin/sh\n'))

    def test_different_input_orders_produce_the_same_bytes(self):
        base = release.reviewed_sources(self.root)
        base.update(release.built_files(self.root, self.root / 'dist', base))
        with contextlib.redirect_stdout(io.StringIO()):
            first = release.make_zip(self.zip, base)
            with patch.object(release, 'LAUNCHERS', tuple(reversed(release.LAUNCHERS))):
                second = release.make_zip(self.zip, dict(reversed(list(base.items()))))
        self.assertEqual(first, second)

    def test_unexpected_public_or_dist_files_and_mixed_assets_abort(self):
        for name in ('public/unlisted.json', 'dist/unlisted.json', 'dist/assets/index-stale.js'):
            extra = self.root / name
            extra.write_bytes(b'synthetic-only')
            self.run_packager(success=False)
            extra.unlink()
        script = next((self.root / 'dist/assets').glob('index-*.js'))
        script.write_bytes(script.read_bytes() + b'\n// different release')
        self.assertIn('built files have changed', self.run_packager(success=False))
        self.assertFalse(self.zip.exists())

    def test_incomplete_source_or_runtime_preserves_previous_builds(self):
        self.zip.write_bytes(b'previous ZIP')
        self.sums.write_bytes(b'previous checksums')
        platform = self.out / 'Headquarters-Mac-Apple-Silicon.zip'
        platform.write_bytes(b'previous platform')
        runtime = self.root / 'runtimes' / ('node-' + release.RUNTIME + '-darwin-arm64')
        (runtime / 'bin').mkdir(parents=True)
        (runtime / 'bin/node').write_bytes(b'synthetic')
        (runtime / 'LICENSE').write_bytes(b'synthetic')
        error = self.run_packager('--runtimes', runtime.parent, success=False)
        self.assertIn('Runtime or license mismatch', error)
        (self.root / 'node_modules/react/LICENSE').unlink()
        self.run_packager(success=False)
        self.assertEqual(self.zip.read_bytes(), b'previous ZIP')
        self.assertEqual(self.sums.read_bytes(), b'previous checksums')
        self.assertEqual(platform.read_bytes(), b'previous platform')
        self.assertEqual(len(list(self.out.iterdir())), 3)

    def test_reject_ambiguous_or_escaping_source_list(self):
        names = release.source_names(self.root)
        for extra in ['../scratch', '/absolute', 'src/App.tsx', 'src/app.tsx',
                      r'src\file', 'node_modules/example.js', 'src/.draft/example.json']:
            (self.root / release.LIST).write_text('\n'.join(sorted(names + [extra])) + '\n', encoding='utf-8')
            with self.assertRaises(ValueError, msg=extra):
                release.source_names(self.root)


class MailBridgeTests(unittest.TestCase):
    def test_mail_pipe_selectors(self):
        # A JS-only test of the script cannot detect an invented selector in
        # the SDK-free declarations. Exercise the release guard independently.
        sys.path.insert(0, str(ROOT))
        from mac.bundle import check_mail_reader
        check_mail_reader(b'\0readDataToEndOfFileAndReturnError:\0')
        for invalid in [b'\0readToEndReturningError:\0', b'\0unrelated:\0',
                        b'\0readDataToEndOfFileAndReturnError:\0readToEndReturningError:\0']:
            with self.assertRaisesRegex(ValueError, 'NSFileHandle'):
                check_mail_reader(invalid)

    @unittest.skipUnless(sys.platform == 'darwin', 'Requires macOS Foundation and osascript')
    def test_native_mail_worker(self):
        # Compile the actual worker against Apple's SDK. Use real pipes in both
        # directions, replacing the Mail application with a single empty fixture.
        header = (ROOT / 'mac/mailSync.h').read_text(encoding='utf-8')
        target = "Application('com.apple.mail')"
        self.assertEqual(header.count(target), 1)
        fixture = header.replace(target, """({
            running: () => true, accounts: () => [{id: () => 'one', name: () => 'Example',
            emailAddresses: () => [], mailboxes: []}]})""".replace('\n', ' '))
        self.assertNotIn('Application(', fixture)
        self.assertNotIn('com.apple.mail', fixture)
        main = r"""
#include <stdlib.h>
int main(void) {
    @autoreleasepool {
        hqMailAccounts(^(id result, NSString *error) {
            NSArray *accounts = result[@"accounts"];
            if (error || accounts.count != 1 || ![accounts[0][@"label"] isEqualToString:@"Example"]) exit(1);
            hqMailPage(accounts[0][@"id"], @"", ^(id page, NSString *problem) {
                if (problem || !page || [page[@"items"] count] || ![page[@"next"] isEqualToString:@""]) exit(2);
                exit(0);
            });
        });
        [[NSRunLoop mainRunLoop] run];
        return 3;
    }
}
"""
        with tempfile.TemporaryDirectory() as scratch:
            source = Path(scratch) / 'mail.m'
            output = Path(scratch) / 'mail'
            (Path(scratch) / 'fixture.h').write_text(fixture, encoding='utf-8')
            source.write_text('#import "fixture.h"\n' + main, encoding='utf-8')
            subprocess.run(['xcrun', 'clang', '-fobjc-arc', '-fblocks', '-Werror=objc-method-access',
                            '-I', ROOT / 'mac', '-framework', 'Foundation', '-framework', 'AppKit',
                            '-framework', 'EventKit', source, '-o', output], check=True)
            subprocess.run([output], check=True, timeout=45)


if __name__ == '__main__':
    unittest.main(verbosity=2)
