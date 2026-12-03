import datetime
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from openpyxl import Workbook
from PIL import Image

from scripts import label_sync_server
from scripts import label_templates
from scripts.label_templates import apm, boya, sgmicro, union, unpack_time
from scripts.label_templates.code128 import get_reprint_barcode_width
from scripts.label_templates.common import get_native_text_width
from scripts.test_label_code128 import decode_manual_content


class SyncVersionTest(unittest.TestCase):
    def test_health_reports_v1(self):
        with patch.object(label_sync_server, 'enable_cors'), patch.object(
            label_sync_server, 'read_sync_pairing_key', return_value='',
        ), patch.object(
            label_sync_server, 'get_lan_ipv4_addresses', return_value=['192.168.1.10'],
        ):
            response = json.loads(label_sync_server.Health().GET())
        self.assertEqual(response['version'], 'V1.0')


class LocalNetworkAddressTest(unittest.TestCase):
    def test_ipconfig_runs_without_a_console_window(self):
        completed_process = type('CompletedProcess', (), {
            'stdout': b'Windows IP Configuration\n',
        })()

        with patch.object(
            label_sync_server.subprocess,
            'run',
            return_value=completed_process,
        ) as run:
            label_sync_server.read_windows_ipconfig()

        _args, kwargs = run.call_args
        self.assertEqual(
            kwargs.get('creationflags'),
            getattr(label_sync_server.subprocess, 'CREATE_NO_WINDOW', 0),
        )

    def test_prefers_physical_adapter_with_default_gateway_over_vpn(self):
        output = '''
Windows IP Configuration

Ethernet adapter Ethernet:

   Connection-specific DNS Suffix  . :
   IPv4 Address. . . . . . . . . . . : 192.168.31.26
   Default Gateway . . . . . . . . . : 192.168.31.1

Tunnel adapter Company VPN:

   IPv4 Address. . . . . . . . . . . : 10.9.0.5
   Default Gateway . . . . . . . . . : 10.9.0.1
'''
        adapters = label_sync_server.parse_windows_ipconfig(output)

        self.assertEqual(
            label_sync_server.get_lan_ipv4_addresses(adapters, []),
            ['192.168.31.26'],
        )

    def test_prefers_adapter_with_default_gateway_when_two_physical_cards_exist(self):
        adapters = [
            {
                'name': 'Ethernet adapter Ethernet',
                'addresses': ['192.168.10.18'],
                'has_default_gateway': False,
            },
            {
                'name': 'Wireless LAN adapter Wi-Fi',
                'addresses': ['192.168.31.26'],
                'has_default_gateway': True,
            },
        ]

        self.assertEqual(
            label_sync_server.get_lan_ipv4_addresses(adapters, []),
            ['192.168.31.26', '192.168.10.18'],
        )

    def test_uses_environment_override_for_unusual_network_card(self):
        adapters = [{
            'name': 'Unknown adapter',
            'addresses': ['192.168.31.26'],
            'has_default_gateway': True,
        }]
        with patch.dict(os.environ, {'PALM_WAREHOUSE_SYNC_IP': '192.168.31.88'}):
            self.assertEqual(
                label_sync_server.get_lan_ipv4_addresses(adapters, []),
                ['192.168.31.88'],
            )

    def test_fallback_keeps_only_private_non_loopback_ipv4(self):
        self.assertEqual(
            label_sync_server.get_lan_ipv4_addresses([], [
                '127.0.0.1', '169.254.1.1', '198.18.0.1', '8.8.8.8', '192.168.31.26',
            ]),
            ['192.168.31.26'],
        )


