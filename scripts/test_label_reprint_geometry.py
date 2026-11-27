"""Full-label geometry checks that do not require a printer."""

import unittest
import re
from unittest.mock import patch

import qrcode
from PIL import Image
from qrcode.constants import ERROR_CORRECT_L

from scripts.label_templates import apm, boya, union, wch, registry
from scripts.label_templates.common import (
    NATIVE_LABEL_FONT_SIZE_PIXELS, build_reprint_qr_image, get_native_text_width,
)
from scripts.test_label_code128 import decode_manual_content


def synthetic_record():
    return {
        'model': 'APM32F103CBT6', 'version': '811200000001', 'quantity': '250',
        'batch': 'AB1234567890', 'package': 'LQFP48', 'production_date': '20261014',
        'trace_no': 'AB1234567890-2', 'source_no': 'TESTBOX001',
    }


def synthetic_source(template, record):
    if template['key'] == 'wch':
        return ','.join(str(record.get(key, '')) for key in (
            'model', 'version', 'code_no', 'package', 'batch', 'quantity',
            'production_date', 'origin', 'trace_no',
        ))
    return '/'.join(str(value) for value in record.values())


class ReprintGeometryTest(unittest.TestCase):
    def test_apm_supplier_samples_fit_above_trace_in_both_routes(self):
        cases = (
            ('G32A1085MAT0MLF/CC4Y8.61/LQFP48/801217700001/220/2622/SYBA2026092000154-2/SYBA2026092000154', 45),
            ('APM32F402TBU7/CYAR3/QFN36/81121310001/478/2527/BT212607170031-3/ZAVTXH3KPS.02', 41),
        )
        fields = ('model', 'batch', 'package', 'inventory_code', 'quantity', 'production_date', 'trace_no', 'source_no')
        for template in (registry.NATIVE_LABEL_TEMPLATE_GEEHY, registry.NATIVE_LABEL_TEMPLATE_LEADCORE):
            for raw, modules in cases:
                record = dict(zip(fields, raw.split('/')))
                with self.subTest(template=template['key'], model=record['model']), patch.object(
                    apm, 'build_reprint_qr_image', wraps=build_reprint_qr_image,
                ) as render:
                    split = registry.build_native_label(record, template)
                    reprint = registry.build_native_label(record, template, source_qr=raw)
                    self.assertEqual(split, reprint)
                    self.assertEqual(render.call_args.args[0], raw)
                    qr = build_reprint_qr_image(*render.call_args.args, **render.call_args.kwargs)
                    self.assertEqual((qr.modules, qr.cell_dots), (modules, 4 if modules == 45 else 5))
                    marker = b'BITMAP 0,0,100,400,0,'
                    offset = split.index(marker) + len(marker)
                    raster = Image.frombytes('1', (800, 400), bytes(v ^ 255 for v in split[offset:offset + 40000]))
                    self.assertEqual(raster.crop((qr.x, qr.y, qr.quiet_right, qr.quiet_bottom)).tobytes(), qr.image.tobytes())

    def test_apm_unpack_and_reprint_fit_and_encode_the_same_complete_model(self):
        cases = (
            ('APM32F103CBT6', 150, False),
            ('APM32F003F6U6-R', None, False),
            ('W' * 12, None, True),
            ('I' * 23, 150, False),
        )
        for template in (registry.NATIVE_LABEL_TEMPLATE_GEEHY, registry.NATIVE_LABEL_TEMPLATE_LEADCORE):
            for model, expected_x, smaller_font in cases:
                with self.subTest(template=template['key'], model=model):
                    record = synthetic_record()
                    record.update(model=model, quantity='30', production_date='2641')
                    source_qr = apm.build_native_scan_payload(
                        model, record['batch'], record['package'], record['version'],
                        record['quantity'], record['production_date'], record['trace_no'], record['source_no'],
                    )
                    with patch.object(apm, 'build_native_text_bitmap', wraps=apm.build_native_text_bitmap) as bitmap, patch.object(
                        apm, 'build_reprint_qr_image', wraps=build_reprint_qr_image
                    ) as qr_layer:
                        unpacked = registry.build_native_label(record, template)
                        reprinted = registry.build_native_label(record, template, source_qr=source_qr)
                    self.assertEqual([call.args[0] for call in qr_layer.call_args_list], [source_qr, source_qr])
                    self.assertEqual(unpacked, reprinted)
                    unpack_text, reprint_text = (
                        next(item for item in call.args[0] if item[2] == model)
                        for call in bitmap.call_args_list
                    )
                    self.assertEqual(unpack_text, reprint_text)
                    x, y, _, _, size = unpack_text
                    if expected_x is not None:
                        self.assertEqual(x, expected_x)
                    else:
                        self.assertLess(x, 150)
                    self.assertEqual(size < NATIVE_LABEL_FONT_SIZE_PIXELS, smaller_font)
                    self.assertGreaterEqual(x - (30 + get_native_text_width('DEVICE:')), 8)
                    self.assertLessEqual(x + get_native_text_width(model, size), 342)
                    for commands in (unpacked, reprinted):
                        marker = b'BITMAP 0,0,100,400,0,'
                        offset = commands.index(marker) + len(marker)
                        raster = Image.frombytes('1', (800, 400), bytes(value ^ 255 for value in commands[offset:offset + 40000]))
                        self.assertIsNotNone(raster.crop((x, y, 342, 106)).getbbox())
                        self.assertIsNone(raster.crop((342, y, 350, 106)).getbbox())
                        match = re.search(rb'BARCODE 30,106,"128M",32,0,0,1,1,"([^"]+)"', commands[offset + 40000:])
                        self.assertIsNotNone(match)
                        decoded, words = decode_manual_content(match.group(1).decode('ascii'))
                        self.assertEqual(decoded, model)
                        self.assertLessEqual(30 + (len(words) + 1) * 11 + 13, 330)

    def test_apm_both_routes_reject_real_overflow_without_clipping_model(self):
        for model, field_error in (('W' * 22, '型号文字超出模板宽度'), ('I' * 30, '型号条码宽度')):
            record = dict(synthetic_record(), model=model)
            for source_qr in (None, synthetic_source(registry.NATIVE_LABEL_TEMPLATE_GEEHY, record)):
                with self.subTest(model=model, reprint=source_qr is not None):
                    with self.assertRaisesRegex(ValueError, field_error):
                        registry.build_native_label(record, registry.NATIVE_LABEL_TEMPLATE_GEEHY, source_qr=source_qr)

    def test_apm_unpack_and_reprint_keep_the_complete_long_box_id(self):
        source = (
            'APM32F103CBT6/V374Q/LQFP48/801204300036/2500/2631/'
            'BT412608240007/LYS2(1)260824F1000569'
        )
        split_source = source.replace('/2500/', '/30/').replace('/BT412608240007/', '/BT412608240007-1/')
        prefix = source.rsplit('/', 1)[0]
        cases = (
            (source, 1, True),
            (split_source, 1, True),
            (f'{prefix}/TESTBOX001', 2, False),
            (f'{prefix}/' + 'I' * 13, 2, False),
            (f'{prefix}/' + 'I' * 14, 1, False),
        )
        fields = ('model', 'batch', 'package', 'version', 'quantity', 'production_date', 'trace_no', 'source_no')

        for template in (registry.NATIVE_LABEL_TEMPLATE_GEEHY, registry.NATIVE_LABEL_TEMPLATE_LEADCORE):
            for scan, expected_module_dots, smaller_font in cases:
                record = dict(zip(fields, scan.split('/')))
                with self.subTest(template=template['key'], quantity=record['quantity'], box_id=record['source_no']):
                    captured_qr = []

                    def capture_qr(*args, **kwargs):
                        qr = build_reprint_qr_image(*args, **kwargs)
                        captured_qr.append(qr)
                        return qr

                    with patch.object(apm, 'build_native_text_bitmap', wraps=apm.build_native_text_bitmap) as bitmap, patch.object(
                        apm, 'build_reprint_qr_image', side_effect=capture_qr,
                    ) as qr_layer:
                        unpacked = registry.build_native_label(record, template)
                        reprinted = registry.build_native_label(record, template, source_qr=scan)
                    self.assertEqual(unpacked, reprinted)
                    self.assertEqual([call.args[0] for call in qr_layer.call_args_list], [scan, scan])

                    text_items = bitmap.call_args.args[0]
                    box = next(item for item in text_items if item[2] == record['source_no'])
                    caption = next(item for item in text_items if item[2] == 'BOX ID:')
                    msl = next(item for item in text_items if item[2] == 'MSL3')
                    box_x, box_y, box_text, box_bold, *font_sizes = box
                    size = font_sizes[0] if font_sizes else NATIVE_LABEL_FONT_SIZE_PIXELS
                    if smaller_font:
                        self.assertEqual(size, 22)
                        self.assertLess(box_x, 455)
                    else:
                        self.assertEqual(size, NATIVE_LABEL_FONT_SIZE_PIXELS)
                        self.assertEqual(box_x, 455)
                    self.assertFalse(box_bold)
                    self.assertEqual(box_y, caption[1])
                    self.assertGreaterEqual(box_x - (caption[0] + get_native_text_width(caption[2])), 8)
                    self.assertGreaterEqual(msl[0] - (box_x + get_native_text_width(box_text, size)), 10)

                    marker = b'BITMAP 0,0,100,400,0,'
                    offset = unpacked.index(marker) + len(marker)
                    raster_data = unpacked[offset:offset + 40000]
                    raster = Image.frombytes('1', (800, 400), bytes(value ^ 255 for value in raster_data))
                    qr = captured_qr[0]
                    self.assertGreaterEqual(qr.cell_dots, 3)
                    self.assertGreaterEqual(qr.x, 528)
                    self.assertLessEqual(qr.quiet_right, 800)
                    self.assertLessEqual(qr.quiet_bottom, 246)
                    self.assertEqual(raster.crop((qr.x, qr.y, qr.quiet_right, qr.quiet_bottom)).tobytes(), qr.image.tobytes())

                    bottom_barcodes = {}
                    pattern = rb'BARCODE (\d+),352,"128M",32,0,0,(\d+),(\d+),"([^"]+)"'
                    for match in re.finditer(pattern, unpacked[offset + 40000:]):
                        x, narrow, wide = map(int, match.groups()[:3])
                        value, words = decode_manual_content(match[4].decode('ascii'))
                        width = ((len(words) + 1) * 11 + 13) * narrow
                        self.assertEqual(narrow, wide)
                        bottom_barcodes[value] = (x, width, narrow)
                    self.assertCountEqual(bottom_barcodes, (record['version'], record['source_no']))
                    pn_x, pn_width, pn_module_dots = bottom_barcodes[record['version']]
                    box_x, box_width, box_module_dots = bottom_barcodes[record['source_no']]
                    self.assertEqual((pn_x, pn_module_dots), (30, 2))
                    self.assertEqual((box_x, box_module_dots), (350, expected_module_dots))
                    self.assertGreaterEqual(box_x - (pn_x + pn_width), 20)

                    pb_image, pb_position = next(item for item in bitmap.call_args.args[1] if item[0].size == (40, 40))
                    pb_x, pb_y = pb_position
                    self.assertEqual(pb_position, (733, 336))
                    quiet_dots = 10 * box_module_dots
                    self.assertGreaterEqual(pb_x - (box_x + box_width), quiet_dots)
                    self.assertIsNone(raster.crop((box_x - quiet_dots, 352, box_x + box_width + quiet_dots, 384)).getbbox())
                    self.assertEqual(raster.crop((pb_x, pb_y, pb_x + 40, pb_y + 40)).tobytes(), pb_image.tobytes())

    def test_fixed_box_id_origin_preserves_previously_printable_long_part_number(self):
        record = dict(synthetic_record(), version='V1', inventory_code='ABCDEFGHIJK')
        for template in (registry.NATIVE_LABEL_TEMPLATE_GEEHY, registry.NATIVE_LABEL_TEMPLATE_LEADCORE):
            with self.subTest(template=template['key']):
                commands = registry.build_native_label(record, template)
                self.assertIn(b'BARCODE 30,352,"128M",32,0,0,1,1,"!104ABCDEFGHIJK"', commands)
                self.assertIn(b'BARCODE 350,352,"128M",32,0,0,2,2,', commands)

    def test_apm_unpack_and_reprint_reject_a_box_id_that_cannot_fit_one_dot_bars(self):
        record = dict(synthetic_record(), source_no='I' * 32)
        source = 'APM32F103CBT6/AB1234567890/LQFP48/811200000001/250/20261014/AB1234567890-2/' + record['source_no']
        for template in (registry.NATIVE_LABEL_TEMPLATE_GEEHY, registry.NATIVE_LABEL_TEMPLATE_LEADCORE):
            for source_qr in (None, source):
                with self.subTest(template=template['key'], reprint=source_qr is not None):
                    with self.assertRaisesRegex(ValueError, '箱号条码宽度'):
                        registry.build_native_label(record, template, source_qr=source_qr)

    def test_matrix_is_drawn_with_uniform_integer_cells_and_four_blank_modules(self):
        for raw in ('SYNTHETIC/250/LOT', 'SYNTHETIC/\rMODEL/250', 'SYNTHETIC/\nMODEL/250',
                    'SYNTHETIC/\r\nMODEL/250', 'x' * 78, 'x' * 134, 'x' * 192):
            with self.subTest(length=len(raw)):
                image = build_reprint_qr_image(raw, 198, (528, 0, 800, 246), 575, 20)
                expected = qrcode.QRCode(error_correction=ERROR_CORRECT_L, mask_pattern=7, border=4)
                expected.add_data(raw.encode('ascii'))
                expected.make(fit=True)
                matrix = expected.get_matrix()
                self.assertEqual(image.image.size, (len(matrix) * image.cell_dots,) * 2)
                for row, values in enumerate(matrix):
                    for column, dark in enumerate(values):
                        tile = image.image.crop((
                            column * image.cell_dots, row * image.cell_dots,
                            (column + 1) * image.cell_dots, (row + 1) * image.cell_dots,
                        ))
                        self.assertEqual(tile.getextrema(), (int(dark), int(dark)))
                quiet = 4 * image.cell_dots
                side = image.image.width
                for box in ((0, 0, side, quiet), (0, side - quiet, side, side),
                            (0, 0, quiet, side), (side - quiet, 0, side, side)):
                    self.assertIsNone(image.image.crop(box).getbbox())

    def test_full_label_bitmap_preserves_qr_and_no_text_or_logo_overwrites_its_border(self):
        for module, template in (
            (apm, registry.NATIVE_LABEL_TEMPLATE_GEEHY),
            (apm, registry.NATIVE_LABEL_TEMPLATE_LEADCORE),
            (boya, registry.NATIVE_LABEL_TEMPLATE_BOYA),
            (union, registry.NATIVE_LABEL_TEMPLATE_UNION),
            (wch, registry.NATIVE_LABEL_TEMPLATE_WCH),
        ):
            record = synthetic_record()
            if module is boya:
                record.update(model='BY25Q064ASWIG(R)', package='DFN(0405*0.65-1.20)010(E)',
                              source_no='BOX202610140000012345', trace_no='')
            if module is union:
                record.update(version='MARK01', production_date='261014')
            if module is wch:
                record.update(model='CH334U', version='31317.TB', code_no='---', origin='China')
            captured = []
            def capture(*args, **kwargs):
                result = build_reprint_qr_image(*args, **kwargs)
                captured.append(result)
                return result
            with self.subTest(template=template['key']), patch.object(module, 'build_reprint_qr_image', side_effect=capture):
                commands = registry.build_native_label(record, template, source_qr=synthetic_source(template, record))
                [qr] = captured
                marker = b'BITMAP 0,0,100,400,0,'
                offset = commands.index(marker) + len(marker)
                raster = Image.frombytes('1', (800, 400), bytes(value ^ 255 for value in commands[offset:offset + 40000]))
                crop = raster.crop((qr.x, qr.y, qr.quiet_right, qr.quiet_bottom))
                # The final TSPL bitmap has every encoded cell and all four quiet strips intact.
                self.assertEqual(crop.tobytes(), qr.image.tobytes())
                self.assertIn(b'PRINT 1,2\r\n', commands)
                self.assertNotIn(b'QRCODE ', commands)
                if module is wch:
                    self.assertAlmostEqual(qr.symbol_x + qr.symbol_size / 2, 638, delta=0.5)

    def test_boya_full_original_headers_do_not_force_qr_to_the_old_small_size(self):
        record = synthetic_record()
        record.update(model='BY25Q064ASWIG(R)', package='DFN(0405*0.65-1.20)010(E)',
                      source_no='BOX202610140000012345', trace_no='')
        raw = (f'BOYA MICROELECTRONICS/PART NO.:{record["model"]}/PACKAGE:{record["package"]}/'
               f'QUANTITY:250/LOT ID:{record["batch"]}/DATE CODE:2642/MSL3/Track ID:{record["source_no"]}')
        qr = build_reprint_qr_image(raw, 198, (554, 154, 800, 400), 610, 190)
        self.assertGreaterEqual(qr.symbol_size, 180)
        self.assertLessEqual(qr.quiet_right, 800)
        self.assertLessEqual(qr.quiet_bottom, 400)

    def test_apm_numeric_trace_suffix_keeps_full_text_and_fixed_barcode_origin(self):
        traces = [('AB1234567890-2', 2)] + [
            ('AB1234567890123-' + suffix, 1) for suffix in ('1', '9', '10', '11', '99', '100')
        ]
        for template in (registry.NATIVE_LABEL_TEMPLATE_GEEHY, registry.NATIVE_LABEL_TEMPLATE_LEADCORE):
            for trace, expected_dots in traces:
                record = synthetic_record()
                record.update(model='APM32F103CBT6', batch='TEST', package='LQFP64',
                              production_date='2642', trace_no=trace,
                              source_no='BOX123456789')
                source = '/'.join(record[key] for key in (
                    'model', 'batch', 'package', 'version', 'quantity',
                    'production_date', 'trace_no', 'source_no',
                ))
                captured_qr = []
                def capture_qr(*args, **kwargs):
                    result = build_reprint_qr_image(*args, **kwargs)
                    captured_qr.append(result)
                    return result
                with self.subTest(template=template['key'], trace=trace), patch.object(
                    apm, 'build_native_text_bitmap', wraps=apm.build_native_text_bitmap
                ) as text_bitmap, patch.object(apm, 'build_reprint_qr_image', side_effect=capture_qr) as qr_layer:
                    commands = registry.build_native_label(record, template, source_qr=source)
                self.assertEqual(qr_layer.call_args.args[0], source)
                trace_text = next(item for item in text_bitmap.call_args.args[0] if item[2] == record['trace_no'])
                # No smaller font override: the template still uses Arial 8pt / 23 dots.
                self.assertEqual(trace_text[4:], ())
                self.assertLessEqual(trace_text[0], 455)
                marker = b'BITMAP 0,0,100,400,0,'
                offset = commands.index(marker) + len(marker)
                raster = Image.frombytes('1', (800, 400), bytes(value ^ 255 for value in commands[offset:offset + 40000]))
                [qr] = captured_qr
                self.assertEqual(raster.crop((qr.x, qr.y, qr.quiet_right, qr.quiet_bottom)).tobytes(), qr.image.tobytes())
                barcodes = {}
                for match in re.finditer(rb'BARCODE (\d+),(\d+),"128M",(\d+),0,0,(\d+),(\d+),"([^"]*)"', commands[offset + 40000:]):
                    x, y, height, narrow, wide = map(int, match.groups()[:5])
                    decoded, words = decode_manual_content(match.group(6).decode('ascii'))
                    width = ((len(words) + 1) * 11 + 13) * narrow
                    barcodes[decoded] = (x, y, height, narrow, wide, width)
                x, y, height, narrow, wide, width = barcodes[record['trace_no']]
                pkg_x, _pkg_y, _pkg_height, _narrow, _wide, pkg_width = barcodes[record['package']]
                self.assertEqual((x, y, height, narrow, wide), (350, 270, 32, expected_dots, expected_dots))
                self.assertGreaterEqual(x - (pkg_x + pkg_width), 20)
                self.assertLessEqual(x + width, 690)
                # Compliance text and all other bitmap ink stay outside bars + quiet zones.
                self.assertIsNone(raster.crop((x - 20, y, x + width + 20, y + height)).getbbox())
                self.assertIn(b'PRINT 1,2\r\n', commands)

    def test_apm_rejects_trace_overflow_at_the_smallest_bar_width(self):
        record = synthetic_record()
        record.update(batch='TEST', package='LQFP64', production_date='2642', trace_no='i' * 30)
        with self.assertRaisesRegex(ValueError, '追溯码条码宽度365点，模板可用350点'):
            registry.build_native_label(record, registry.NATIVE_LABEL_TEMPLATE_GEEHY, source_qr='TEST/250')

    def test_apm_long_fields_fit_independently_in_split_and_reprint(self):
        record = dict(synthetic_record(), batch='ABCD-1234-EF', package='LQFP48-EXTAA',
                      trace_no='BTABCDEFGHIJKLMN01', production_date='2026-11-20',
                      version='V1', inventory_code='IC.00000226.00')
        source = '/'.join(record[key] for key in (
            'model', 'batch', 'package', 'version', 'quantity', 'production_date', 'trace_no', 'source_no',
        ))
        expected = {
            (30, 106): ('model', 1), (350, 106): ('quantity', 2),
            (30, 188): ('batch', 1), (350, 188): ('production_date', 1),
            (30, 270): ('package', 1), (350, 270): ('trace_no', 1),
            (30, 352): ('inventory_code', 1), (350, 352): ('source_no', 2),
        }
        for template in (registry.NATIVE_LABEL_TEMPLATE_GEEHY, registry.NATIVE_LABEL_TEMPLATE_LEADCORE):
            with self.subTest(template=template['key']):
                unpacked = registry.build_native_label(record, template)
                reprinted = registry.build_native_label(record, template, source_qr=source)
                self.assertEqual(unpacked, reprinted)
                marker = b'BITMAP 0,0,100,400,0,'
                offset = unpacked.index(marker) + len(marker)
                raster = Image.frombytes('1', (800, 400), bytes(value ^ 255 for value in unpacked[offset:offset + 40000]))
                seen = set()
                pattern = rb'BARCODE (\d+),(\d+),"128M",32,0,0,(\d+),(\d+),"([^"]+)"'
                for match in re.finditer(pattern, unpacked[offset + 40000:]):
                    x, y, narrow, wide = map(int, match.groups()[:4])
                    seen.add((x, y))
                    field, dots = expected[x, y]
                    value, words = decode_manual_content(match[5].decode('ascii'))
                    self.assertEqual((value, narrow, wide), (record[field], dots, dots))
                    width = ((len(words) + 1) * 11 + 13) * dots
                    quiet = 10 * dots
                    self.assertIsNone(raster.crop((x - quiet, y, x + width + quiet, y + 32)).getbbox())
                    if x == 30:
                        self.assertLessEqual(x + width + 20, 350)
                self.assertEqual(seen, set(expected))

    def test_boya_rohs_outline_never_draws_into_short_qr_quiet_border(self):
        for length in (17, 32, 54, 78, 134):
            captured = []
            def capture(*args, **kwargs):
                result = build_reprint_qr_image(*args, **kwargs)
                captured.append(result)
                return result
            with self.subTest(length=length), patch.object(boya, 'build_reprint_qr_image', side_effect=capture):
                commands = registry.build_native_label(synthetic_record(), registry.NATIVE_LABEL_TEMPLATE_BOYA, source_qr='x' * length)
                [qr] = captured
                marker = b'BITMAP 0,0,100,400,0,'
                offset = commands.index(marker) + len(marker)
                raster = Image.frombytes('1', (800, 400), bytes(value ^ 255 for value in commands[offset:offset + 40000]))
                self.assertEqual(raster.crop((qr.x, qr.y, qr.quiet_right, qr.quiet_bottom)).tobytes(), qr.image.tobytes())

    def test_no_space_is_reported_instead_of_shrinking_below_three_dots_or_truncating(self):
        with self.assertRaisesRegex(ValueError, '原始二维码内容过长'):
            build_reprint_qr_image('SYNTHETIC/250/LOT', 198, (700, 300, 750, 350), 700, 300)


if __name__ == '__main__':
    unittest.main()
