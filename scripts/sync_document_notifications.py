"""Native Windows tray notifications for successfully saved Excel files."""

from collections import OrderedDict
from ctypes import sizeof
from itertools import count
from pathlib import Path
from threading import Lock


_NIS_HIDDEN = 1
_NIN_BALLOONHIDE = 0x0403
_NIN_BALLOONTIMEOUT = 0x0404
_NIN_BALLOONUSERCLICK = 0x0405
_NIIF_USER = 0x00000004
_MAX_ACTIVE_NOTIFICATIONS = 32


def open_saved_document(document_path, directory, data_root, open_path):
    """Open the saved workbook or fall back to its existing archive folder."""
    root = Path(data_root).resolve()
    folder = Path(directory).resolve()
    if not folder.is_relative_to(root):
        return
    if document_path:
        path = Path(document_path).resolve()
        if path.parent == folder and path.is_file() and path.suffix.lower() == '.xlsx':
            try:
                open_path(str(path))
                return
            except OSError:
                pass
    while folder != root and not folder.is_dir():
        folder = folder.parent
    if folder.is_dir():
        open_path(str(folder))


def _windows_text(text, max_units):
    return text.encode('utf-16-le')[:max_units * 2].decode('utf-16-le', errors='ignore')


class DocumentTrayNotifications:
    """Keep each notification tied to its own shell ID and saved file.

    pystray uses one icon ID for its generic notices and does not handle balloon
    clicks. Give each actionable notice its own temporary icon on that same
    window so a late click or a generic notice cannot open the wrong file.
    """

    def __init__(self, icon, native, on_click):
        self._icon = icon
        self._native = native
        self._on_click = on_click
        self._lock = Lock()
        self._ids = count(1)
        self._targets = OrderedDict()
        self._closed = False
        self._original_handler = icon._message_handlers[native.WM_NOTIFY]
        icon._message_handlers[native.WM_NOTIFY] = self._on_notification

    def _shell_call(self, command, notification_id, flags=0, **data):
        native = self._native
        return native.Shell_NotifyIcon(command, native.NOTIFYICONDATAW(
            cbSize=sizeof(native.NOTIFYICONDATAW), hWnd=self._icon._hwnd,
            uID=notification_id, uFlags=flags, **data,
        ))

    def send(self, title, message, document_path, directory):
        native = self._native
        with self._lock:
            if self._closed or not self._icon.visible or not self._icon._hwnd or not self._icon._icon_handle:
                return False
            while len(self._targets) >= _MAX_ACTIVE_NOTIFICATIONS:
                expired_id, _target = self._targets.popitem(last=False)
                self._shell_call(native.NIM_DELETE, expired_id)
            notification_id = next(self._ids)
            if notification_id == (id(self._icon) & 0xffffffff):
                notification_id = next(self._ids)
            if not self._shell_call(
                native.NIM_ADD, notification_id, native.NIF_MESSAGE | native.NIF_ICON,
                uCallbackMessage=native.WM_NOTIFY, hIcon=self._icon._icon_handle,
            ):
                return False
            hint = '点击打开文件' if document_path else '点击打开目录'
            if not self._shell_call(
                native.NIM_MODIFY, notification_id, native.NIF_INFO,
                szInfo=f'{_windows_text(message, 240)}\n{hint}', szInfoTitle=_windows_text(title, 63),
                dwInfoFlags=_NIIF_USER, hBalloonIcon=self._icon._icon_handle,
            ):
                self._shell_call(native.NIM_DELETE, notification_id)
                return False
            self._targets[notification_id] = (document_path, directory)
            return True

    def send_message(self, title, message):
        """Show a non-actionable balloon using the assistant's tray icon."""
        with self._lock:
            if self._closed or not self._icon.visible or not self._icon._hwnd or not self._icon._icon_handle:
                return False
            return bool(self._shell_call(
                self._native.NIM_MODIFY, id(self._icon) & 0xffffffff, self._native.NIF_INFO,
                szInfo=_windows_text(message, 240), szInfoTitle=_windows_text(title, 63),
                dwInfoFlags=_NIIF_USER, hBalloonIcon=self._icon._icon_handle,
            ))

    def _on_notification(self, notification_id, event):
        with self._lock:
            target = self._targets.get(notification_id)
            if target is not None and event == _NIN_BALLOONUSERCLICK:
                del self._targets[notification_id]
                self._shell_call(self._native.NIM_DELETE, notification_id)
            elif target is not None and event in (_NIN_BALLOONHIDE, _NIN_BALLOONTIMEOUT):
                # Keep the ID linked for a later Windows Action Center click.
                self._shell_call(self._native.NIM_MODIFY, notification_id, self._native.NIF_STATE,
                                 dwState=_NIS_HIDDEN, dwStateMask=_NIS_HIDDEN)
        if target is None:
            return self._original_handler(notification_id, event)
        if event == _NIN_BALLOONUSERCLICK:
            self._on_click(*target)
        return 0

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
            for notification_id in self._targets:
                self._shell_call(self._native.NIM_DELETE, notification_id)
            self._targets.clear()
            self._icon._message_handlers[self._native.WM_NOTIFY] = self._original_handler