class NativeLabelWithoutTraceTest(unittest.TestCase):
    def test_empty_trace_keeps_printing_without_trace_barcode(self):
        workbook = Workbook()
        sheet = workbook.active
        sheet.append([
            '型号', '标签数量', '追溯码', '批次', '生产日期', '封装',
            '存货编码', '箱号', '版本号', '标签类型', '供应商',
        ])
        sheet.append([
            'A', 960, '', 'LOT-1', '20260411', 'SOT223',
            'PN-1', 'BOX-1', '', '剩余标签', '珠海领芯科技有限公司',
        ])

        [record] = label_sync_server.get_native_label_records(workbook)
        captured_text_items = []

        def capture_text_bitmap(text_items, image_items=(), **_options):
            captured_text_items.extend(text_items)
            return b'BITMAP\r\n'

        with patch.object(
            apm,
            'build_native_text_bitmap',
            side_effect=capture_text_bitmap,
        ), patch.object(apm, 'build_reprint_qr_image', wraps=apm.build_reprint_qr_image) as qr:
            commands = apm.build_native_apm_label(
                record,
                label_templates.NATIVE_LABEL_TEMPLATE_LEADCORE,
            )

        self.assertEqual(record['trace_no'], '')
        self.assertIn((455, 246, '-', False), captured_text_items)
        self.assertNotIn(b'BARCODE 350,270,', commands)
        self.assertNotIn(b'QRCODE ', commands)
        self.assertEqual(qr.call_args.args[0], 'A/LOT-1/SOT223/PN-1/960/20260411//BOX-1')

        record['trace_no'] = 'TRACE-1'
        with patch.object(apm, 'build_native_text_bitmap', return_value=b'BITMAP\r\n'), patch.object(
            apm, 'build_reprint_qr_image', wraps=apm.build_reprint_qr_image,
        ) as qr:
            commands = apm.build_native_apm_label(
                record,
                label_templates.NATIVE_LABEL_TEMPLATE_LEADCORE,
            )

        self.assertIn(b'BARCODE 350,270,', commands)
        self.assertEqual(qr.call_args.args[0], 'A/LOT-1/SOT223/PN-1/960/20260411/TRACE-1/BOX-1')

    def test_boya_supplier_uses_its_own_layout(self):
        workbook = Workbook()
        sheet = workbook.active
        sheet.append([
            '型号', '标签数量', '追溯码', '批次', '生产日期', '封装',
            '存货编码', '箱号', '版本号', '标签类型', '供应商',
        ])
        sheet.append([
            'BY25Q128ESSIG(R)', 1255, '', 'AP5P001', '2617', 'SOP8L(208mil)',
            'BY25Q128', 'BOX-1', '', '剩余标签', '珠海博雅科技股份有限公司',
        ])

        [record] = label_sync_server.get_native_label_records(workbook)
        template = label_sync_server.get_native_label_template(record)
        captured = {}

        def capture_text_bitmap(
            text_items,
            image_items=(),
            ellipse_items=(),
            line_items=(),
        ):
            captured['text_items'] = text_items
            captured['image_items'] = image_items
            captured['ellipse_items'] = ellipse_items
            captured['line_items'] = line_items
            return b'BITMAP\r\n'

        with patch.object(
            boya,
            'build_native_text_bitmap',
            side_effect=capture_text_bitmap,
        ), patch.object(boya, 'build_reprint_qr_image', wraps=boya.build_reprint_qr_image) as qr:
            commands = label_sync_server.build_native_label(record, template)

        self.assertEqual(template, label_templates.NATIVE_LABEL_TEMPLATE_BOYA)
        self.assertEqual(
            {
                key: record[key]
                for key in ('model', 'package', 'quantity', 'batch', 'production_date', 'source_no')
            },
            {
                'model': 'BY25Q128ESSIG(R)',
                'package': 'SOP8L(208mil)',
                'quantity': '1255',
                'batch': 'AP5P001',
                'production_date': '2617',
                'source_no': 'BOX-1',
            },
        )
        header = 'BOYA MICROELECTRONICS'
        self.assertIn(
            (
                label_templates.get_native_centered_text_x(
                    header,
                    size_pixels=label_templates.NATIVE_LABEL_BOYA_HEADER_FONT_SIZE_PIXELS,
                ),
                28,
                header,
                False,
                label_templates.NATIVE_LABEL_BOYA_HEADER_FONT_SIZE_PIXELS,
            ),
            captured['text_items'],
        )
        self.assertIn((210, 330, 'BOX-1', False), captured['text_items'])
        self.assertIn((701, 102, 'RoHS', True), captured['text_items'])
        self.assertNotIn('PASS', {item[2] for item in captured['text_items']})
        self.assertNotIn('QC03', {item[2] for item in captured['text_items']})
        self.assertEqual(len(captured['image_items']), 2)
        self.assertEqual(captured['ellipse_items'], (((694, 72, 770, 148), 3),))
        self.assertEqual(captured['line_items'], ())
        self.assertNotIn(b'BARCODE ', commands)
        self.assertNotIn(b'QRCODE ', commands)
        self.assertEqual(qr.call_args.args[0], 'BY25Q128ESSIG(R)/SOP8L(208mil)/1255/AP5P001/2617/BOX-1')
        self.assertIn(b'PRINT 1,2', commands)

    def test_union_supplier_keeps_printed_fields_and_qr_in_sync(self):
        workbook = Workbook()
        sheet = workbook.active
        sheet.append([
            '型号', '标签数量', '追溯码', '批次', '生产日期',
            '箱号', '版本号', '供应商',
        ])
        sheet.append([
            'UMISO7723AHS8', 200, '621TCP0683.06', 'CP0683.06', '2627',
            'OY', 'ISO7723AHS8', '盈力半导体(上海)有限公司',
        ])
        [record] = label_sync_server.get_native_label_records(workbook)
        template = label_sync_server.get_native_label_template(record)
        captured = {}

        def capture_bitmap(text_items, image_items=(), **_options):
            captured['text_items'] = text_items
            captured['image_items'] = image_items
            captured['line_items'] = _options.get('line_items', ())
            return b'BITMAP\r\n'

        with patch.object(union, 'build_native_text_bitmap', side_effect=capture_bitmap), patch.object(
            union, 'get_native_image_mask', wraps=union.get_native_image_mask,
        ) as image_mask, patch.object(
            union, 'build_reprint_qr_image', wraps=union.build_reprint_qr_image,
        ) as qr_layer:
            commands = label_sync_server.build_native_label(record, template)

        self.assertEqual(template, label_templates.NATIVE_LABEL_TEMPLATE_UNION)
        displayed = {item[2] for item in captured['text_items']}
        for value in ('UMISO7723AHS8', '200', '621TCP0683.06', 'CP0683.06', 'OY', 'ISO7723AHS8', '2627'):
            self.assertIn(value, displayed)
        self.assertIn((450, 100, 'DATE CODE:', False), captured['text_items'])
        self.assertIn((600, 100, 'OY', False, 23), captured['text_items'])
        self.assertIn((450, 164, 'MARK:', False), captured['text_items'])
        self.assertIn((540, 164, 'ISO7723AHS8', False, 23), captured['text_items'])
        self.assertEqual(len(captured['image_items']), 5)
        self.assertEqual(
            [call.args[0] for call in image_mask.call_args_list],
            ['union-logo.png', 'pb-logo.png', 'esd-warning.png', 'keep-dry.png'],
        )
        self.assertEqual([item[1] for item in captured['image_items'][2:4]], [(365, 10), (422, 7)])
        self.assertEqual(len(captured['line_items']), 2)
        self.assertNotIn('ESD', displayed)
        self.assertIn((494, 20, 'RoHS', True), captured['text_items'])
        self.assertIn((587, 20, 'HF', True), captured['text_items'])
        self.assertNotIn('QA PASS', displayed)
        self.assertIn(b'SIZE 100 mm,50 mm', commands)
        self.assertNotIn(b'QRCODE ', commands)
        self.assertIn(b'BARCODE 20,131,"128M",22,0,0,2,2,"!104UMISO7723AHS8"', commands)
        self.assertIn(b'BARCODE 450,259,"128M",22,0,0,2,2,"!1052627"', commands)
        self.assertEqual(qr_layer.call_args.args[0], 'UMISO7723AHS8;200;621TCP0683.06;CP0683.06;OY;ISO7723AHS8;2627')
        self.assertTrue(commands.endswith(b'PRINT 1,2\r\n'))

        record['source_no'] = 'BOX-2'
        with patch.object(union, 'build_native_text_bitmap', side_effect=capture_bitmap), patch.object(
            union, 'build_reprint_qr_image', wraps=union.build_reprint_qr_image,
        ) as qr_layer:
            label_sync_server.build_native_label(record, template)
        self.assertIn('BOX-2', {item[2] for item in captured['text_items']})
        self.assertTrue(qr_layer.call_args.args[0].endswith(';BOX-2;ISO7723AHS8;2627'))

    def test_union_label_rejects_invalid_qr_delimiters(self):
        record = {
            'model': 'UMISO7723AHS8', 'quantity': '200', 'trace_no': 'T;1',
            'batch': 'CP0683.06', 'source_no': 'OY',
            'version': 'ISO7723AHS8', 'production_date': '2627',
        }
        with self.assertRaisesRegex(ValueError, '二维码分隔符'):
            union.build_native_union_label(record)

    def test_union_label_keeps_long_qr_in_the_allocated_region(self):
        record = {
            'model': 'UMISO7723AHS8', 'quantity': '200',
            'trace_no': '621TCP0683.06EXTRA', 'batch': 'CP0683.06XX',
            'source_no': 'BOX-123456789', 'version': 'ISO7723AHS8',
            'production_date': '2627',
        }
        captured = []
        raster_qr = union.build_reprint_qr_image

        def capture_qr(*args, **kwargs):
            captured.append(raster_qr(*args, **kwargs))
            return captured[-1]

        with patch.object(union, 'build_reprint_qr_image', side_effect=capture_qr) as qr_layer:
            union.build_native_union_label(record)
        [qr] = captured
        self.assertEqual(
            qr_layer.call_args.args[0],
            'UMISO7723AHS8;200;621TCP0683.06EXTRA;CP0683.06XX;BOX-123456789;ISO7723AHS8;2627',
        )
        self.assertGreaterEqual(qr.x, 614)
        self.assertGreaterEqual(qr.y, 221)
        self.assertLessEqual(qr.quiet_right, 800)
        self.assertLessEqual(qr.quiet_bottom, 400)
        self.assertGreaterEqual(qr.cell_dots, 3)

    def test_union_label_keeps_long_barcode_clear_of_qr(self):
        record = {
            'model': 'UMISO7723AHS8', 'quantity': '200',
            'trace_no': '621TCP0683.06', 'batch': 'CP0683.06',
            'source_no': 'OY', 'version': 'ISO7723AHS8',
        }
        prefix = 'UMISO7723AHS8;200;621TCP0683.06;CP0683.06;OY;ISO7723AHS8;'
        for date, module_dots in (('2627', 2), ('26/09/2', 1), ('2026-11-20', 1), ('I' * 11, 1)):
            with self.subTest(date=date):
                record['production_date'] = date
                with patch.object(union, 'build_native_text_bitmap', wraps=union.build_native_text_bitmap) as bitmap:
                    commands = union.build_native_union_label(record)
                    self.assertEqual(commands, union.build_native_union_label(record, source_qr=prefix + date))

                marker = b'BITMAP 0,0,100,400,0,'
                offset = commands.index(marker) + len(marker)
                raster_bytes = commands[offset:offset + 40000]
                raster = Image.frombytes('1', (800, 400), bytes(byte ^ 255 for byte in raster_bytes))
                command_marker = f'BARCODE 450,259,"128M",22,0,0,{module_dots},{module_dots},"'.encode('ascii')
                tail = commands[offset + 40000:]
                self.assertIn(command_marker, tail)
                encoded = tail.split(command_marker, 1)[1].split(b'"', 1)[0].decode('ascii')
                self.assertEqual(decode_manual_content(encoded)[0], date)
                bar_end = 450 + get_reprint_barcode_width(date, module_dots)
                self.assertLessEqual(bar_end, 614)
                self.assertIsNone(raster.crop((bar_end, 259, bar_end + 10 * module_dots, 281)).getbbox())

                text_items = bitmap.call_args.args[0]
                caption_x, text_y, caption, _ = next(item for item in text_items if item[2] == 'DATE:')
                date_x, _, _, _, size = next(item for item in text_items if item[2] == date)
                self.assertGreaterEqual(date_x - (caption_x + get_native_text_width(caption)), 4)
                self.assertLessEqual(date_x + get_native_text_width(date, size), 614)
                if date == '2026-11-20':
                    self.assertLess(date_x, 530)
                    self.assertGreaterEqual(size, 18)
                    self.assertIsNotNone(raster.crop((date_x, text_y, 614, 259)).getbbox())
                else:
                    self.assertEqual(date_x, 530)

        record['production_date'] = 'I' * 12
        for source_qr in (None, prefix + record['production_date']):
            with self.subTest(reprint=source_qr is not None):
                with self.assertRaisesRegex(ValueError, '生产日期条码宽度167点，模板可用164点'):
                    union.build_native_union_label(record, source_qr=source_qr)

    def test_union_long_model_fits_with_full_value_in_both_routes(self):
        record = {'model': 'W' * 18, 'quantity': '200'}
        payload = record['model'] + ';200;-;-;-;-;-'
        with patch.object(union, 'build_native_text_bitmap', wraps=union.build_native_text_bitmap) as bitmap:
            split_commands = union.build_native_union_label(record)
            reprint_commands = union.build_native_union_label(record, source_qr=payload)
        self.assertEqual(split_commands, reprint_commands)
        model_item = next(item for item in bitmap.call_args.args[0] if item[2] == record['model'])
        self.assertLess(model_item[4], 23)
        self.assertIn(('!104' + record['model']).encode('ascii'), split_commands)
        record['model'] = 'W' * 50
        for source_qr in (None, record['model'] + ';200;-;-;-;-;-'):
            with self.subTest(reprint=source_qr is not None):
                with self.assertRaisesRegex(ValueError, '型号文字超出模板宽度'):
                    union.build_native_union_label(record, source_qr=source_qr)


class UnpackTimeLabelTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        patches = patch.multiple(
            label_sync_server,
            DATA_ROOT=directory.name,
            NATIVE_PRINT_HISTORY_FILE=os.path.join(directory.name, 'history.json'),
        )
        patches.start()
        self.addCleanup(patches.stop)

    def records(self, supplier='珠海极海半导体有限公司'):
        workbook = Workbook()
        if supplier == '上海贝岭股份有限公司':
            workbook.active.append(['供应商', '型号', '封装', '标签数量', '生产日期', '批次',
                                    '箱号', '追溯码', '标签类型', '拆包时间'])
            for index, (label_type, quantity) in enumerate([('发货标签', 1200), ('剩余标签', 1800)], start=1):
                workbook.active.append([supplier, 'BL0942', 'SSOP-10L', quantity, '2645', 'D85637ABPP',
                                        'FPD85004SLC', f'HY111426R00218-{index}', label_type, '2026-09-15 14:30'])
            return label_sync_server.get_native_label_records(workbook)
        if label_templates.NATIVE_LABEL_TEMPLATE_BY_SUPPLIER.get(supplier) is label_templates.NATIVE_LABEL_TEMPLATE_SGMICRO:
            workbook.active.append(['供应商', '型号', '标签数量', '生产日期', '批次',
                                    '追溯码', '标签类型', '拆包时间'])
            workbook.active.append([supplier, 'VCE2755Q104', 2, '2609S', 'FFUW65.1JX1',
                                    'A-1', '发货标签', '2026-09-15 14:30'])
            workbook.active.append([supplier, 'VCE2755Q104', 3, '2609S', 'FFUW65.1JX1',
                                    'A-2', '剩余标签', '2026-09-15 14:30'])
            return label_sync_server.get_native_label_records(workbook)
        workbook.active.append(['型号', '存货编码', '标签数量', '追溯码', '标签类型', '供应商', '拆包时间'])
        for sequence, (label_type, quantity) in enumerate([('发货标签', 200), ('剩余标签', 2300)], start=1):
            trace_no = f'DEMO-{sequence}' if supplier == '南京沁恒微电子股份有限公司' else ''
            workbook.active.append(['DEMO', 'IC.TEST.00', quantity, trace_no, label_type, supplier, '2026-09-15 14:30'])
        return label_sync_server.get_native_label_records(workbook)

    @patch.object(label_sync_server, 'log')
    def test_durable_submitting_marker_precedes_windows_and_blocks_after_crash(self, _log):
        records = self.records()

        def crash(_printer, _commands, _name, submission_callback=None):
            self.assertEqual(label_sync_server.load_native_print_history()['CRASH']['state'], 'submitting')
            submission_callback()
            raise KeyboardInterrupt('simulate process exit after Windows may have accepted data')

        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', side_effect=crash):
            with self.assertRaises(KeyboardInterrupt):
                label_sync_server.submit_native_unpack_labels(records, 'CRASH')
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', return_value=43) as send:
            with self.assertRaises(label_sync_server.UnpackPrintOutcomeUnknownError):
                label_sync_server.submit_native_unpack_labels(records, 'CRASH')
            send.assert_not_called()
            result = label_sync_server.submit_native_unpack_labels(records, 'CRASH', retry_confirmed=True)
            self.assertFalse(result['duplicate'])
            self.assertTrue(label_sync_server.submit_native_unpack_labels(records, 'CRASH')['duplicate'])
            send.assert_called_once()

    @patch.object(label_sync_server, 'log')
    def test_pre_spool_history_failure_never_reaches_printer(self, _log):
        with patch.object(label_sync_server, 'save_native_print_history', side_effect=PermissionError('read-only')), \
                patch.object(label_sync_server, 'send_raw_tspl_to_printer') as send:
            with self.assertRaisesRegex(RuntimeError, '本次未提交打印'):
                label_sync_server.submit_native_unpack_labels(self.records(), 'PRE-SAVE')
            send.assert_not_called()

    @patch.object(label_sync_server, 'log')
    def test_post_spool_history_failure_retains_durable_unknown_marker(self, _log):
        save = label_sync_server.save_native_print_history
        save_count = 0

        def fail_second_save(jobs):
            nonlocal save_count
            save_count += 1
            if save_count == 2:
                raise PermissionError('audit simulated disk failure')
            save(jobs)

        records = self.records()
        with patch.object(label_sync_server, 'save_native_print_history', side_effect=fail_second_save), \
                patch.object(label_sync_server, 'send_raw_tspl_to_printer', return_value=42) as send:
            with self.assertRaisesRegex(label_sync_server.UnpackPrintOutcomeUnknownError, '提交结果无法保存'):
                label_sync_server.submit_native_unpack_labels(records, 'POST-SAVE')
            self.assertEqual(label_sync_server.load_native_print_history()['POST-SAVE']['state'], 'submitting')
            with self.assertRaises(label_sync_server.UnpackPrintOutcomeUnknownError):
                label_sync_server.submit_native_unpack_labels(records, 'POST-SAVE')
            send.assert_called_once()
            label_sync_server.submit_native_unpack_labels(records, 'POST-SAVE', retry_confirmed=True)
            self.assertEqual(send.call_count, 2)
            self.assertTrue(label_sync_server.submit_native_unpack_labels(records, 'POST-SAVE')['duplicate'])
            self.assertEqual(send.call_count, 2)

    @patch.object(label_sync_server, 'log')
    def test_partial_spool_failure_requires_confirmation_and_does_not_forget_old_uncertainty(self, _log):
        records = self.records()

        def partial_failure(_printer, _commands, _name, submission_callback=None):
            submission_callback()
            raise RuntimeError('Windows accepted only part of the job')

        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', side_effect=partial_failure) as send:
            with self.assertRaises(label_sync_server.UnpackPrintOutcomeUnknownError):
                label_sync_server.submit_native_unpack_labels(records, 'PARTIAL')
            with self.assertRaises(label_sync_server.UnpackPrintOutcomeUnknownError):
                label_sync_server.submit_native_unpack_labels(records, 'PARTIAL')
            send.assert_called_once()
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', side_effect=ValueError('printer now missing')):
            with self.assertRaises(label_sync_server.UnpackPrintOutcomeUnknownError):
                label_sync_server.submit_native_unpack_labels(records, 'PARTIAL', retry_confirmed=True)
        self.assertEqual(label_sync_server.load_native_print_history()['PARTIAL']['state'], 'unknown')
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', return_value=43) as send:
            with self.assertRaises(label_sync_server.UnpackPrintOutcomeUnknownError):
                label_sync_server.submit_native_unpack_labels(records, 'PARTIAL')
            label_sync_server.submit_native_unpack_labels(records, 'PARTIAL', retry_confirmed=True)
            label_sync_server.submit_native_unpack_labels(records, 'PARTIAL', retry_confirmed=True)
            send.assert_called_once()

    @patch.object(label_sync_server, 'log')
    def test_known_pre_spool_setup_failure_can_retry_without_confirmation(self, _log):
        records = self.records()
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', side_effect=[ValueError('printer missing'), 42]) as send:
            with self.assertRaisesRegex(ValueError, 'printer missing'):
                label_sync_server.submit_native_unpack_labels(records, 'SETUP')
            self.assertEqual(label_sync_server.load_native_print_history()['SETUP']['state'], 'failed')
            self.assertFalse(label_sync_server.submit_native_unpack_labels(records, 'SETUP')['duplicate'])
            self.assertEqual(send.call_count, 2)

    @patch.object(label_sync_server, 'log')
    def test_corrupt_existing_history_never_silently_rebuilds_and_reprints(self, _log):
        for content in ('{broken', '{"jobs": []}', '{"jobs": {"CORRUPT": {"state": "invalid"}}}'):
            with self.subTest(content=content):
                with open(label_sync_server.NATIVE_PRINT_HISTORY_FILE, 'w', encoding='utf-8') as output:
                    output.write(content)
                with patch.object(label_sync_server, 'send_raw_tspl_to_printer') as send:
                    with self.assertRaisesRegex(RuntimeError, '打印历史无法读取'):
                        label_sync_server.submit_native_unpack_labels(self.records(), 'CORRUPT')
                    send.assert_not_called()

    @patch.object(label_sync_server, 'log')
    def test_unknown_task_fingerprint_cannot_be_reused_with_changed_label(self, _log):
        records = self.records()

        def crash(_printer, _commands, _name, submission_callback=None):
            raise KeyboardInterrupt('simulate exit')

        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', side_effect=crash):
            with self.assertRaises(KeyboardInterrupt):
                label_sync_server.submit_native_unpack_labels(records, 'CHANGED')
        changed = [dict(record) for record in records]
        changed[0]['quantity'] = '1'
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer') as send:
            with self.assertRaisesRegex(ValueError, '标签内容已变化'):
                label_sync_server.submit_native_unpack_labels(changed, 'CHANGED', retry_confirmed=True)
            send.assert_not_called()

    @patch.object(label_sync_server, 'log')
    def test_long_term_ledger_never_evicts_completed_or_uncertain_jobs(self, _log):
        history = {
            'unknown-1': {'state': 'unknown', 'submittedAt': '2026-01-01'},
            'unknown-2': {'state': 'submitting', 'submittedAt': '2026-01-02'},
        }
        history.update({f'completed-{index}': {'state': 'submitted', 'labelCount': 2} for index in range(650)})
        label_sync_server.save_native_print_history(history)
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer', return_value=42) as send:
            self.assertTrue(label_sync_server.submit_native_unpack_labels(self.records(), 'completed-0')['duplicate'])
            send.assert_not_called()
            self.assertFalse(label_sync_server.submit_native_unpack_labels(self.records(), 'THIRD')['duplicate'])
            send.assert_called_once()
        self.assertEqual(set(label_sync_server.load_native_print_history()), set(history) | {'THIRD'})

    @patch.object(label_sync_server, 'log')
    def test_json_history_migrates_once_without_deleting_legacy_receipts(self, _log):
        content = json.dumps({'jobs': {
            'OLD': {'labelCount': 2, 'copiesPerLabel': 2},
            'UNKNOWN': {'state': 'submitting'},
        }})
        with open(label_sync_server.NATIVE_PRINT_HISTORY_FILE, 'w', encoding='utf-8') as output:
            output.write(content)
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer') as send:
            self.assertTrue(label_sync_server.submit_native_unpack_labels(self.records(), 'OLD')['duplicate'])
            with self.assertRaises(label_sync_server.UnpackPrintOutcomeUnknownError):
                label_sync_server.submit_native_unpack_labels(self.records(), 'UNKNOWN')
            send.assert_not_called()
        with open(label_sync_server.NATIVE_PRINT_HISTORY_FILE, encoding='utf-8') as source:
            self.assertEqual(source.read(), content)
        # Once imported, an old file copied back later cannot overwrite a newer outcome.
        label_sync_server.save_native_print_history({'OLD': {'state': 'unknown'}})
        self.assertEqual(label_sync_server.load_native_print_job('OLD')['state'], 'unknown')
        self.assertEqual(label_sync_server.load_native_print_job('UNKNOWN')['state'], 'submitting')

    @patch.object(label_sync_server, 'log')
    def test_legacy_sqlite_ledger_is_renamed_and_keeps_print_receipts(self, _log):
        history_path = os.path.join(label_sync_server.DATA_ROOT, 'native-label-print-history.json')
        with patch.object(label_sync_server, 'NATIVE_PRINT_HISTORY_FILE', history_path):
            ledger_path, legacy_path = label_sync_server.native_print_ledger_paths()
            connection = sqlite3.connect(legacy_path)
            try:
                connection.execute('CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL)')
                connection.execute('CREATE TABLE print_jobs (job_id TEXT PRIMARY KEY, receipt TEXT NOT NULL)')
                connection.execute(
                    'INSERT INTO print_jobs (job_id, receipt) VALUES (?, ?)',
                    ('OLD-LEDGER', json.dumps({'state': 'submitted', 'labelCount': 2})),
                )
                connection.commit()
            finally:
                connection.close()

            history = label_sync_server.load_native_print_history()

            self.assertEqual(history['OLD-LEDGER'], {'state': 'submitted', 'labelCount': 2})
            self.assertTrue(os.path.isfile(ledger_path))
            self.assertFalse(os.path.exists(legacy_path))

    @patch.object(label_sync_server, 'log')
    def test_both_sqlite_ledger_names_fail_closed_without_overwriting_either_file(self, _log):
        history_path = os.path.join(label_sync_server.DATA_ROOT, 'native-label-print-history.json')
        with patch.object(label_sync_server, 'NATIVE_PRINT_HISTORY_FILE', history_path):
            ledger_path, legacy_path = label_sync_server.native_print_ledger_paths()
            with open(legacy_path, 'wb') as output:
                output.write(b'legacy ledger')
            with open(ledger_path, 'wb') as output:
                output.write(b'current ledger')

            with self.assertRaisesRegex(RuntimeError, '打印历史无法读取'):
                label_sync_server.load_native_print_history()

            with open(legacy_path, 'rb') as source:
                self.assertEqual(source.read(), b'legacy ledger')
            with open(ledger_path, 'rb') as source:
                self.assertEqual(source.read(), b'current ledger')

    @patch.object(label_sync_server, 'log')
    def test_corrupt_sqlite_ledger_fails_closed_before_spool(self, _log):
        path = label_sync_server.native_print_ledger_paths()[0]
        with open(path, 'wb') as output:
            output.write(b'not a sqlite database')
        with patch.object(label_sync_server, 'send_raw_tspl_to_printer') as send:
            with self.assertRaisesRegex(RuntimeError, '打印历史无法读取'):
                label_sync_server.submit_native_unpack_labels(self.records(), 'UNSAFE')
            send.assert_not_called()

    def test_each_task_uses_indexed_lookup_without_loading_the_entire_ledger(self):
        label_sync_server.save_native_print_history({'OLD': {'labelCount': 2}})
        with patch.object(label_sync_server, 'load_native_print_history', side_effect=AssertionError('full scan')), \
                patch.object(label_sync_server, 'send_raw_tspl_to_printer') as send:
            self.assertTrue(label_sync_server.submit_native_unpack_labels(self.records(), 'OLD')['duplicate'])
            send.assert_not_called()

    @patch.object(label_sync_server, 'log')
    def test_sgmicro_split_builds_child_qrs_from_the_pda_workbook(self, _log):
        records = self.records('圣邦微电子（北京）股份有限公司')
        with patch.object(sgmicro, 'build_reprint_qr_image', wraps=sgmicro.build_reprint_qr_image) as qr, \
                patch.object(label_sync_server, 'send_raw_tspl_to_printer', return_value=42):
            result = label_sync_server.submit_native_unpack_labels(records, 'SGMICRO-SPLIT')
        self.assertEqual(result['template_names'], ['圣邦微'])
        self.assertEqual(result['printed_count'], 2)
        self.assertEqual([call.args[0] for call in qr.call_args_list], [
            'VCE2755Q104|FFUW65.1JX1|2|2609S|A-1',
            'VCE2755Q104|FFUW65.1JX1|3|2609S|A-2',
        ])

    @patch.object(label_sync_server, 'log')
    @patch.object(label_sync_server, 'send_raw_tspl_to_printer', return_value=42)
    def test_five_labels_in_one_job_and_no_extra_prints_on_retry(self, send, _log):
        for index, supplier in enumerate(label_templates.NATIVE_LABEL_TEMPLATE_BY_SUPPLIER):
            with self.subTest(supplier=supplier):
                records = self.records(supplier)
                if label_templates.NATIVE_LABEL_TEMPLATE_BY_SUPPLIER[supplier]['key'] == 'rongpai':
                    for row_index, record in enumerate(records):
                        record.update(model='Pai8485E-W1R', batch='A552588.1',
                                      production_date='2528HE', version='LEVEL2',
                                      trace_no='2507260140109-' + str(row_index + 1),
                                      source_no='3001-250721001', package='01-A0162')
                if supplier == '广东仁懋电子有限公司':
                    for record in records:
                        record.update(model='MOT3114G', version='810411G01000101',
                                      package='PDFN5*6', batch='ZYA.C',
                                      production_date='20261022', source_no='0005', trace_no='')
                send.reset_mock()
                result = label_sync_server.submit_native_unpack_labels(records, f'PAIR-{index}')
                self.assertEqual(records[1]['unpacked_at'], '2026-09-15 14:30')
                self.assertEqual(result['physical_label_count'], 5)
                self.assertEqual(result['time_label_count'], 1)
                commands = send.call_args.args[1]
                self.assertEqual(commands.count(b'PRINT 1,2\r\n'), 2)
                self.assertEqual(commands.count(b'PRINT 1,1\r\n'), 1)
                self.assertTrue(commands.endswith(b'PRINT 1,1\r\n'))
                retry = label_sync_server.submit_native_unpack_labels(records, f'PAIR-{index}')
                self.assertTrue(retry['duplicate'])
                self.assertEqual(retry['physical_label_count'], 5)
                self.assertEqual(retry['time_label_count'], 1)
                send.assert_called_once()

    def test_template_keeps_exact_fields_and_source_time(self):
        record = self.records()[1]
        with patch.object(unpack_time, 'build_native_text_bitmap', return_value=b'BITMAP\r\n') as bitmap:
            commands = unpack_time.build_native_unpack_time_label(record)
        items = bitmap.call_args.args[0]
        self.assertEqual([item[2] for item in items], [
            '物料型号：', 'DEMO', '存货编码：', 'IC.TEST.00', '湿敏等级：', 'MSL-3',
            '最后拆包时间：', '2026-09-15 14:30', '状态：', '已入干燥柜 / 敞口存放',
        ])
        for x, y, text, bold, *sizes in items:
            font = unpack_time.get_unpack_time_font(bold, sizes[0] if sizes else 23)
            self.assertLessEqual(x + font.getlength(text), 800)
            self.assertLessEqual(y + font.getbbox(text, anchor='lt')[3], 400)
        self.assertIn(b'SIZE 100 mm,50 mm', commands)
        self.assertTrue(commands.endswith(b'PRINT 1,1\r\n'))

    def test_old_or_missing_time_never_becomes_reprint_time(self):
        for value in ['2026/09/15 14:30', '2026-09-15 14:30:59', datetime.datetime(2026, 9, 15, 14, 30)]:
            self.assertEqual(unpack_time.format_unpack_time(value), '2026-09-15 14:30')
        for value in [None, '', '-', 'bad timestamp']:
            self.assertEqual(unpack_time.format_unpack_time(value), '-')

    @patch.object(label_sync_server, 'log')
    @patch.object(label_sync_server, 'send_raw_tspl_to_printer')
    def test_unknown_supplier_still_skips_all_automatic_prints(self, send, _log):
        result = label_sync_server.submit_native_unpack_labels(self.records('其他供应商'), 'SKIP')
        self.assertEqual(result['physical_label_count'], 0)
        self.assertEqual(result['time_label_count'], 0)
        send.assert_not_called()

    @patch.object(label_sync_server, 'send_raw_tspl_to_printer')
    def test_template_failure_does_not_submit_a_partial_job(self, send):
        with patch.object(label_sync_server, 'build_native_unpack_time_label', side_effect=RuntimeError('font missing')):
            with self.assertRaisesRegex(RuntimeError, 'font missing'):
                label_sync_server.submit_native_unpack_labels(self.records(), 'FAILED')
        send.assert_not_called()
        self.assertEqual(label_sync_server.load_native_print_history(), {})

    @patch.object(label_sync_server, 'log')
    @patch.object(label_sync_server, 'send_raw_tspl_to_printer')
    def test_existing_four_label_history_does_not_trigger_new_prints(self, send, _log):
        label_sync_server.save_native_print_history({'OLD': {'labelCount': 2, 'copiesPerLabel': 2}})
        result = label_sync_server.submit_native_unpack_labels(self.records(), 'OLD')
        self.assertTrue(result['duplicate'])
        self.assertEqual(result['physical_label_count'], 4)
        self.assertEqual(result['time_label_count'], 0)
        send.assert_not_called()


