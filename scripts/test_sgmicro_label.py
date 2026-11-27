"""Verify the SGMICRO label content and printer layout without using a printer."""

import re
import unittest
from unittest.mock import patch

from scripts.label_sync_server import get_safe_reprint_template_error
from scripts.label_templates import sgmicro
from scripts.label_templates.code128 import get_reprint_barcode_width
from scripts.label_templates.common import get_native_arial_font
from scripts.test_label_code128 import decode_manual_content


SOURCE = 'VCE2755Q104|FFUW65.1JX1|5|2609S|A'
FIELDS = dict(model='VCE2755Q104', batch='FFUW65.1JX1', quantity=5, production_date='2609S', trace_no='A')
BARCODE_COMMAND = re.compile(rb'BARCODE (\d+),(\d+),"(128M|128)",(\d+),0,0,(\d+),\d+,"([^"]+)"')


class SgMicroLabelTest(unittest.TestCase):
    def test_original_and_both_split_labels_share_layout_and_emit_correct_codes(self):
        samples = (
            (FIELDS, SOURCE, SOURCE, 'FFUW65.1JX1-A'),
            (dict(FIELDS, quantity=2, trace_no='A-1'), None, 'VCE2755Q104|FFUW65.1JX1|2|2609S|A-1', 'FFUW65.1JX1-A-1'),
            (dict(FIELDS, quantity=3, trace_no='A-2'), None, 'VCE2755Q104|FFUW65.1JX1|3|2609S|A-2', 'FFUW65.1JX1-A-2'),
            (dict(FIELDS, batch='NEXT.LOT'), None, 'VCE2755Q104|NEXT.LOT|5|2609S|A', 'NEXT.LOT-A'),
        )
        for fields, source, payload, package_id in samples:
            with self.subTest(payload=payload), \
                    patch.object(sgmicro, 'build_reprint_qr_image', wraps=sgmicro.build_reprint_qr_image) as qr, \
                    patch.object(sgmicro, 'build_native_text_bitmap', wraps=sgmicro.build_native_text_bitmap) as bitmap:
                raw = sgmicro.build_native_sgmicro_label(fields, source_qr=source)
                self.assertTrue(raw.startswith(b'SIZE 100 mm,50 mm\r\n'))
                self.assertTrue(raw.endswith(b'PRINT 1,2\r\n'))
                self.assertEqual(qr.call_args.args[0].encode('ascii'), payload.encode('ascii'))
                text, images = bitmap.call_args.args
                barcode_matches = BARCODE_COMMAND.findall(raw)
                barcodes = [decode_manual_content(hit[5].decode('ascii'))[0] for hit in barcode_matches]
                self.assertEqual(barcodes, [fields['model'], fields['batch'], str(fields['quantity']),
                                            fields['production_date'], package_id])
                self.assertIn(package_id, [entry[2] for entry in text])
                self.assertEqual(len(images), 6)
                self.assertEqual(images[-2][0].size, (52, 45))
                upper_row = []
                for mark, (left, top) in images[1:-1]:
                    ink_left, ink_top, ink_right, ink_bottom = mark.getbbox()
                    self.assertEqual((top + ink_top, top + ink_bottom), (17, 62))
                    upper_row.append((left + ink_left, left + ink_right))
                rohs_frame, hf_frame = [points for points, _width in bitmap.call_args.kwargs['line_items']]
                upper_row.extend((frame[0][0], frame[1][0]) for frame in (rohs_frame, hf_frame))
                gaps = [right[0] - left[1] for left, right in zip(upper_row, upper_row[1:])]
                self.assertEqual(gaps, [8, 8, 8, 15, 15])
                self.assertEqual((rohs_frame[0][1], hf_frame[0][1]), (21, 18))
                self.assertEqual(upper_row[-1][1], 778)
                for left, top, label, bold, size in text[:2]:
                    font = get_native_arial_font(bold=bold, size_pixels=size)
                    _x0, _y0, width, height = font.getbbox(label, anchor='lt')
                    self.assertGreaterEqual(left - rohs_frame[0][0], 4)
                    self.assertGreaterEqual(rohs_frame[1][0] - left - width, 4)
                    self.assertGreaterEqual(top - rohs_frame[0][1], 4)
                    self.assertGreaterEqual(rohs_frame[2][1] - top - height, 4)
                qr_image, (x, y) = images[-1]
                self.assertGreaterEqual(x, 530)
                self.assertLessEqual(y + qr_image.height, 356)
                origin_x, origin_y, origin, bold, origin_size = next(item for item in text if item[2].startswith('Origin:'))
                font = get_native_arial_font(bold=bold, size_pixels=origin_size)
                self.assertAlmostEqual(origin_x + font.getlength(origin) / 2, x + qr_image.width / 2, delta=1)
                self.assertGreaterEqual(origin_y, y + qr_image.height + 8)
                self.assertLessEqual(origin_y + font.getbbox(origin, anchor='lt')[3], 400)
                self.assertGreater(origin_size, 18)
                footer, = [item for item in text if item[2].startswith(('MSL:', 'PBT:', 'Period:'))]
                _, footer_y, footer_text, footer_bold, footer_size = footer
                self.assertEqual(footer[2:], ('MSL:3   PBT:260°C   Period:168H', False, 23))
                barcode_bottom = int(barcode_matches[-1][1]) + int(barcode_matches[-1][3])
                self.assertGreaterEqual(footer_y - barcode_bottom, 10)
                footer_font = get_native_arial_font(bold=footer_bold, size_pixels=footer_size)
                footer_bottom = footer_y + footer_font.getbbox(footer_text, anchor='lt')[3]
                self.assertGreaterEqual(400 - footer_bottom, 15)

    def test_preserves_original_qr_bytes_while_validating_every_field(self):
        source = 'VCE2755Q104|FFUW65.1JX1|0005|2609S|A'
        payload = sgmicro._fields_and_payload(FIELDS, source)[1]
        self.assertEqual(payload.encode('ascii'), source.encode('ascii'))
        invalid_fields = (('model', 'OTHER'), ('batch', 'OTHER'), ('quantity', 6),
                          ('production_date', '2608'), ('trace_no', 'B'))
        for field, invalid in invalid_fields:
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, '与解析结果不一致'):
                sgmicro.build_native_sgmicro_label(dict(FIELDS, **{field: invalid}), source_qr=SOURCE)
        with self.assertRaisesRegex(ValueError, '五个完整字段'):
            sgmicro.build_native_sgmicro_label(FIELDS, source_qr=SOURCE + '|extra')
        with self.assertRaisesRegex(ValueError, '打印的字符'):
            sgmicro.build_native_sgmicro_label(dict(FIELDS, batch='invalid|batch'))

    def test_long_package_id_scales_the_barcode_without_moving_its_start(self):
        fields = dict(FIELDS, batch='ABCDEFGHJKLMNPQRSTUVWXYZ', trace_no='A-1234567')
        raw = sgmicro.build_native_sgmicro_label(fields)
        x, _y, _symbology, _height, module, encoded = BARCODE_COMMAND.findall(raw)[-1]
        expected = fields['batch'] + '-' + fields['trace_no']
        self.assertEqual(int(x), 22)
        self.assertEqual(int(module), 1)
        self.assertEqual(decode_manual_content(encoded.decode('ascii'))[0], expected)
        self.assertLessEqual(int(x) + get_reprint_barcode_width(expected, int(module)), 500)
        with self.assertRaisesRegex(ValueError, '包装编号条码宽度') as error:
            sgmicro.build_native_sgmicro_label(dict(FIELDS, batch='I' * 32, trace_no='I' * 12))
        self.assertEqual(get_safe_reprint_template_error(error.exception), str(error.exception))
