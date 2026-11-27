"""100 × 50 mm SGMICRO label for the original five-field, pipe-separated QR."""

import re

from .code128 import build_fitted_reprint_barcode_command
from .common import (
    NATIVE_LABEL_COPIES,
    build_native_text_bitmap,
    build_reprint_qr_image,
    fit_native_text_size,
    get_excel_cell_text,
    get_native_arial_font,
    get_native_image_mask,
    get_native_qr_payload,
)


_FIELDS = (
    ('model', 'P/N:', '型号'),
    ('batch', 'LOT:', '批次'),
    ('quantity', 'QTY:', '数量'),
    ('production_date', 'DATE:', '生产日期'),
    ('trace_no', 'PKG ID:', '追溯码'),
)
_MARKS = (
    ('esd-warning.png', 56),
    ('sgmicro-keep-dry.png', 45),
    ('pb-logo.png', 47),
    ('sgmicro-china-rohs.png', 52),
)
_LEFT = 22
_TEXT_RIGHT = 508
_BARCODE_RIGHT = 500
_FONT_SIZE = 23


def _field(value, name):
    original = value if isinstance(value, str) else get_excel_cell_text(value)
    if any(not 32 <= ord(char) <= 126 or char in '"|' for char in original):
        raise ValueError(f'圣邦微标签{name}含无法安全完整打印的字符')
    if not original.strip():
        raise ValueError(f'圣邦微标签缺少{name}')
    return original.strip()


def _quantity(value):
    digits = value.lstrip('0')
    if not re.fullmatch(r'[0-9]+', value) or not digits or len(digits) > 16 or int(digits) > 9007199254740991:
        raise ValueError('圣邦微标签数量须为有效的正整数')
    return int(digits)


def _fields_and_payload(record, source_qr):
    values = {key: _field(record.get(key), name) for key, _caption, name in _FIELDS}
    quantity = _quantity(values['quantity'])
    if source_qr is None:
        values['quantity'] = str(quantity)
        return values, get_native_qr_payload('|'.join(values.values()))

    payload = get_native_qr_payload('', source_qr)
    segments = payload.split('|')
    if len(segments) != len(_FIELDS):
        raise ValueError('圣邦微原始二维码须包含由竖线分隔的五个完整字段')
    for (key, _caption, name), segment in zip(_FIELDS, segments):
        text = _field(segment, name)
        matches = _quantity(text) == quantity if key == 'quantity' else text == values[key]
        if not matches:
            raise ValueError(f'圣邦微原始二维码{name}与解析结果不一致，请核对该字段和解析规则')
        values[key] = text
    return values, payload


def _centered_text(text, left, right, y, size, bold):
    font = get_native_arial_font(bold=bold, size_pixels=size)
    return round((left + right - font.getlength(text)) / 2), y, text, bold, size


def build_native_sgmicro_label(record, _template=None, copies=NATIVE_LABEL_COPIES, source_qr=None):
    values, payload = _fields_and_payload(record, source_qr)
    qr = build_reprint_qr_image(payload, 170, (530, 71, 781, 356), 571, 131, center_x=656, error_correction='H')
    images = [(get_native_image_mask('sgmicro-logo.png', 246), (_LEFT, 16))]
    # Measure the ink so transparent margins do not increase the visible gap.
    icon_gap, badge_gap, header_offset = 8, 15, 4
    rohs_width, hf_width, header_right = 84, 72, 778
    hf_left = header_right - hf_width
    rohs_right = hf_left - badge_gap
    rohs_left = rohs_right - rohs_width
    marks = [get_native_image_mask(asset, width) for asset, width in _MARKS]
    ink_bounds = [mark.getbbox() for mark in marks]
    marks_width = sum(right - left for left, _top, right, _bottom in ink_bounds) + icon_gap * (len(marks) - 1)
    mark_x = rohs_left - badge_gap - marks_width
    for mark, (left, top, right, bottom) in zip(marks, ink_bounds):
        images.append((mark, (mark_x - left, (71 - top - bottom) // 2 + header_offset)))
        mark_x += right - left + icon_gap
    images.append((qr.image, (qr.x, qr.y)))

    text = [
        _centered_text('RoHS', rohs_left, rohs_right, 21 + header_offset, 24, True),
        _centered_text('COMPLIANT', rohs_left, rohs_right, 41 + header_offset, 12, True),
        _centered_text('HF', hf_left, header_right, 23 + header_offset, 33, False),
        (_LEFT, 363, 'MSL:3   PBT:260°C   Period:168H', False, 23),
        _centered_text('Origin:Made In China', qr.symbol_x, qr.symbol_x + qr.symbol_size,
                       qr.quiet_bottom + 8, 23, False),
    ]
    frames = tuple(
        (tuple((x, y + header_offset) for x, y in
               ((left, top), (right, top), (right, bottom), (left, bottom), (left, top))), 2)
        for left, top, right, bottom in ((rohs_left, 17, rohs_right, 54), (hf_left, 14, header_right, 57))
    )

    caption_font = get_native_arial_font(size_pixels=_FONT_SIZE)
    value_x = _LEFT + round(max(caption_font.getlength(caption) for _key, caption, _name in _FIELDS)) + 13
    barcodes = []
    for index, (key, caption, name) in enumerate(_FIELDS):
        y = 65 + 59 * index
        value = values[key]
        if key == 'trace_no':
            value = f"{values['batch']}-{value}"
            name = '包装编号'
        size = fit_native_text_size(value, _TEXT_RIGHT - value_x, size_pixels=_FONT_SIZE,
                                    min_size_pixels=16, field_name=name)
        text.extend(((_LEFT, y, caption, False, _FONT_SIZE), (value_x, y, value, False, size)))
        barcodes.append(build_fitted_reprint_barcode_command(value, _LEFT, y + 26, 24, _BARCODE_RIGHT, name))

    setup = b'SIZE 100 mm,50 mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\n'
    commands = '\r\n'.join((*barcodes, f'PRINT 1,{copies}', '')).encode('ascii')
    return setup + build_native_text_bitmap(text, images, line_items=frames) + commands