class SyncStartupMigrationTest(unittest.TestCase):
    def test_startup_renames_and_hides_all_existing_internal_files(self):
        with tempfile.TemporaryDirectory() as root:
            old_registry = os.path.join(root, '.warehouse-archive.json')
            old_ledger = os.path.join(root, 'native-label-print-history.sqlite3')
            old_config = os.path.join(root, 'sync-helper-config.json')
            history_json = os.path.join(root, 'native-label-print-history.json')
            new_config = os.path.join(root, '同步助手配对密钥.json')
            with open(old_registry, 'w', encoding='utf-8') as output:
                json.dump({'上海研发仓': '上海研发仓'}, output, ensure_ascii=False)
            with open(old_config, 'w', encoding='utf-8') as output:
                json.dump({'pairingKey': 'pairing-secret', 'keep': True}, output)
            connection = sqlite3.connect(old_ledger)
            try:
                connection.execute('CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL)')
                connection.execute('CREATE TABLE print_jobs (job_id TEXT PRIMARY KEY, receipt TEXT NOT NULL)')
                connection.execute("INSERT INTO metadata (name, value) VALUES ('legacy_json_imported', '1')")
                connection.execute(
                    'INSERT INTO print_jobs (job_id, receipt) VALUES (?, ?)',
                    ('existing-job', json.dumps({'state': 'submitted'})),
                )
                connection.commit()
            finally:
                connection.close()

            thread = Mock()
            tray = Mock()
            with patch.multiple(
                label_sync_server,
                DATA_ROOT=root,
                NATIVE_PRINT_HISTORY_FILE=history_json,
                SYNC_CONFIG_FILE=new_config,
                LEGACY_SYNC_CONFIG_FILE=old_config,
            ), patch.object(label_sync_server, 'log'), \
                    patch.object(label_sync_server.threading, 'Thread', return_value=thread), \
                    patch.object(label_sync_server, 'TrayIcon', return_value=tray), \
                    patch.object(sys, 'argv', ['label_sync_server.py']):
                label_sync_server.main()

            new_registry = os.path.join(root, '仓库归档目录映射.json')
            new_ledger = os.path.join(root, '拆包打印防重记录.sqlite3')
            self.assertFalse(os.path.exists(old_registry))
            self.assertFalse(os.path.exists(old_ledger))
            self.assertFalse(os.path.exists(old_config))
            with open(new_registry, encoding='utf-8') as source:
                self.assertEqual(json.load(source), {'上海研发仓': '上海研发仓'})
            self.assertEqual(label_sync_server.read_pairing_settings(new_config).key, 'pairing-secret')
            history = sqlite3.connect(new_ledger)
            try:
                self.assertEqual(history.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
                self.assertEqual(history.execute('SELECT COUNT(*) FROM print_jobs').fetchone()[0], 1)
            finally:
                history.close()
            if os.name == 'nt':
                self.assertTrue(label_sync_server.hide_windows_file(new_registry))
                self.assertTrue(label_sync_server.hide_windows_file(new_ledger))
                self.assertTrue(label_sync_server.hide_pairing_config(new_config))
            thread.start.assert_called_once()
            tray.run.assert_called_once()


if __name__ == '__main__':
    unittest.main()
