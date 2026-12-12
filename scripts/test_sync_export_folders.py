"""Exercise warehouse folder creation and workbook uploads through CherryPy."""

import io
import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode
from wsgiref.util import setup_testing_defaults

from openpyxl import Workbook, load_workbook

from scripts import label_sync_server as server
from scripts.sync_export_folders import DOCUMENT_FOLDERS, ensure_warehouse_folders, migrate_warehouse_archive_registry


class WarehouseArchiveTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(server, 'DATA_ROOT', str(self.root)))
        stack.enter_context(patch.object(server, 'read_sync_pairing_key', return_value='test-key'))
        stack.enter_context(patch.object(server, 'log'))
        stack.enter_context(patch.object(server, 'get_lan_ipv4_addresses', return_value=[]))
        self.notifications = stack.enter_context(patch.object(server, 'publish_business_notification'))

    def request(self, endpoint, *, method='POST', params=None, body=b'', content_type='application/json', key='test-key'):
        path = {
            server.Health: '/health', server.Warehouses: '/warehouses', server.Inbound: '/inbound',
            server.Outbound: '/outbound', server.Inventory: '/inventory',
        }[type(endpoint)]
        config = {
            'request.dispatch': server.cherrypy.dispatch.MethodDispatcher(),
            'tools.cors.on': True,
        }
        if isinstance(endpoint, server.Warehouses):
            config['request.process_request_body'] = False
        tree = type(server.cherrypy.tree)()
        app = tree.mount(endpoint, path, {'/': config})
        environ = {}
        setup_testing_defaults(environ)
        environ.update({
            'REQUEST_METHOD': method,
            'PATH_INFO': path,
            'QUERY_STRING': urlencode(params or {}),
            'CONTENT_TYPE': content_type,
            'CONTENT_LENGTH': str(len(body)),
            'HTTP_X_SYNC_PAIRING_KEY': key,
            'wsgi.input': io.BytesIO(body),
        })
        response = {}

        def start_response(status, headers, _exc_info=None):
            response['status'] = int(status.split(' ', 1)[0])

        with patch.object(app.log, 'access'):
            data = b''.join(tree(environ, start_response))
        return response['status'], json.loads(data) if data else None

    def sync_roster(self, *items, key='test-key'):
        body = json.dumps({'warehouses': list(items)}, ensure_ascii=False).encode('utf-8')
        return self.request(server.Warehouses(), body=body, key=key)

    def upload(self, endpoint, *, quantity=4, body=None, **params):
        body = body if body is not None else self.workbook_bytes(quantity)
        status, result = self.request(
            endpoint, params=params, body=body,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        self.assertEqual(status, 200)
        self.assertTrue(result['success'], result)
        return result

    @staticmethod
    def workbook_bytes(quantity, archive_id=None, revision=None):
        workbook = Workbook()
        if archive_id:
            workbook.properties.subject = 'palm-inventory:' + archive_id
        if revision is not None:
            workbook.properties.keywords = f'palm-inventory-revision:{revision}'
        workbook.active.append(['数量'])
        workbook.active.append([quantity])
        stream = io.BytesIO()
        workbook.save(stream)
        return stream.getvalue()

    def test_capability_and_pairing(self):
        status, health = self.request(server.Health(), method='GET')
        self.assertEqual(status, 200)
        self.assertEqual(health['warehouseArchiveApiVersion'], 1)
        self.assertEqual(health['inboundArchiveApiVersion'], 1)
        status, result = self.sync_roster({'id': 'w1', 'name': '主仓'}, key='wrong-key')
        self.assertEqual(status, 401)
        self.assertEqual(result['code'], 'SYNC_PAIRING_REQUIRED')
        self.assertEqual(list(self.root.iterdir()), [])

    def test_roster_precreates_missing_folders_and_keeps_removed_or_renamed_ones(self):
        status, result = self.sync_roster({'id': 'w1', 'name': '主仓'}, {'id': 'w2', 'name': '备仓'})
        self.assertEqual((status, result), (200, {'success': True, 'count': 2}))
        old_file = self.root / '主仓' / DOCUMENT_FOLDERS['outbound'] / '历史文件.xlsx'
        old_file.write_bytes(b'history')
        status, result = self.sync_roster({'id': 'w1', 'name': '新主仓'})
        self.assertEqual((status, result), (200, {'success': True, 'count': 1}))
        for name in ('主仓', '备仓', '新主仓'):
            for folder in DOCUMENT_FOLDERS.values():
                self.assertTrue((self.root / name / folder).is_dir())
        self.assertEqual(old_file.read_bytes(), b'history')

    def test_legacy_registry_is_renamed_without_changing_folder_assignments(self):
        legacy_path = self.root / '.warehouse-archive.json'
        legacy_content = json.dumps({'无锡总仓': '无锡总仓', '上海研发仓': '上海研发仓'}, ensure_ascii=False)
        legacy_path.write_text(legacy_content, encoding='utf-8')

        folders = ensure_warehouse_folders(self.root, ['无锡总仓'])

        current_path = self.root / '仓库归档目录映射.json'
        self.assertFalse(legacy_path.exists())
        self.assertEqual(json.loads(current_path.read_text(encoding='utf-8')), {
            '无锡总仓': '无锡总仓', '上海研发仓': '上海研发仓',
        })
        self.assertEqual(folders['无锡总仓'], self.root / '无锡总仓')

    def test_startup_registry_migration_does_not_require_a_warehouse_request(self):
        legacy_path = self.root / '.warehouse-archive.json'
        legacy_path.write_text(json.dumps({'上海研发仓': '上海研发仓'}, ensure_ascii=False), encoding='utf-8')

        current_path = migrate_warehouse_archive_registry(self.root)

        self.assertEqual(current_path.name, '仓库归档目录映射.json')
        self.assertFalse(legacy_path.exists())
        self.assertEqual(json.loads(current_path.read_text(encoding='utf-8')), {'上海研发仓': '上海研发仓'})

    def test_registry_migration_merges_nonconflicting_files_and_preserves_conflicts(self):
        current_path = self.root / '仓库归档目录映射.json'
        legacy_path = self.root / '.warehouse-archive.json'
        current_path.write_text(json.dumps({'主仓': '主仓'}, ensure_ascii=False), encoding='utf-8')
        legacy_path.write_text(json.dumps({'备仓': '备仓'}, ensure_ascii=False), encoding='utf-8')

        ensure_warehouse_folders(self.root, ['主仓', '备仓'])

        self.assertFalse(legacy_path.exists())
        self.assertEqual(json.loads(current_path.read_text(encoding='utf-8')), {
            '主仓': '主仓', '备仓': '备仓',
        })

        conflict_root = self.root / 'registry-conflict'
        conflict_root.mkdir()
        conflict_current_path = conflict_root / '仓库归档目录映射.json'
        conflict_legacy_path = conflict_root / '.warehouse-archive.json'
        conflict_current_path.write_text(json.dumps({'主仓': '主仓'}, ensure_ascii=False), encoding='utf-8')
        conflict_legacy_path.write_text(json.dumps({'主仓': '旧主仓'}, ensure_ascii=False), encoding='utf-8')
        current_content = conflict_current_path.read_bytes()
        legacy_content = conflict_legacy_path.read_bytes()
        with self.assertRaisesRegex(OSError, '映射冲突'):
            ensure_warehouse_folders(conflict_root, ['主仓'])
        self.assertEqual(conflict_current_path.read_bytes(), current_content)
        self.assertEqual(conflict_legacy_path.read_bytes(), legacy_content)

    def test_uploads_archive_all_types_and_share_the_name_across_pda_and_erp_ids(self):
        for endpoint, category, warehouse_id in (
            (server.Outbound(), 'outbound', 'w1'),
            (server.Inbound(), 'inbound', 'w1'),
            (server.Inventory(), 'inventory', 'erp-account:one'),
        ):
            with self.subTest(category=category):
                args = dict(
                    warehouse_id=warehouse_id, warehouse_name='主仓', erp_account_key='one',
                    file_name='原有文件名_2026-11-09.xlsx',
                )
                archive_id = 'same-count' if category == 'inventory' else None
                result = self.upload(endpoint, body=self.workbook_bytes(4, archive_id), **args)
                self.assertEqual(result['fileName'], args['file_name'])
                expected = self.root / '主仓' / DOCUMENT_FOLDERS[category] / args['file_name']
                self.assertEqual(Path(result['path']), expected)
                self.assertTrue(expected.is_file())
                # Re-sync the same document into its original path and filename.
                result = self.upload(endpoint, body=self.workbook_bytes(7, archive_id), **args)
                self.assertEqual(Path(result['path']), expected)
                workbook = load_workbook(expected)
                try:
                    self.assertEqual(workbook.active['A2'].value, 7)
                    self.assertTrue(workbook.active['A1'].font.bold)
                finally:
                    workbook.close()
                self.assertEqual(list(expected.parent.iterdir()), [expected])
                self.notifications.assert_called_with(
                    category, 'success', count=1, file_name=args['file_name'], document_path=str(expected),
                )
        self.assertEqual([path.name for path in self.root.iterdir() if path.is_dir()], ['主仓'])

    def test_legacy_uploads_and_unpack_label_export_use_original_root(self):
        for endpoint in (server.Inbound(), server.Outbound(), server.Inventory()):
            result = self.upload(endpoint, file_name='旧版文件.xlsx')
            # The inbound/outbound file in the common root has no inventory identity.
            name = '旧版文件 (2).xlsx' if isinstance(endpoint, server.Inventory) else '旧版文件.xlsx'
            self.assertEqual(Path(result['path']), self.root / name)
        result = self.upload(server.Inventory(), name_suffix='拆包标签', warehouse_name='主仓')
        self.assertEqual(Path(result['path']), self.root / '拆包标签.xlsx')
        self.assertFalse((self.root / '主仓').exists())
        self.notifications.assert_called_with('order_labels', 'success', count=1, file_name='拆包标签.xlsx')

    def test_monthly_archives_follow_document_date_on_both_accounts_and_retries(self):
        for account, warehouse in [('shanghai-chipmunk', '无锡总仓'), ('wuxi-duneng', '无锡仓库')]:
            for category, endpoint, number_header, prefix in (
                ('inbound', server.Inbound(), '入库单号', 'II'),
                ('inventory', server.Inventory(), '盘点单号', 'PD'),
            ):
                folder = ensure_warehouse_folders(self.root, [warehouse])[warehouse] / DOCUMENT_FOLDERS[category]
                old = folder / '旧文件.xlsx'
                old.write_bytes(b'previous archive')
                for date, month in [('2026-12-31', '26-12月'), ('2027-01-01', '27-01月')]:
                    no = f'{prefix}-{date}-01'
                    workbook = Workbook()
                    if category == 'inventory':
                        workbook.properties.subject = 'palm-inventory:' + no
                    sheet = workbook.active
                    sheet.title = '入库明细' if category == 'inbound' else '盘点明细'
                    sheet.append([number_header, '创建时间', '存货编码', '型号', '版本号'])
                    for code, version in [('X', '1'), ('x', '2'), ('Y', '1'), ('', '1'), ('', '2')]:
                        sheet.append([no, '2027/1/2 09:00', code, 'A', version])
                    stream = io.BytesIO()
                    workbook.save(stream)
                    for _ in range(2):
                        result = self.upload(endpoint, warehouse_name=warehouse, erp_account_key=account,
                                             file_name='单据.xlsx', body=stream.getvalue())
                        self.assertEqual(Path(result['path']), folder / month / '单据.xlsx')
                        details = self.notifications.call_args.kwargs
                        self.assertEqual(details['document_no'], no)
                        self.assertEqual(details['account'], server.ERP_ACCOUNT_NAMES[account])
                        self.assertEqual(details['count'], 5)
                        if category == 'inventory':
                            self.assertEqual(details['model_count'], 4)
                self.assertEqual(old.read_bytes(), b'previous archive')

    def test_legacy_number_uses_earliest_saved_date_even_if_rows_are_reversed(self):
        for days in [('2027/1/2 10:00', '2026/12/31 15:00'), ('2026/12/31 15:00', '2027/1/2 10:00')]:
            workbook = Workbook()
            workbook.active.title = '入库明细'
            workbook.active.append(['入库单号', '创建时间'])
            for day in days:
                workbook.active.append(['历史单号', day])
            stream = io.BytesIO()
            workbook.save(stream)
            result = self.upload(server.Inbound(), body=stream.getvalue(), warehouse_name='主仓', file_name='旧单')
            self.assertEqual(Path(result['path']), self.root / '主仓' / DOCUMENT_FOLDERS['inbound'] / '26-12月' / '旧单.xlsx')

    def test_same_workbook_name_in_different_warehouses_keeps_both_files(self):
        first = self.upload(server.Outbound(), file_name='同名.xlsx', warehouse_name='主仓')
        first_path = Path(first['path'])
        first_content = first_path.read_bytes()
        second = self.upload(server.Outbound(), file_name='同名.xlsx', warehouse_name='备仓', quantity=7)
        self.assertEqual(Path(second['path']), self.root / '备仓' / DOCUMENT_FOLDERS['outbound'] / '同名.xlsx')
        self.assertEqual(first_path.read_bytes(), first_content)

    @staticmethod
    def inbound_bytes(identity, revision, quantities, date='2026/12/31 16:00'):
        workbook = Workbook()
        if identity is not None:
            workbook.properties.subject = 'palm-inbound:' + identity
        if revision is not None:
            workbook.properties.keywords = f'palm-inbound-revision:{revision}'
        sheet = workbook.active
        sheet.title = '入库明细'
        sheet.append(['入库单号', '存货编码', '数量', '创建时间'])
        for quantity in quantities:
            sheet.append(['ERP-001', 'X', quantity, date])
        stream = io.BytesIO()
        workbook.save(stream)
        workbook.close()
        return stream.getvalue()

    def rejected_inbound(self, args, body, code):
        self.notifications.reset_mock()
        status, result = self.request(server.Inbound(), params=args, body=body,
                                      content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        self.assertEqual(status, 200)
        self.assertFalse(result['success'])
        self.assertEqual(result['code'], 'INBOUND_ARCHIVE_' + code)
        self.assertNotIn('path', result)
        self.assertEqual([call.args for call in self.notifications.call_args_list], [('inbound', 'failure')])

    def test_inbound_late_partial_and_unversioned_upload_cannot_replace_complete_workbook(self):
        args = dict(file_name='入库单.xlsx', warehouse_name='主仓')
        quantities = [1, 2, 3, 4, 5, 6, 6]
        result = self.upload(server.Inbound(), body=self.inbound_bytes('receipt_1', 2, quantities), **args)
        self.assertEqual(result['count'], 7)
        path = Path(result['path'])
        saved = path.read_bytes()
        for marker, revision in (('receipt_1', 1), ('receipt_1', None), (None, None)):
            with self.subTest(identity=marker, revision=revision):
                self.rejected_inbound(args, self.inbound_bytes(marker, revision, [1]), 'STALE')
                self.assertEqual(path.read_bytes(), saved)
        self.rejected_inbound(args, self.inbound_bytes('receipt_1', 2, quantities[:-1]), 'CONFLICT')
        self.notifications.reset_mock()
        retry = self.upload(server.Inbound(), body=self.inbound_bytes('receipt_1', 2, reversed(quantities)), **args)
        self.assertEqual(retry['message'], '此版本已归档')
        self.notifications.assert_not_called()
        self.assertEqual(path.read_bytes(), saved)
        self.assertEqual(list(path.parent.iterdir()), [path])

    def test_inbound_same_id_survives_month_filename_and_warehouse_name_changes(self):
        first = dict(file_name='部分入库.xlsx', warehouse_name='主仓')
        second = dict(file_name='完成入库.xlsx', warehouse_name='总仓')
        old = self.inbound_bytes('abc-123', 1, [2, 3])
        current = self.inbound_bytes('abc-123', 2, [3], '2027/01/02 08:00')
        path = Path(self.upload(server.Inbound(), body=old, **first)['path'])
        self.assertEqual(path.parent.name, '26-12月')
        result = self.upload(server.Inbound(), body=current, **second)
        self.assertEqual(Path(result['path']), path)
        self.assertEqual(result['fileName'], path.name)
        self.assertEqual(self.notifications.call_args.kwargs['document_path'], str(path))
        server.inbound_file_metadata.cache_clear()
        saved = path.read_bytes()
        self.rejected_inbound(first, old, 'STALE')
        self.assertEqual(path.read_bytes(), saved)
        self.assertEqual(list(self.root.rglob('*.xlsx')), [path])
        with path.open('rb') as stream:
            workbook = load_workbook(stream)
            self.assertEqual(workbook.properties.keywords, 'palm-inbound-revision:2')
            self.assertEqual(workbook.active.max_row, 2)
            workbook.close()

    def test_inbound_same_filename_preserves_legacy_and_separates_different_accounts(self):
        args = dict(file_name='同号.xlsx', warehouse_name='主仓')
        legacy = Path(self.upload(server.Inbound(), body=self.inbound_bytes(None, None, [1]), **args)['path'])
        original = legacy.read_bytes()
        paths = []
        for account in ('wuxi-duneng', 'shanghai-chipmunk'):
            result = self.upload(server.Inbound(), body=self.inbound_bytes(account, 1, [4]), erp_account_key=account, **args)
            self.assertEqual(self.notifications.call_args.kwargs['account'], server.ERP_ACCOUNT_NAMES[account])
            paths.append(Path(result['path']))
        self.assertEqual(len({legacy, *paths}), 3)
        paths[0].unlink()
        again = self.upload(server.Inbound(), body=self.inbound_bytes('shanghai-chipmunk', 2, [2]),
                            erp_account_key='shanghai-chipmunk', **args)
        self.assertEqual(Path(again['path']), paths[1])
        self.assertEqual(legacy.read_bytes(), original)

    def test_inbound_locked_file_keeps_last_good_version_until_retry(self):
        args = dict(file_name='入库单.xlsx', warehouse_name='主仓')
        path = Path(self.upload(server.Inbound(), body=self.inbound_bytes('locked', 1, [1]), **args)['path'])
        saved = path.read_bytes()
        latest = self.inbound_bytes('locked', 2, [2])
        with patch.object(server.os, 'replace', side_effect=PermissionError('sharing violation')):
            self.rejected_inbound(args, latest, 'UNAVAILABLE')
        self.assertEqual(path.read_bytes(), saved)
        self.assertEqual(list(path.parent.iterdir()), [path])
        self.assertEqual(Path(self.upload(server.Inbound(), body=latest, **args)['path']), path)
        self.assertNotEqual(path.read_bytes(), saved)

    def test_inbound_upgrade_keeps_the_older_assistants_revision_named_copies(self):
        args = dict(file_name='入库单.xlsx', warehouse_name='主仓')
        folder = ensure_warehouse_folders(self.root, ['主仓'])['主仓'] / DOCUMENT_FOLDERS['inbound']
        fallback = folder / '入库单_snapshot_v2.xlsx'
        saved = self.inbound_bytes('snapshot', 2, [4])
        fallback.write_bytes(saved)
        self.rejected_inbound(args, self.inbound_bytes('snapshot', 1, [2]), 'STALE')
        self.assertEqual(Path(self.upload(server.Inbound(), body=saved, **args)['path']), fallback)
        path = Path(self.upload(server.Inbound(), body=self.inbound_bytes('snapshot', 3, [7]), **args)['path'])
        self.assertEqual(path.name, args['file_name'])
        self.assertEqual(fallback.read_bytes(), saved)
        self.rejected_inbound(args, saved, 'STALE')

    def test_inbound_an_unrelated_locked_workbook_does_not_block_new_receipts(self):
        args = dict(file_name='入库单.xlsx', warehouse_name='主仓')
        body = self.inbound_bytes('stable', 1, [5])
        (self.root / '其他业务表.xlsx').write_bytes(self.workbook_bytes(1))
        with patch.object(server, 'inbound_file_metadata', side_effect=PermissionError('file in use')):
            result = self.upload(server.Inbound(), body=body, **args)
            path = Path(result['path'])
            self.rejected_inbound(args, self.inbound_bytes('stable', 2, [7]), 'UNAVAILABLE')
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_count_identity_survives_collisions_and_a_missing_earlier_file(self):
        args = dict(file_name='同号盘点.xlsx', warehouse_name='主仓')
        def upload(quantity, identity):
            return Path(self.upload(server.Inventory(), body=self.workbook_bytes(quantity, identity), **args)['path'])
        a = upload(1, 'first')
        original = a.read_bytes()
        b = upload(2, 'other-pda')
        self.assertNotEqual(a, b)
        self.assertEqual(a.read_bytes(), original)
        self.assertEqual(upload(3, 'other-pda'), b)
        a.unlink()
        self.assertEqual(upload(4, 'other-pda'), b)
        self.assertFalse(a.exists())
        with b.open('rb') as stream:
            workbook = load_workbook(stream)
            self.assertEqual(workbook.active['A2'].value, 4)
            workbook.close()

    def test_old_count_upload_cannot_replace_a_newer_archive(self):
        args = {'file_name': '盘点.xlsx', 'warehouse_name': '主仓'}
        endpoint = server.Inventory()
        first = Path(self.upload(endpoint, body=self.workbook_bytes(12, 'stable-count'), **args)['path'])
        current = self.workbook_bytes(7, 'stable-count', 3)
        self.assertEqual(Path(self.upload(endpoint, body=current, **args)['path']), first)
        saved = first.read_bytes()
        self.notifications.reset_mock()
        for revision in (None, 2):
            with self.subTest(revision=revision):
                status, result = self.request(endpoint, params=args, body=self.workbook_bytes(12, 'stable-count', revision),
                                              content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
                self.assertEqual(status, 200)
                self.assertEqual(result['code'], 'INVENTORY_ARCHIVE_STALE')
                self.assertEqual(first.read_bytes(), saved)
        self.notifications.reset_mock()
        self.assertEqual(self.upload(endpoint, body=current, **args)['message'], '此版本已归档')
        self.notifications.assert_not_called()
        self.assertEqual(first.read_bytes(), saved)
        workbook = load_workbook(first)
        try:
            self.assertEqual(workbook.active['A2'].value, 7)
        finally:
            workbook.close()

        legacy = Workbook()
        legacy.active.title = '旧版整包'
        legacy.active.append(['数量'])
        legacy.active.append([12])
        legacy.create_sheet('旧版拆包')
        stream = io.BytesIO()
        legacy.save(stream)
        legacy.close()
        result = self.upload(endpoint, body=stream.getvalue(), **args)
        self.assertNotEqual(Path(result['path']), first)
        self.assertEqual(first.read_bytes(), saved)

    def test_locked_count_archive_preserves_original_and_saves_new_revision_after_unlock(self):
        args = {'file_name': '盘点.xlsx', 'warehouse_name': '主仓'}
        endpoint = server.Inventory()
        path = Path(self.upload(endpoint, body=self.workbook_bytes(12, 'stable-count', 1), **args)['path'])
        saved = path.read_bytes()
        current = self.workbook_bytes(7, 'stable-count', 2)
        with patch.object(server.os, 'replace', side_effect=PermissionError('sharing violation')):
            status, result = self.request(endpoint, params=args, body=current,
                                          content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        self.assertEqual(status, 200)
        self.assertEqual(result['code'], 'INVENTORY_ARCHIVE_UNAVAILABLE')
        self.assertIn('关闭电脑上打开的盘点表', result['message'])
        self.assertEqual(path.read_bytes(), saved)
        self.assertEqual(list(path.parent.iterdir()), [path])
        self.assertEqual(Path(self.upload(endpoint, body=current, **args)['path']), path)
        self.assertNotEqual(path.read_bytes(), saved)

    def test_equal_inventory_revision_only_accepts_matching_business_content(self):
        args = {'file_name': '盘点.xlsx', 'warehouse_name': '主仓'}
        endpoint = server.Inventory()
        def archive(quantity, *, retry=False):
            workbook = load_workbook(io.BytesIO(self.workbook_bytes(quantity, 'stable-count', 3)))
            detail = workbook.create_sheet('盘点明细')
            detail.append(['数量', '创建时间'])
            values = [quantity, 2]
            for value in reversed(values) if retry else values:
                detail.append([value, '2026-12-11 09:00:01' if retry else '2026-12-11 09:00:00'])
            if retry:
                workbook.properties.creator = 'Different export'
            stream = io.BytesIO()
            workbook.save(stream)
            workbook.close()
            return stream.getvalue()

        path = Path(self.upload(endpoint, body=archive(7), **args)['path'])
        saved = path.read_bytes()
        self.notifications.reset_mock()

        # A restored PDA can reach the same revision through a different set of edits.
        status, result = self.request(endpoint, params=args, body=archive(12),
                                      content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        self.assertEqual(status, 200)
        self.assertFalse(result['success'])
        self.assertEqual(result['code'], 'INVENTORY_ARCHIVE_CONFLICT')
        self.assertNotIn('path', result)
        self.assertFalse(any(call.args[1] == 'success' for call in self.notifications.call_args_list))
        self.assertEqual(path.read_bytes(), saved)
        self.assertEqual(list(path.parent.iterdir()), [path])

        self.notifications.reset_mock()
        self.assertEqual(self.upload(endpoint, body=archive(7, retry=True), **args)['message'], '此版本已归档')
        self.notifications.assert_not_called()
        self.assertEqual(path.read_bytes(), saved)

    def test_summary_rows_do_not_inflate_the_notification(self):
        for endpoint, category, detail in ((server.Inventory(), 'inventory', '盘点明细'), (server.Inbound(), 'inbound', '入库明细')):
            workbook = Workbook()
            workbook.active.title = '型号汇总'
            workbook.active.append(['型号'])
            workbook.active.append(['A'])
            sheet = workbook.create_sheet(detail)
            for row in (['数量'], [3], [5]):
                sheet.append(row)
            stream = io.BytesIO()
            workbook.save(stream)
            result = self.upload(endpoint, file_name=category + '.xlsx', body=stream.getvalue())
            self.notifications.assert_called_with(category, 'success', count=2, file_name=result['fileName'], document_path=result['path'])

    def test_history_snapshot_collision_preserves_first_and_retries_identical_upload(self):
        args = dict(file_name='出库单_主仓_20261124_01.xlsx', warehouse_name='主仓')
        first = self.upload(server.Outbound(), **args)
        original = Path(first['path']).read_bytes()
        second_body = self.workbook_bytes(7)
        second = self.upload(server.Outbound(), body=second_body, **args)
        self.assertEqual(second['fileName'], '出库单_主仓_20261124_02.xlsx')
        self.assertEqual(Path(first['path']).read_bytes(), original)
        self.notifications.reset_mock()
        retry = self.upload(server.Outbound(), body=second_body, **args)
        self.assertEqual(retry['path'], second['path'])
        self.notifications.assert_not_called()
        with open(second['path'], 'rb') as stream:
            workbook = load_workbook(stream)
            self.assertEqual(workbook.active['A2'].value, 7)
            workbook.close()

    def test_folder_names_are_safe_distinct_and_stable_across_retries(self):
        names = ['A', 'a', 'A/B', 'A_B', 'A\\B', 'NUL.txt', '仓库.', '..\\外部']
        folders = ensure_warehouse_folders(self.root, names)
        self.assertEqual(folders['A'], self.root / 'A')
        self.assertEqual(folders['A_B'], self.root / 'A_B')
        self.assertEqual(len({path.name.casefold() for path in folders.values()}), len(names))
        self.assertEqual(ensure_warehouse_folders(self.root, reversed(names)), folders)
        for folder in folders.values():
            self.assertEqual(folder.parent, self.root)
            self.assertEqual(folder.resolve(), folder)
            self.assertTrue(folder.is_dir())
            self.assertNotIn('/', folder.name)
            self.assertNotIn('\\', folder.name)
            self.assertFalse(folder.name.endswith('.'))
        self.assertNotEqual(folders['NUL.txt'].name, 'NUL.txt')

    def test_invalid_roster_has_no_partial_side_effect(self):
        status, result = self.sync_roster({'id': 'w1', 'name': '主仓'}, {'id': 'w2'})
        self.assertEqual(status, 400)
        self.assertFalse(result['success'])
        self.assertEqual(list(self.root.iterdir()), [])

    def test_concurrent_requests_share_the_same_archive_folders(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            folders = list(pool.map(lambda _: ensure_warehouse_folders(self.root, ['主仓', 'A/B']), range(8)))
        self.assertTrue(all(value == folders[0] for value in folders))
        self.assertEqual(len([path for path in self.root.iterdir() if path.is_dir()]), 2)

    def test_existing_unregistered_path_is_left_in_place(self):
        old_folder = self.root / '主仓'
        old_folder.mkdir()
        old_file = old_folder / '其他文件.txt'
        old_file.write_text('existing', encoding='utf-8')
        folder = ensure_warehouse_folders(self.root, ['主仓'])['主仓']
        self.assertNotEqual(old_folder, folder)
        self.assertEqual(old_file.read_text(encoding='utf-8'), 'existing')
        self.assertEqual(ensure_warehouse_folders(self.root, ['主仓'])['主仓'], folder)

    def test_archive_rejects_a_managed_subfolder_replaced_by_an_external_link(self):
        folder = ensure_warehouse_folders(self.root, ['主仓'])['主仓']
        category = folder / DOCUMENT_FOLDERS['outbound']
        category.rmdir()
        with tempfile.TemporaryDirectory() as outside:
            if os.name == 'nt':
                from _winapi import CreateJunction

                CreateJunction(outside, str(category))
                remove_link = category.rmdir
            else:
                category.symlink_to(outside, target_is_directory=True)
                remove_link = category.unlink
            try:
                with self.assertRaises(OSError):
                    ensure_warehouse_folders(self.root, ['主仓'])
                self.assertEqual(list(Path(outside).iterdir()), [])
            finally:
                remove_link()


if __name__ == '__main__':
    unittest.main()
