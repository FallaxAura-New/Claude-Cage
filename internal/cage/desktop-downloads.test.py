import errno
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


downloads = load('downloads', 'desktop-downloads.py')
copy = load('copy_download', 'save-download.py')


@unittest.skipUnless(sys.platform == 'linux', 'inotify is supplied by the Linux guest')
class DesktopDownloadsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.workspace = self.root / 'shared'
        self.workspace.mkdir()
        self.finished = threading.Event()
        self.manager = downloads.Downloads(self.root / 'private', str(self.workspace), copy.copy_to_workspace)
        original = self.manager.persist
        def persist(**options):
            original(**options)
            if self.manager.records and list(self.manager.records.values())[-1]['state'] in ('saved', 'failed', 'canceled'):
                self.finished.set()
        self.manager.persist = persist

    def wait(self):
        self.assertTrue(self.finished.wait(5), self.manager.snapshot())
        return self.manager.snapshot()[0]

    def test_chromium_partial_is_not_published_until_final_rename(self):
        target = Path(self.manager.begin('视频 #+%.mp4'))
        target.write_bytes(b'')  # Chromium reserves the destination first.
        temporary = target.with_name(target.name + '.crdownload')
        temporary.write_bytes(b'partial')
        self.assertFalse(self.finished.wait(.1))
        self.assertEqual(self.manager.snapshot()[0]['state'], 'downloading')
        self.assertFalse((self.workspace / 'Downloads').exists())
        with temporary.open('ab') as output:
            output.write(b' complete')
        temporary.rename(target)
        item = self.wait()
        self.assertEqual(item['state'], 'saved')
        self.assertEqual(Path(item['path']).read_bytes(), b'partial complete')

    def test_direct_export_waits_for_close_and_preserves_existing_file(self):
        (self.workspace / 'Downloads').mkdir()
        (self.workspace / 'Downloads' / 'video.mp4').write_bytes(b'original')
        target = Path(self.manager.begin('video.mp4'))
        with target.open('wb') as output:
            output.write(b'export')
            output.flush()
            self.assertFalse(self.finished.wait(.1))
        item = self.wait()
        self.assertEqual(item['name'], 'video (1).mp4')
        self.assertEqual(Path(item['path']).read_bytes(), b'export')
        self.assertEqual((self.workspace / 'Downloads' / 'video.mp4').read_bytes(), b'original')
        self.assertEqual(self.manager.host_visible_path(str(target)), item['path'])
        self.assertEqual(self.manager.host_visible_path(str(target.parent)), str(Path(item['path']).parent))
        self.assertEqual(self.manager.host_visible_path('/etc/passwd'), '/etc/passwd')

    def test_cancel_discards_partial_and_empty_download_completes_by_rename(self):
        target = Path(self.manager.begin('canceled.mp4'))
        temporary = target.with_name(target.name + '.crdownload')
        temporary.write_bytes(b'partial')
        temporary.unlink()
        self.assertEqual(self.wait()['state'], 'canceled')
        self.assertFalse((self.workspace / 'Downloads').exists())
        self.finished.clear()
        target = Path(self.manager.begin('empty.txt'))
        temporary = target.with_name(target.name + '.crdownload')
        temporary.write_bytes(b'')
        temporary.rename(target)
        item = self.wait()
        self.assertEqual(item['state'], 'saved')
        self.assertEqual(Path(item['path']).read_bytes(), b'')

    def test_rename_while_open_waits_for_remaining_writes_and_close(self):
        # Electron/Chromium renames an active Unconfirmed download into the
        # SaveFile destination while keeping its file descriptor open for
        # writing. Neither a 0-byte prefix nor a partial prefix may be published.
        staging = self.root / 'unconfirmed'
        staging.mkdir()
        for label, prefix in (('empty-prefix', b''), ('partial-prefix', b'A' * (2 * 65536))):
            with self.subTest(label=label):
                self.finished.clear()
                target = Path(self.manager.begin(f'{label}.mp4'))
                temp = staging / f'Unconfirmed-{label}.crdownload'
                remaining = bytes(range(256)) * 4096  # 1 MiB written after rename
                fd = os.open(temp, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
                try:
                    if prefix:
                        os.write(fd, prefix)
                    os.rename(temp, target)
                    self.assertFalse(self.finished.wait(.15))
                    self.assertEqual(self.manager.snapshot()[0]['state'], 'downloading')
                    self.assertFalse((self.workspace / 'Downloads' / target.name).exists())
                    for offset in range(0, len(remaining), 65536):
                        os.write(fd, remaining[offset:offset + 65536])
                    self.assertFalse(self.finished.wait(.1))
                finally:
                    os.close(fd)
                item = self.wait()
                expected = prefix + remaining
                self.assertEqual(item['state'], 'saved')
                self.assertEqual(item['receivedBytes'], len(expected))
                self.assertEqual(Path(item['path']).read_bytes(), expected)

    def test_rename_while_open_without_further_writes_completes_on_close(self):
        staging = self.root / 'unconfirmed-complete'
        staging.mkdir()
        target = Path(self.manager.begin('already-written.mp4'))
        temp = staging / 'Unconfirmed.crdownload'
        payload = b'complete-before-rename'
        fd = os.open(temp, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, payload)
            os.rename(temp, target)
            self.assertFalse(self.finished.wait(.15))
        finally:
            os.close(fd)
        item = self.wait()
        self.assertEqual(item['state'], 'saved')
        self.assertEqual(Path(item['path']).read_bytes(), payload)

    def test_rename_while_open_canceled_by_unlink_marks_canceled(self):
        staging = self.root / 'unconfirmed-cancel'
        staging.mkdir()
        target = Path(self.manager.begin('aborted.mp4'))
        temp = staging / 'Unconfirmed.crdownload'
        fd = os.open(temp, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, b'partial')
            os.rename(temp, target)
            self.assertFalse(self.finished.wait(.1))
            target.unlink()
        finally:
            os.close(fd)
        item = self.wait()
        self.assertEqual(item['state'], 'canceled')
        self.assertFalse((self.workspace / 'Downloads').exists())

    def test_proc_fallback_detects_open_writer_when_leases_unavailable(self):
        path = self.root / 'fallback.mp4'
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with mock.patch.object(downloads.fcntl, 'fcntl', side_effect=OSError(errno.EOPNOTSUPP, 'unsupported')):
                self.assertEqual(downloads.target_writer_state(path), 'open')
        finally:
            os.close(fd)
        with mock.patch.object(downloads.fcntl, 'fcntl', side_effect=OSError(errno.EOPNOTSUPP, 'unsupported')):
            self.assertEqual(downloads.target_writer_state(path), 'closed')

    def test_failed_copy_can_retry_after_restart_but_incomplete_cannot(self):
        def fail(*args):
            raise OSError('test disk full')
        self.manager.copier = fail
        target = Path(self.manager.begin('retry.mp4'))
        target.write_bytes(bytes(range(256)) * 1024)
        item = self.wait()
        self.assertEqual(item['state'], 'failed')
        self.assertTrue(item['retryable'])
        restored = downloads.Downloads(self.manager.directory, str(self.workspace), copy.copy_to_workspace)
        restored.save(restored.records[item['id']])
        self.assertEqual(restored.snapshot()[0]['state'], 'saved')
        self.assertEqual(Path(restored.snapshot()[0]['path']).read_bytes(), target.read_bytes())
        # A crash while Chromium is still writing must never promote partial data.
        records = json.loads(restored.manifest.read_text())
        records[0].update(state='downloading', complete=False)
        restored.manifest.write_text(json.dumps(records))
        interrupted = downloads.Downloads(self.manager.directory, str(self.workspace), copy.copy_to_workspace)
        self.assertFalse(interrupted.snapshot()[0]['retryable'])
        with self.assertRaises(ValueError): interrupted.retry(item['id'])

    def test_retry_remains_available_when_manifest_write_fails(self):
        def fail(*args):
            raise OSError('test destination full')
        self.manager.copier = fail
        target = Path(self.manager.begin('retry-manifest.txt'))
        target.write_bytes(b'complete file')
        item = self.wait()
        self.assertEqual(item['state'], 'failed')
        self.assertTrue(item['retryable'])
        self.finished.clear()

        # A temporary persistence failure must not leave a nonexistent save
        # worker marked as running forever.
        blocker = self.manager.manifest.with_suffix('.tmp')
        blocker.mkdir()
        with self.assertRaises(OSError):
            self.manager.retry(item['id'])
        retryable = self.manager.snapshot()[0]
        self.assertEqual(retryable['state'], 'failed')
        self.assertTrue(retryable['retryable'])
        self.assertEqual(target.read_bytes(), b'complete file')

        blocker.rmdir()
        self.manager.copier = copy.copy_to_workspace
        self.manager.retry(item['id'])
        saved = self.wait()
        self.assertEqual(saved['state'], 'saved')
        self.assertEqual(Path(saved['path']).read_bytes(), b'complete file')

    def test_failed_reveals_reuse_the_same_source_and_keep_manual_saves_quiet(self):
        home = self.root / 'home'
        home.mkdir()
        manager = downloads.Downloads(self.manager.directory, str(self.workspace),
                                      mock.Mock(side_effect=OSError('workspace full')),
                                      home_dir=home, watch_user_downloads=True)
        self.addCleanup(manager.close)
        path = home / 'Downloads' / 'report.txt'
        staged = self.root / 'staged'
        staged.write_bytes(b'complete')
        staged.rename(path)
        with manager.state_changed:
            self.assertTrue(manager.state_changed.wait_for(
                lambda: manager.snapshot() and manager.snapshot()[0]['state'] == 'failed', timeout=5))
        failed, = manager.snapshot()
        self.assertTrue(failed['retryable'])
        self.assertNotIn('autoPrompt', failed)

        # A repeated watcher event is not permission to publish another copy.
        manager._publish_user_file_quietly(path)
        self.assertEqual(manager.copier.call_count, 1)
        with self.assertRaisesRegex(ValueError, 'workspace full'):
            manager.resolve_open(str(path))
        self.assertEqual(manager.copier.call_count, 2)
        self.assertEqual(manager.snapshot(), [failed])

        manager.copier = copy.copy_to_workspace
        blocker = manager.manifest.with_suffix('.tmp')
        blocker.mkdir()
        with self.assertRaises(OSError):
            manager.resolve_open(str(path))
        self.assertEqual(manager.snapshot(), [failed])
        blocker.rmdir()
        result = manager.resolve_open(str(path))
        saved, = manager.snapshot()
        self.assertEqual(result['download_id'], failed['id'])
        self.assertIs(saved['autoPrompt'], False)
        self.assertEqual(Path(result['path']).read_bytes(), b'complete')
        self.assertEqual(list((self.workspace / 'Downloads').iterdir()), [Path(result['path'])])

    def test_changed_or_linked_user_sources_cannot_be_retried_after_restart(self):
        home = self.root / 'home'
        home.mkdir()
        path = home / 'report.txt'
        manager = downloads.Downloads(self.manager.directory, str(self.workspace),
                                      mock.Mock(side_effect=OSError('workspace full')), home_dir=home)
        for version in (b'v1', b'v2 longer'):
            path.write_bytes(version)
            with self.assertRaises(ValueError):
                manager.resolve_open(str(path))
        # Older versions could save several failures for the same bytes.
        records = json.loads(manager.manifest.read_text())
        records.append({**records[-1], 'id': '11111111-1111-4111-8111-111111111111'})
        manager.manifest.write_text(json.dumps(records))
        restored = downloads.Downloads(manager.directory, str(self.workspace), copy.copy_to_workspace, home_dir=home)
        self.assertEqual([item['retryable'] for item in restored.snapshot()], [True, False])
        with self.assertRaises(ValueError):
            restored.retry(records[0]['id'])
        path.rename(home / 'original')
        path.symlink_to(home / 'original')
        with self.assertRaises(ValueError):
            restored.retry(records[-1]['id'])
        self.assertFalse(any(item['retryable'] for item in restored.snapshot()))
        self.assertFalse((self.workspace / 'Downloads').exists())

    def test_failed_manifest_replace_does_not_leave_an_unissued_save_folder(self):
        with mock.patch.object(Path, 'replace', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.manager.begin('blocked')
        self.assertEqual(list(self.manager.directory.iterdir()), [])
        self.assertEqual(self.manager.snapshot(), [])
        target = Path(self.manager.begin('allowed'))
        target.write_bytes(b'works')
        self.assertEqual(self.wait()['state'], 'saved')

    def test_failed_final_manifest_does_not_report_or_replay_a_published_file(self):
        blocker = self.manager.manifest.with_suffix('.tmp')
        def publish(*args):
            result = copy.copy_to_workspace(*args)
            blocker.mkdir()
            return result
        self.manager.copier = publish
        target = Path(self.manager.begin('report.txt'))
        target.write_bytes(b'complete')
        with self.manager.state_changed:
            self.assertTrue(self.manager.state_changed.wait_for(
                lambda: self.manager.snapshot()[0]['state'] == 'failed', timeout=5))
        failed, = self.manager.snapshot()
        self.assertNotIn('path', failed)
        self.assertTrue(failed['retryable'])
        blocker.rmdir()
        restored = downloads.Downloads(self.manager.directory, str(self.workspace), copy.copy_to_workspace)
        original = self.workspace / 'Downloads' / 'report.txt'
        self.assertEqual(list(original.parent.iterdir()), [original])
        restored.retry(failed['id'])
        with restored.state_changed:
            self.assertTrue(restored.state_changed.wait_for(
                lambda: restored.snapshot()[0]['state'] == 'saved', timeout=5))
        saved = Path(restored.snapshot()[0]['path'])
        self.assertEqual(saved.name, 'report (1).txt')
        self.assertEqual(saved.read_bytes(), original.read_bytes())
        self.assertEqual(target.read_bytes(), b'complete')

    def test_recoverable_source_survives_ordinary_history_and_restarts(self):
        self.manager.copier = mock.Mock(side_effect=OSError('workspace full'))
        source = Path(self.manager.begin('precious.txt'))
        source.write_bytes(b'only complete copy')
        first = self.wait()['id']
        self.manager.copier = copy.copy_to_workspace
        for i in range(51):
            self.finished.clear()
            Path(self.manager.begin(f'new-{i}.txt')).write_bytes(b'saved')
            self.assertEqual(self.wait()['state'], 'saved')

        restored = downloads.Downloads(self.manager.directory, str(self.workspace), copy.copy_to_workspace)
        history = restored.snapshot()
        self.assertEqual(sum(r['state'] == 'saved' for r in history), 50)
        self.assertEqual([r['id'] for r in history if r['retryable']], [first])
        restored.retry(first)
        with restored.state_changed:
            self.assertTrue(restored.state_changed.wait_for(
                lambda: restored.snapshot()[0]['id'] == first and restored.snapshot()[0]['state'] == 'saved',
                timeout=5))
        self.assertEqual(Path(restored.snapshot()[0]['path']).read_bytes(), b'only complete copy')
        self.assertEqual(source.read_bytes(), b'only complete copy')
        self.assertEqual(len(restored.snapshot()), 50)

    def test_full_history_keeps_active_and_refills_pending_retries(self):
        self.manager.copier = mock.Mock(side_effect=OSError('workspace full'))
        failed = set()
        for i in range(51):
            self.finished.clear()
            Path(self.manager.begin(f'pending-{i}')).write_bytes(b'complete')
            failed.add(self.wait()['id'])
        # Fifty failures cannot block an unrelated SaveFile. Desktop has
        # no discard action to free a slot when a source cannot be copied.
        self.manager.copier = copy.copy_to_workspace
        for i in range(50):
            self.finished.clear()
            Path(self.manager.begin(f'ordinary-{i}')).write_bytes(b'saved')
            self.assertEqual(self.wait()['state'], 'saved')
        restored = downloads.Downloads(self.manager.directory, str(self.workspace), copy.copy_to_workspace)
        visible = {r['id'] for r in restored.snapshot() if r['retryable']}
        self.assertEqual(len(restored.snapshot()), 100)
        self.assertEqual(len(visible), 50)
        # A retry must still fit at the manifest's byte limit.
        limit = mock.patch.object(downloads, 'MANIFEST_LIMIT', restored.manifest.stat().st_size)
        limit.start()
        self.addCleanup(limit.stop)
        with self.assertRaises(ValueError):
            restored.begin('too-large')
        key = visible.pop()
        with restored.copy_lock:
            restored.retry(key)
            self.assertEqual(len(restored.snapshot()), 100)
            self.assertEqual([r['id'] for r in restored.snapshot() if r['state'] == 'saving'], [key])
        with restored.state_changed:
            self.assertTrue(restored.state_changed.wait_for(
                lambda: restored.snapshot()[0]['id'] == key and restored.snapshot()[0]['state'] == 'saved',
                timeout=5))
        self.assertEqual({r['id'] for r in restored.snapshot() if r['retryable']}, failed - {key})

    def test_invalid_names_and_symlinks_never_copy_arbitrary_files(self):
        for name in ['', '..', '../secret', 'a/b', 'a\\b', 'a\x00b', 'a\nb']:
            with self.assertRaises(ValueError): self.manager.begin(name)
        secret = self.root / 'secret'
        secret.write_bytes(b'private')
        target = Path(self.manager.begin('link.mp4'))
        temporary = target.with_name('link.tmp')
        temporary.symlink_to(secret)
        temporary.rename(target)
        self.assertEqual(self.wait()['state'], 'failed')
        self.assertFalse((self.workspace / 'Downloads').exists())

    @unittest.skipUnless(os.environ.get('DBUS_SESSION_BUS_ADDRESS'), 'run under dbus-run-session')
    def test_real_portal_savefile_response_and_cancel_openfile(self):
        import gi
        gi.require_version('Gio', '2.0')
        from gi.repository import Gio, GLib
        files = load('desktop_files', 'desktop-files.py')
        broker = files.Broker(self.root / 'uploads', downloads=self.manager)
        portal = files.Portal(broker)
        broker.deliver = portal.deliver
        threading.Thread(target=portal.run, daemon=True).start()
        client = Gio.DBusConnection.new_for_address_sync(os.environ['DBUS_SESSION_BUS_ADDRESS'],
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        responses, received = [], threading.Event()
        def response(_connection, _sender, _path, _interface, _signal, parameters):
            responses.append(parameters.unpack())
            received.set()
        client.signal_subscribe(None, 'org.freedesktop.portal.Request', 'Response', None, None,
                                Gio.DBusSignalFlags.NONE, response)
        result = client.call_sync('org.freedesktop.portal.Desktop', files.ROOT, files.PORTAL, 'SaveFile',
            GLib.Variant('(ssa{sv})', ('', '保存视频', {'current_name': GLib.Variant('s', '真实视频.mp4'),
                                                     'handle_token': GLib.Variant('s', 'save_probe')})),
            GLib.VariantType.new('(o)'), Gio.DBusCallFlags.NONE, 5000, None)
        self.assertTrue(result.unpack()[0].endswith('/save_probe'))
        self.assertTrue(received.wait(5))
        self.assertEqual(responses[0][0], 0)
        from urllib.parse import unquote, urlsplit
        target = Path(unquote(urlsplit(responses[0][1]['uris'][0]).path))
        target.write_bytes(b'real dbus export')
        self.assertEqual(Path(self.wait()['path']).read_bytes(), b'real dbus export')
        received.clear()
        client.call_sync('org.freedesktop.portal.Desktop', files.ROOT, files.PORTAL, 'OpenFile',
            GLib.Variant('(ssa{sv})', ('', '打开文件', {'handle_token': GLib.Variant('s', 'open_probe')})),
            GLib.VariantType.new('(o)'), Gio.DBusCallFlags.NONE, 5000, None)
        request = broker.snapshot()['uploads'][0]
        broker.cancel(request['id'])
        self.assertTrue(received.wait(5))
        self.assertEqual(responses[-1][0], 1)

        if os.environ.get('CAGE_TEST_CHROMIUM'):
            # Real Chromium uses the same portal backend as Electron. Do not set
            # CDP download behavior: it would bypass the broken SaveFile entry.
            from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
            import subprocess
            payload = bytes(range(256)) * 8192
            class DownloadHandler(BaseHTTPRequestHandler):
                def log_message(self, *_): pass
                def do_GET(self):
                    self.send_response(200)
                    self.send_header('Content-Type', 'video/mp4')
                    self.send_header('Content-Disposition', 'attachment; filename="chromium-video.mp4"')
                    self.send_header('Content-Length', str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
            server = ThreadingHTTPServer(('127.0.0.1', 0), DownloadHandler)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            profile = self.root / 'chromium'
            (profile / 'Default').mkdir(parents=True)
            (profile / 'Default/Preferences').write_text(json.dumps({'download': {'prompt_for_download': True}}))
            self.finished.clear()
            log = (self.root / 'chromium.log').open('w+')
            process = subprocess.Popen(['/usr/bin/chromium', f'--user-data-dir={profile}', '--no-first-run',
                '--no-default-browser-check', '--disable-background-networking', '--disable-gpu', '--password-store=basic',
                '--xdg-portal-required-version=3', f'http://127.0.0.1:{server.server_port}/video'],
                env={**os.environ, 'GTK_USE_PORTAL': '1'}, stdout=log, stderr=log)
            try:
                if not self.finished.wait(20):
                    log.seek(0)
                    self.fail('Chromium SaveFile did not complete: ' + log.read()[-3000:])
                item = self.manager.snapshot()[0]
                self.assertEqual(item['name'], 'chromium-video.mp4')
                self.assertEqual(item['state'], 'saved', item)
                self.assertEqual(Path(item['path']).read_bytes(), payload)
            finally:
                process.terminate()
                try: process.wait(timeout=5)
                except subprocess.TimeoutExpired: process.kill(); process.wait()
                log.close()
                server.shutdown()
                server.server_close()


class DesktopDownloadsDirectoryTests(unittest.TestCase):
    def test_downloads_directory_isolates_account_desktop_instances(self):
        base = Path.home() / '.local/share/workbench/desktop-downloads'
        account_id = 'a' * 24
        self.assertEqual(downloads.downloads_directory(None), base)
        self.assertEqual(downloads.downloads_directory('/run/desktop-session'), base)
        self.assertEqual(downloads.downloads_directory(f'/run/desktop-{account_id}'), base / f'desktop-{account_id}')
        self.assertEqual(downloads.downloads_directory('/run/desktop-not-valid'), base)

    def test_new_download_can_retry_when_initial_manifest_write_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / 'home' / 'Downloads'
            folder.mkdir(parents=True)
            workspace = root / 'shared'
            workspace.mkdir()
            manager = downloads.Downloads(root / 'private', str(workspace), copy.copy_to_workspace, home_dir=folder.parent)
            target = folder / 'report.txt'
            target.write_bytes(b'complete file')
            blocker = manager.manifest.with_suffix('.tmp')
            blocker.mkdir()
            with self.assertRaises(OSError):
                manager.resolve_open(str(target))
            self.assertEqual(manager.snapshot(), [])

            # The workbench completes a failed claim when it gets a JSON error.
            # A transport error would strand the portal request until timeout.
            files = load('desktop_files', 'desktop-files.py')
            replies = []
            broker = files.Broker(root / 'uploads', lambda request, paths: replies.append(paths), manager)
            key = broker.open_path(str(target), 'reveal', handle='/request/blocked')['id']
            error = broker.claim_open(key)['error']
            self.assertTrue(error)
            self.assertNotIn(str(root), error)
            broker.complete_open(key, error)
            self.assertEqual(replies, [None])
            self.assertFalse(broker.requests)

            blocker.rmdir()
            key = broker.open_path(str(target), 'reveal', handle='/request/restored')['id']
            result = broker.claim_open(key)
            self.assertEqual(Path(result['path']).read_bytes(), b'complete file')
            broker.complete_open(key)
            self.assertEqual(replies, [None, []])

    def test_uncommitted_failure_does_not_prune_saved_downloads(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / 'home' / 'Downloads'
            folder.mkdir(parents=True)
            workspace = root / 'shared'
            workspace.mkdir()
            manager = downloads.Downloads(root / 'private', str(workspace), copy.copy_to_workspace, home_dir=folder.parent)
            for i in range(50):
                target = folder / f'saved-{i}.txt'
                target.write_bytes(b'saved')
                manager.resolve_open(str(target))
            history = manager.snapshot()

            def fail(*args):
                manager.manifest.with_suffix('.tmp').mkdir()
                raise OSError('test destination full')

            manager.copier = fail
            target = folder / 'retry.txt'
            target.write_bytes(b'complete file')
            with self.assertRaises(ValueError):
                manager.resolve_open(str(target))
            self.assertEqual(manager.snapshot()[1:], history)
            self.assertTrue(manager.snapshot()[0]['retryable'])

    def test_user_home_downloads_export_on_reveal_and_reject_hidden_or_symlinks(self):
        root = Path(tempfile.mkdtemp(prefix='cage-user-dl-'))
        self.addCleanup(shutil.rmtree, root, True)
        home = root / 'home'
        user_downloads = home / 'Downloads'
        user_downloads.mkdir(parents=True)
        workspace = root / 'workspace'
        workspace.mkdir()
        manager = downloads.Downloads(root / 'private', str(workspace), copy.copy_to_workspace, home_dir=home)
        self.addCleanup(manager.close)

        # Empty $HOME/Downloads directory opens the host Downloads transfer directory.
        empty_dir = manager.resolve_open(str(user_downloads))
        self.assertEqual(empty_dir['path'], str(workspace / 'Downloads'))
        self.assertTrue(empty_dir['directory'])
        self.assertTrue((workspace / 'Downloads').is_dir())

        # Direct download placed in $HOME/Downloads (without SaveFile portal) exports on demand.
        ppt = user_downloads / '季度汇报.pptx'
        ppt.write_bytes(b'ppt-v1')
        first = manager.resolve_open(str(ppt))
        self.assertIn('download_id', first)
        self.assertFalse(first['directory'])
        self.assertEqual(Path(first['path']).read_bytes(), b'ppt-v1')
        snap = manager.snapshot()[0]
        self.assertEqual(snap['id'], first['download_id'])
        self.assertIs(snap['autoPrompt'], False)
        self.assertNotIn('sourcePath', snap)
        self.assertNotIn('sourceStat', snap)

        # Repeated Show in Folder reuses the same download record without duplicating files.
        second = manager.resolve_open(str(ppt))
        self.assertEqual(second['download_id'], first['download_id'])
        self.assertEqual(second['path'], first['path'])
        self.assertEqual(len(list((workspace / 'Downloads').iterdir())), 1)

        # Opening $HOME/Downloads now associates with the published download.
        folder = manager.resolve_open(str(user_downloads))
        self.assertEqual(folder['download_id'], first['download_id'])
        self.assertTrue(folder['directory'])

        # Updating the file on disk publishes the new content under a new download_id.
        ppt.write_bytes(b'ppt-v2-updated')
        third = manager.resolve_open(str(ppt))
        self.assertNotEqual(third['download_id'], first['download_id'])
        self.assertEqual(Path(third['path']).read_bytes(), b'ppt-v2-updated')

        # Sensitive dotfiles, symlinks, and paths outside $HOME are never exported.
        ssh_dir = home / '.ssh'
        ssh_dir.mkdir()
        secret_key = ssh_dir / 'id_ed25519'
        secret_key.write_bytes(b'private-key')
        self.assertEqual(manager.resolve_open(str(secret_key)), {'path': str(secret_key)})

        outside = root / 'outside.txt'
        outside.write_bytes(b'outside')
        link = user_downloads / 'escape.txt'
        link.symlink_to(outside)
        self.assertEqual(manager.resolve_open(str(link)), {'path': str(link)})
        self.assertEqual(manager.resolve_open('/etc/passwd'), {'path': '/etc/passwd'})

    @unittest.skipUnless(sys.platform == 'linux', 'writer detection uses the guest kernel')
    def test_reveal_waits_for_writer_to_close(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / 'home'
            folder = home / 'Downloads'
            folder.mkdir(parents=True)
            workspace = Path(tmp) / 'shared'
            workspace.mkdir()
            manager = downloads.Downloads(Path(tmp) / 'private', str(workspace), copy.copy_to_workspace, home_dir=home)
            target = folder / 'slides.pptx'
            with target.open('wb') as output:
                output.write(b'first')
                output.flush()
                with self.assertRaisesRegex(ValueError, '稍后重试'):
                    manager.resolve_open(str(target))
                self.assertEqual(manager.snapshot(), [])
                output.write(b' second')
            result = manager.resolve_open(str(target))
            self.assertEqual(Path(result['path']).read_bytes(), b'first second')

    @unittest.skipUnless(sys.platform == 'linux', 'inotify user Downloads watcher runs on Linux')
    def test_user_downloads_watcher_auto_publishes_and_deduplicates(self):
        root = Path(tempfile.mkdtemp(prefix='cage-watch-dl-'))
        self.addCleanup(shutil.rmtree, root, True)
        home = root / 'home'
        home.mkdir()
        workspace = root / 'workspace'
        workspace.mkdir()
        manager = downloads.Downloads(
            root / 'private', str(workspace), copy.copy_to_workspace,
            home_dir=home, watch_user_downloads=True,
        )
        self.addCleanup(manager.close)
        # Second instance sharing the same home skips duplicate watching via flock.
        second = downloads.Downloads(
            root / 'private-2', str(workspace), copy.copy_to_workspace,
            home_dir=home, watch_user_downloads=True,
        )
        self.addCleanup(second.close)
        self.assertIsNone(second._watcher_lock_fd)

        user_downloads = home / 'Downloads'
        # Temporary Chromium files and hidden files must be ignored.
        temp_file = user_downloads / 'deck.pptx.crdownload'
        temp_file.write_bytes(b'partial')
        hidden = user_downloads / '.hidden.pptx'
        hidden.write_bytes(b'hidden')
        # Rename into final name triggers auto-publish.
        final = user_downloads / 'deck.pptx'
        temp_file.rename(final)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            snap = manager.snapshot()
            if snap and snap[0]['state'] == 'saved':
                break
            time.sleep(0.05)
        snap = manager.snapshot()
        self.assertEqual(len(snap), 1)
        self.assertEqual(snap[0]['name'], 'deck.pptx')
        self.assertNotIn('autoPrompt', snap[0])
        self.assertEqual(Path(snap[0]['path']).read_bytes(), b'partial')

        # Show in Folder reuses the auto-published download_id cleanly.
        resolved = manager.resolve_open(str(final))
        self.assertEqual(resolved['download_id'], snap[0]['id'])
        self.assertEqual(resolved['path'], snap[0]['path'])


if __name__ == '__main__':
    unittest.main()
