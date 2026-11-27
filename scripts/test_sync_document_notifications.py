"""Verify saved-file routing and forwarding of native shell callbacks."""

from ctypes import Structure
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from scripts.sync_document_notifications import DocumentTrayNotifications, open_saved_document


class SavedDocumentActionTest(unittest.TestCase):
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
