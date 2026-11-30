"""Verify saved-file routing and forwarding of native shell callbacks."""

from ctypes import Structure
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from xml.etree.ElementTree import fromstring

from scripts import sync_notification_center as center
from scripts.sync_document_notifications import DocumentTrayNotifications, open_saved_document


class SavedDocumentActionTest(unittest.TestCase):
    def test_toast_sender_icon_uses_the_packaged_exe_or_development_icon(self):
        with TemporaryDirectory() as directory:
            scripts = Path(directory) / 'scripts'
            scripts.mkdir()
            entry_script = scripts / 'label_sync_server.py'
            icon = scripts / 'icon.ico'
            entry_script.touch()
            icon.touch()
            exe = Path(directory) / 'sync.exe'
            exe.touch()

            self.assertEqual(center.sender_icon_path(entry_script, frozen=False), str(icon.resolve()))
            self.assertEqual(
                center.sender_icon_path(entry_script, frozen=True, executable=exe),
                str(exe.resolve()),
            )
            link = Mock()
            self.assertEqual(center.set_sender_shortcut_icon(link, entry_script), str(icon.resolve()))
            link.SetIconLocation.assert_called_once_with(str(icon.resolve()), 0)

    def test_notification_icon_is_materialized_outside_the_one_file_extraction_folder(self):
        with TemporaryDirectory() as directory:
            entry_script = Path(directory) / 'label_sync_server.py'
            entry_script.touch()
            local_app_data = Path(directory) / 'LocalAppData'
            artwork = b'fake-ico-bytes'
            with patch('scripts.sync_assets.read_sync_asset', return_value=artwork):
                first = Path(center.materialize_notification_icon(
                    entry_script, frozen=True, executable=Path(directory) / 'helper.exe',
                    local_app_data=local_app_data,
                ))
                second = Path(center.materialize_notification_icon(
                    entry_script, frozen=True, executable=Path(directory) / 'helper.exe',
                    local_app_data=local_app_data,
                ))

            self.assertEqual(first, second)
            self.assertEqual(first.read_bytes(), artwork)
            self.assertEqual(first.parent.parts[-3:], ('Chipmunks', 'PalmWarehouse', 'Sync'))
            self.assertTrue(first.name.startswith('notification-icon-'))
            self.assertTrue(first.name.endswith('.ico'))

    def test_notification_icon_falls_back_to_the_packaged_executable_when_cache_is_unavailable(self):
        with TemporaryDirectory() as directory:
            entry_script = Path(directory) / 'label_sync_server.py'
            entry_script.touch()
            executable = Path(directory) / 'helper.exe'
            executable.touch()
            with patch('scripts.sync_assets.read_sync_asset', side_effect=OSError('asset unavailable')):
                self.assertEqual(
                    center.materialize_notification_icon(
                        entry_script, frozen=True, executable=executable,
                        local_app_data=Path(directory) / 'LocalAppData',
                    ),
                    str(executable.resolve()),
                )

    @unittest.skipUnless(os.name == 'nt', 'Windows per-user activation')
    def test_notification_xml_keeps_independent_authenticated_cold_start_targets(self):
        with TemporaryDirectory() as data:
            root = Path(data).resolve()
            for name in ('入库 & A.xlsx', '盘点 B.xlsx'):
                path = root / name
                path.touch()
                uri = center.document_uri(root, path)
                xml = fromstring(center.make_toast('上海花栗鼠 · 入库单已保存', '单号 A&B · 2 条明细', uri))
                self.assertEqual(xml.find('visual/binding/text[2]').text, '单号 A&B · 2 条明细')
                open_path = Mock()
                center.activate_document(xml.get('launch'), lambda file, folder, data_root, _:
                                         open_saved_document(file, folder, data_root, open_path))
                open_path.assert_called_once_with(str(path))
            rejected = Mock()
            center.activate_document(center.SCHEME + ':open/../../other.xlsx', rejected)
            rejected.assert_not_called()
            with self.assertRaises(ValueError):
                center.document_uri(root, root.parent / 'outside.xlsx')

    def test_file_then_folder_fallback(self):
        with TemporaryDirectory() as data:
            root = Path(data).resolve()
            folder = root / 'A仓' / '扫码出库订单'
            folder.mkdir(parents=True)
            file = folder / '出库单.xlsx'
            file.touch()
            open_path = Mock()
            open_saved_document(file, folder, root, open_path)
            open_path.assert_called_once_with(str(file))

            open_path.reset_mock()
            open_path.side_effect = [OSError('no Excel association'), None]
            open_saved_document(file, folder, root, open_path)
            self.assertEqual([call.args[0] for call in open_path.call_args_list], [str(file), str(folder)])

            file.unlink()
            open_path.reset_mock(side_effect=True)
            open_saved_document(file, folder, root, open_path)
            open_path.assert_called_once_with(str(folder))

            open_path.reset_mock()
            open_saved_document(file, root.parent, root, open_path)
            open_path.assert_not_called()


