"""Windows Notification Center identity and restart-safe, per-file activation."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from xml.etree import ElementTree as ET

APP_ID = 'Chipmunks.PalmWarehouse.Sync'
DISPLAY_NAME = '掌上仓库ERP版同步助手'
SCHEME = 'palmwarehouse-document'
ACTIVATE = '--open-sync-notification'
ICON_BACKGROUND_COLOR = 'FF4F46E5'
_ICON_CACHE_DIR = ('Chipmunks', 'PalmWarehouse', 'Sync')
_ICON_CACHE_PREFIX = 'notification-icon-'
# Protocol-activated, unpackaged desktop apps use a stable stub ToastActivatorCLSID.
_TOAST_CLSID = '{52CA319A-263D-43C6-BA83-76A400F646A3}'


def sender_icon_path(entry_script, *, frozen=None, executable=None):
    """Resolve the icon used by the Start-menu identity Windows uses for toasts."""
    frozen = getattr(sys, 'frozen', False) if frozen is None else frozen
    if frozen:
        return str(Path(executable or sys.executable).resolve())
    return str(Path(entry_script).resolve().with_name('icon.ico'))


def _local_app_data_path(local_app_data=None):
    """Return a per-user directory suitable for Windows notification artwork."""
    if local_app_data:
        return Path(local_app_data).expanduser().resolve()
    configured = os.environ.get('LOCALAPPDATA', '').strip()
    if configured:
        return Path(configured).expanduser().resolve()
    # Keep source-mode tests and non-Windows development usable when the
    # Windows-specific environment variable is not present.
    return (Path.home() / 'AppData' / 'Local').resolve()


def materialize_notification_icon(entry_script, *, frozen=None, executable=None, local_app_data=None):
    """Expose the embedded icon at a stable path Windows can read from the registry.

    A one-file PyInstaller executable extracts to a temporary directory that is
    removed after process exit. Windows 10 can therefore lose the notification
    icon if the AUMID points only at that temporary executable or if the
    shortcut is not re-indexed. A per-user icon file avoids that lifetime
    problem. The content hash in the filename also lets the shell notice a
    changed icon after an update instead of serving a stale cached bitmap.
    """
    try:
        try:
            from .sync_assets import read_sync_asset
        except ImportError:
            from sync_assets import read_sync_asset

        data = read_sync_asset('icon.ico')
        if not data:
            raise ValueError('empty notification icon')
        digest = hashlib.sha256(data).hexdigest()[:16]
        directory = _local_app_data_path(local_app_data).joinpath(*_ICON_CACHE_DIR)
        directory.mkdir(parents=True, exist_ok=True)
        destination = directory / f'{_ICON_CACHE_PREFIX}{digest}.ico'
        if destination.is_file() and destination.read_bytes() == data:
            return str(destination)

        temporary = directory / f'.{destination.name}.{os.getpid()}.{id(data)}.tmp'
        try:
            temporary.write_bytes(data)
            os.replace(temporary, destination)
        finally:
            try:
                temporary.unlink()
            except FileNotFoundError:
                pass
        return str(destination)
    except (OSError, ValueError, ImportError, KeyError):
        # Registration must remain best-effort. The executable or source icon
        # is still a valid fallback when the per-user cache cannot be written.
        return sender_icon_path(entry_script, frozen=frozen, executable=executable)


def set_sender_shortcut_icon(link, entry_script):
    icon = sender_icon_path(entry_script)
    link.SetIconLocation(icon, 0)
    return icon


def install_sender(entry_script):
    import pythoncom
    import winreg
    from win32com.propsys import propsys, pscon
    from win32com.shell import shell, shellcon
    from pywintypes import IID

    # The tray window and its fallback balloons must share the shortcut's identity.
    shell.SetCurrentProcessExplicitAppUserModelID(APP_ID)
    exe = Path(sys.executable)
    args = []
    if not getattr(sys, 'frozen', False):
        exe = exe.with_name('pythonw.exe')
        args = [str(Path(entry_script).resolve())]
    link = pythoncom.CoCreateInstance(shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER, shell.IID_IShellLink)
    link.SetPath(str(exe))
    link.SetArguments(subprocess.list2cmdline(args))
    link.SetDescription(DISPLAY_NAME)
    set_sender_shortcut_icon(link, entry_script)
    notification_icon = materialize_notification_icon(entry_script)
    store = link.QueryInterface(propsys.IID_IPropertyStore)
    store.SetValue(pscon.PKEY_AppUserModel_ID, propsys.PROPVARIANTType(APP_ID))
    store.SetValue((pscon.PKEY_AppUserModel_ID[0], 26), propsys.PROPVARIANTType(IID(_TOAST_CLSID), pythoncom.VT_CLSID))
    store.Commit()
    programs = Path(shell.SHGetFolderPath(0, shellcon.CSIDL_PROGRAMS, None, 0))
    shortcut_path = programs / (DISPLAY_NAME + '.lnk')
    link.QueryInterface(pythoncom.IID_IPersistFile).Save(str(shortcut_path), 1)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, 'Software\\Classes\\AppUserModelId\\' + APP_ID) as key:
        winreg.SetValueEx(key, 'DisplayName', 0, winreg.REG_SZ, DISPLAY_NAME)
        # Unpackaged desktop toasts do not have manifest assets. Windows 10
        # relies on these explicit values, while Windows 11 also uses them to
        # render the app logo consistently in the notification history.
        winreg.SetValueEx(key, 'IconUri', 0, winreg.REG_SZ, notification_icon)
        winreg.SetValueEx(key, 'IconBackgroundColor', 0, winreg.REG_SZ, ICON_BACKGROUND_COLOR)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, 'Software\\Classes\\' + SCHEME) as key:
        winreg.SetValueEx(key, '', 0, winreg.REG_SZ, 'URL:掌上仓库单据')
        winreg.SetValueEx(key, 'URL Protocol', 0, winreg.REG_SZ, '')
        with winreg.CreateKey(key, r'shell\open\command') as command:
            cmd = subprocess.list2cmdline([str(exe), *args, ACTIVATE]) + ' "%1"'
            winreg.SetValueEx(command, '', 0, winreg.REG_SZ, cmd)

    # Retire only the old shortcut that this helper registered with the same ID.
    legacy = programs / '掌上仓库.lnk'
    if legacy.is_file():
        try:
            old = propsys.SHGetPropertyStoreFromParsingName(str(legacy))
            owner = old.GetValue(pscon.PKEY_AppUserModel_ID).GetValue()
            del old
            if owner == APP_ID:
                legacy.unlink()
                shell.SHChangeNotify(shellcon.SHCNE_DELETE, shellcon.SHCNF_PATHW, str(legacy), None)
        except (OSError, pythoncom.com_error):
            pass
    try:
        shell.SHChangeNotify(shellcon.SHCNE_UPDATEITEM, shellcon.SHCNF_PATHW, str(shortcut_path), None)
    except (OSError, pythoncom.com_error):
        pass


def document_uri(data_root, document):
    import win32crypt

    root = Path(data_root).resolve()
    path = Path(document).resolve()
    relative = path.relative_to(root)
    if path.suffix.lower() != '.xlsx':
        raise ValueError('通知只能打开已归档的 Excel 单据')
    # Authentication and encryption are scoped to this Windows user. The original
    # data root survives activation from Explorer with a different environment.
    data = json.dumps([str(root), str(relative)]).encode('utf-8')
    protected = win32crypt.CryptProtectData(data, APP_ID, None, None, None, 1)
    return SCHEME + ':open/' + base64.urlsafe_b64encode(protected).decode('ascii').rstrip('=')


def activate_document(uri, open_saved):
    import win32crypt

    match = re.fullmatch(SCHEME + r':open/([A-Za-z0-9_-]{1,16000})', uri)
    if not match:
        return
    token = match[1]
    protected = base64.urlsafe_b64decode(token + '=' * (-len(token) % 4))
    description, data = win32crypt.CryptUnprotectData(protected, None, None, None, 1)
    if description != APP_ID:
        return
    root, relative = map(Path, json.loads(data))
    if not root.is_absolute() or root.resolve() != root or relative.is_absolute() or '..' in relative.parts:
        return
    path = root / relative
    if path.resolve() == path and path.suffix.lower() == '.xlsx':
        open_saved(path, path.parent, root, os.startfile)


def make_toast(title, message, uri):
    root = ET.Element('toast', activationType='protocol', launch=uri)
    binding = ET.SubElement(ET.SubElement(root, 'visual'), 'binding', template='ToastGeneric')
    for line in (title, message):
        ET.SubElement(binding, 'text').text = ''.join(c for c in line if c.isprintable() or c == '\n')
    return ET.tostring(root, encoding='unicode')


def send(title, message, data_root, document=''):
    from winrt.runtime import ApartmentType, init_apartment, uninit_apartment
    from winrt.windows.data.xml.dom import XmlDocument
    from winrt.windows.ui.notifications import ToastNotification, ToastNotificationManager

    uri = document_uri(data_root, document) if document else SCHEME + ':dismiss'
    init_apartment(ApartmentType.SINGLE_THREADED)
    try:
        xml = XmlDocument()
        xml.load_xml(make_toast(title, message, uri))
        toast = ToastNotification(xml)
        if document:
            path = os.path.normcase(os.path.abspath(document))
            toast.tag = hashlib.sha256(path.encode('utf-8')).hexdigest()[:16]
            toast.group = 'documents'
        ToastNotificationManager.create_toast_notifier_with_id(APP_ID).show(toast)
    finally:
        uninit_apartment()
