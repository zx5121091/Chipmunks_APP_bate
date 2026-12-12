"""Warehouse export destinations shared by the roster and workbook routes."""

import hashlib
from datetime import date
import json
import os
import re
import tempfile
import threading
from pathlib import Path

try:
    from .sync_file_attributes import hide_windows_file
except ImportError:
    from sync_file_attributes import hide_windows_file


WAREHOUSE_ARCHIVE_API_VERSION = 1
DOCUMENT_FOLDERS = {
    'outbound': '扫码出库订单',
    'inbound': '扫码入库订单',
    'inventory': '库存盘点单',
}
_REGISTRY_NAME = '仓库归档目录映射.json'
_LEGACY_REGISTRY_NAME = '.warehouse-archive.json'
_ARCHIVE_LOCK = threading.Lock()
_INVALID_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_WINDOWS_DEVICE = re.compile(r'CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]', re.IGNORECASE)
_MAX_FOLDER_LENGTH = 64


def warehouse_name(value):
    name = value.strip() if isinstance(value, str) else ''
    if not name or len(name) > 255:
        raise ValueError('仓库名称为空或过长')
    name.encode('utf-8')
    return name


def _safe_folder(name):
    folder = _INVALID_CHARS.sub('_', name)[:_MAX_FOLDER_LENGTH].rstrip(' .') or '仓库'
    if _WINDOWS_DEVICE.fullmatch(folder.split('.', 1)[0].rstrip()):
        folder = f'仓库_{folder}'[:_MAX_FOLDER_LENGTH].rstrip(' .')
    return folder


def _checked_child(parent, name):
    child = parent / name
    if child.parent != parent or child.resolve() != child:
        raise OSError('仓库归档目录包含无效路径或目录链接')
    return child


def _read_registry(path):
    if not path.exists():
        return {}
    try:
        registry = json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(registry, dict):
            raise ValueError('registry must be an object')
        if any(warehouse_name(name) != name or not isinstance(folder, str) or
               not folder or _safe_folder(folder) != folder or
               folder.casefold() == _REGISTRY_NAME.casefold()
               for name, folder in registry.items()):
            raise ValueError('invalid warehouse directory mapping')
        if len({folder.casefold() for folder in registry.values()}) != len(registry):
            raise ValueError('duplicate warehouse directory mapping')
        return registry
    except (UnicodeError, ValueError) as error:
        raise OSError('仓库归档目录登记文件无效') from error


def _migrate_registry(root, registry_path):
    legacy_path = _checked_child(root, _LEGACY_REGISTRY_NAME)
    if not legacy_path.exists():
        return

    if not registry_path.exists():
        os.replace(legacy_path, registry_path)
        hide_windows_file(registry_path)
        return

    current_registry = _read_registry(registry_path)
    legacy_registry = _read_registry(legacy_path)
    merged_registry = dict(current_registry)
    folder_owners = {folder.casefold(): name for name, folder in merged_registry.items()}
    for name, folder in legacy_registry.items():
        current_folder = merged_registry.get(name)
        folder_owner = folder_owners.get(folder.casefold())
        if (current_folder is not None and current_folder != folder) or (
            folder_owner is not None and folder_owner != name
        ):
            raise OSError('新旧仓库归档目录映射冲突，原文件均已保留')
        merged_registry[name] = folder
        folder_owners[folder.casefold()] = name

    if merged_registry != current_registry:
        _write_registry(registry_path, merged_registry)
    legacy_path.unlink()
    hide_windows_file(registry_path)