class _NotifyData(Structure):
    def __init__(self, **fields):
        self.__dict__.update(fields)


class WindowsDocumentTrayTest(unittest.TestCase):
    def setUp(self):
        self.native = SimpleNamespace(
            WM_NOTIFY=1, NIM_ADD=2, NIM_MODIFY=3, NIM_DELETE=4,
            NIF_MESSAGE=1, NIF_ICON=2, NIF_STATE=8, NIF_INFO=16,
            NOTIFYICONDATAW=_NotifyData, Shell_NotifyIcon=Mock(return_value=True),
        )
        self.original = Mock(return_value=42)
        self.click = Mock()
        self.icon = SimpleNamespace(_message_handlers={1: self.original}, visible=True, _hwnd=5, _icon_handle=7)
        self.notifier = DocumentTrayNotifications(self.icon, self.native, self.click)
        self.addCleanup(self.notifier.close)

    def test_each_click_uses_its_own_file_even_after_a_later_notice(self):
        for file in ('a.xlsx', 'b.xlsx'):
            self.assertTrue(self.notifier.send('同步完成', '文件已保存', file, 'folder'))
        calls = self.native.Shell_NotifyIcon.call_args_list
        ids = [call.args[1].uID for call in calls if call.args[0] == self.native.NIM_ADD]
        self.assertNotEqual(ids[0], ids[1])
        on_notify = self.icon._message_handlers[self.native.WM_NOTIFY]
        self.assertEqual(on_notify(123, 0x0205), 42)  # Original tray menu callback.
        on_notify(ids[0], 0x0405)
        on_notify(ids[1], 0x0405)
        on_notify(ids[0], 0x0405)
        self.assertEqual([call.args for call in self.click.call_args_list], [('a.xlsx', 'folder'), ('b.xlsx', 'folder')])

    def test_shell_send_failure_releases_native_icon_for_regular_fallback(self):
        self.native.Shell_NotifyIcon.side_effect = [True, False, True]
        self.assertFalse(self.notifier.send('同步完成', '文件已保存', '', 'folder'))
        self.assertEqual([call.args[0] for call in self.native.Shell_NotifyIcon.call_args_list], [2, 3, 4])

    def test_document_balloon_includes_the_assistant_icon(self):
        self.assertTrue(self.notifier.send('同步完成', '文件已保存', 'a.xlsx', 'folder'))
        info = next(call.args[1] for call in self.native.Shell_NotifyIcon.call_args_list
                    if call.args[0] == self.native.NIM_MODIFY)
        self.assertEqual(info.dwInfoFlags, 0x00000004)
        self.assertEqual(info.hBalloonIcon, self.icon._icon_handle)

    def test_non_actionable_balloon_includes_the_assistant_icon(self):
        self.assertTrue(self.notifier.send_message('同步地址已更新', '局域网地址已变化'))
        command, info = self.native.Shell_NotifyIcon.call_args.args
        self.assertEqual(command, self.native.NIM_MODIFY)
        self.assertEqual(info.dwInfoFlags, 0x00000004)
        self.assertEqual(info.hBalloonIcon, self.icon._icon_handle)

    def test_timed_out_icon_is_hidden_but_its_later_click_still_routes(self):
        self.assertTrue(self.notifier.send('同步完成', '文件已保存', 'a.xlsx', 'folder'))
        notification_id = self.native.Shell_NotifyIcon.call_args.args[1].uID
        on_notify = self.icon._message_handlers[self.native.WM_NOTIFY]
        on_notify(notification_id, 0x0404)
        command, data = self.native.Shell_NotifyIcon.call_args.args
        self.assertEqual(command, self.native.NIM_MODIFY)
        self.assertEqual((data.dwState, data.dwStateMask), (1, 1))
        on_notify(notification_id, 0x0405)
        self.click.assert_called_once_with('a.xlsx', 'folder')

    def test_closed_tray_restores_original_handler_and_releases_active_icon(self):
        self.assertTrue(self.notifier.send('同步完成', '文件已保存', 'a.xlsx', 'folder'))
        self.notifier.close()
        self.assertIs(self.icon._message_handlers[self.native.WM_NOTIFY], self.original)
        self.assertEqual(self.native.Shell_NotifyIcon.call_args.args[0], self.native.NIM_DELETE)
        self.assertFalse(self.notifier.send('同步完成', '文件已保存', 'b.xlsx', 'folder'))