def _write_registry(path, registry):
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode='w', encoding='utf-8', dir=path.parent, prefix='.warehouse-archive-',
            suffix='.tmp', delete=False,
        ) as output:
            temp_path = Path(output.name)
            json.dump(registry, output, ensure_ascii=False, indent=2)
        os.replace(temp_path, path)
        hide_windows_file(path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def migrate_warehouse_archive_registry(data_root):
    """Migrate and hide the warehouse folder map during assistant startup."""
    root = Path(data_root).resolve()
    root.mkdir(parents=True, exist_ok=True)
    with _ARCHIVE_LOCK:
        registry_path = _checked_child(root, _REGISTRY_NAME)
        _migrate_registry(root, registry_path)
        if registry_path.exists():
            hide_windows_file(registry_path)
        return registry_path


def _allocate_folder(name, occupied):
    base = _safe_folder(name)
    # Invalid or truncated names get their own stable spelling, keeping the clean
    # spelling available to a warehouse whose actual name matches it.
    if base == name and base.casefold() not in occupied and not base.casefold().endswith(('.xlsx', '.json')):
        return base
    digest = hashlib.sha256(name.encode('utf-8')).hexdigest()
    for length in (8, 12, 16, 24, 32):
        suffix = f' ({digest[:length]})'
        candidate = f'{base[:_MAX_FOLDER_LENGTH - len(suffix)].rstrip(" .")}{suffix}'
        if candidate.casefold() not in occupied:
            return candidate
    raise OSError('无法为该仓库分配归档目录')


def ensure_warehouse_folders(data_root, names):
    """Create missing folders. The exact display name is shared by PDA and ERP records."""
    names = list(dict.fromkeys(warehouse_name(name) for name in names))
    if not names:
        return {}

    with _ARCHIVE_LOCK:
        root = Path(data_root).resolve()
        root.mkdir(parents=True, exist_ok=True)
        registry_path = _checked_child(root, _REGISTRY_NAME)
        _migrate_registry(root, registry_path)
        registry = _read_registry(registry_path)
        hide_windows_file(registry_path)
        added_names = [name for name in names if name not in registry]
        if added_names:
            occupied = {child.name.casefold() for child in root.iterdir()}
            occupied.update(folder.casefold() for folder in registry.values())
            occupied.add(_REGISTRY_NAME.casefold())
            occupied.add(_LEGACY_REGISTRY_NAME.casefold())
            for name in added_names:
                registry[name] = _allocate_folder(name, occupied)
                occupied.add(registry[name].casefold())

        folders = {name: _checked_child(root, registry[name]) for name in names}
        children = [
            _checked_child(folder, category)
            for folder in folders.values()
            for category in DOCUMENT_FOLDERS.values()
        ]
        # Commit assignments before creating directories so an interrupted mkdir
        # can retry with the same names rather than allocating alternate folders.
        if added_names:
            _write_registry(registry_path, registry)
        for folder in children:
            folder.mkdir(parents=True, exist_ok=True)
        return folders


def document_archive_details(workbook, document_type):
    """Use the PDA document's date, also when a historical snapshot is uploaded again."""
    number_header, sheet_name = ('入库单号', '入库明细') if document_type == 'inbound' else ('盘点单号', '盘点明细')
    if sheet_name not in workbook.sheetnames:
        return None, {}
    rows = workbook[sheet_name].values
    columns = {value: index for index, value in enumerate(next(rows, ()))}
    def field(row, key):
        index = columns.get(key)
        return str(row[index]).strip() if index is not None and row[index] is not None else ''

    number = account = ''
    earliest = None
    models = set()
    for row in rows:
        number = number or field(row, number_header)
        account = account or field(row, '账套名称')
        created = re.match(r'^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]|$)', field(row, '创建时间'))
        if created:
            try:
                day = date(*map(int, created.groups()))
                earliest = min(day, earliest) if earliest else day
            except ValueError:
                pass
        if document_type == 'inventory':
            code, model = field(row, '存货编码'), field(row, '型号')
            if code:
                models.add((code.lower(),))
            elif model:
                models.add((model.upper(), field(row, '版本号').upper()))
    dated_number = re.fullmatch(r'(?:PD|RK|II)[-/_](\d{4})[-/_](\d{2})[-/_](\d{2})[-/_]\d+', number, re.I)
    if dated_number:
        try:
            earliest = date(*map(int, dated_number.groups()))
        except ValueError:
            pass
    details = {'document_no': number} if number else {}
    if account:
        details['account'] = account
    if document_type == 'inventory' and ('存货编码' in columns or '型号' in columns):
        details['model_count'] = len(models)
    return earliest, details


def get_document_save_path(data_root, filename, document_type, name='', document_date=None):
    if isinstance(name, str) and not name.strip():
        return os.path.join(data_root, filename)
    name = warehouse_name(name)
    root = ensure_warehouse_folders(data_root, [name])[name]
    folder = root / DOCUMENT_FOLDERS[document_type]
    if document_date and document_type in ('inbound', 'inventory'):
        folder = _checked_child(folder, document_date.strftime('%y-%m月'))
        folder.mkdir(exist_ok=True)
    return str(_checked_child(folder, filename))


def inbound_archive_files(data_root):
    """Only inspect assistant destinations. Never recurse into arbitrary user folders."""
    root = Path(data_root).resolve()
    folders = [root]
    for name in _read_registry(_checked_child(root, _REGISTRY_NAME)).values():
        folder = _checked_child(_checked_child(root, name), DOCUMENT_FOLDERS['inbound'])
        if folder.is_dir():
            folders.append(folder)
            with os.scandir(folder) as entries:
                for entry in entries:
                    if re.fullmatch(r'\d{2}-\d{2}月', entry.name) and entry.is_dir(follow_symlinks=False):
                        folders.append(_checked_child(folder, entry.name))
    for folder in folders:
        with os.scandir(folder) as entries:
            for entry in entries:
                if (entry.name.lower().endswith('.xlsx') and not entry.name.startswith('~$')
                        and not re.search(r'_[0-9a-f]{32}\.tmp\.xlsx$', entry.name)
                        and entry.is_file(follow_symlinks=False)):
                    yield entry
