"""Rongpai's 100 x 50 mm label for eight- and ten-field QR formats."""

from decimal import Decimal, InvalidOperation

from .code128 import build_fitted_reprint_barcode_command
from .common import (
    NATIVE_LABEL_COPIES,
    NATIVE_LABEL_DPI,
    NATIVE_LABEL_FONT_SIZE_PIXELS,
    build_native_text_bitmap,
    build_reprint_qr_image,
    fit_native_text_size,
    get_excel_cell_text,
    get_native_arial_font,
    get_native_image_mask,
    get_native_qr_payload,
)


_LARGE_FONT = round(10 * NATIVE_LABEL_DPI / 72)
_TITLE_FONT = round(12 * NATIVE_LABEL_DPI / 72)
_BARCODE_HEIGHT = 32  # 4 mm at 8 dots/mm
_QR_FIELDS = (
    'model', 'batch', 'production_date', 'quantity', 'trace_no',
    None, 'version', 'source_no', None, 'package',
)
_FIXED_FIELDS = {5: 'A', 8: '1'}
_FIELD_NAMES = {
    'model': '型号', 'batch': '批次', 'production_date': '生产日期',
    'quantity': '数量', 'trace_no': '追溯码', 'version': '版本号',
    'source_no': '箱号', 'package': '封装（原库位）',
}
_VISIBLE_ROWS = (
    ('model', 'Part Number:', False, NATIVE_LABEL_FONT_SIZE_PIXELS),
    ('batch', 'Lot No.:', True, NATIVE_LABEL_FONT_SIZE_PIXELS),
    ('production_date', 'Date Code:', False, NATIVE_LABEL_FONT_SIZE_PIXELS),
    ('quantity', 'Quantity:', True, _LARGE_FONT),
    ('trace_no', 'Tracking No.:', False, NATIVE_LABEL_FONT_SIZE_PIXELS),
)


def _safe_field(value, field_name):
    text = get_excel_cell_text(value)
    if ';' in text:
        raise ValueError(f'荣湃标签{field_name}含二维码分隔符分号，无法完整打印')
    if any(ord(char) < 32 or ord(char) > 126 or char == '"' for char in text):
        raise ValueError(f'荣湃标签{field_name}含无法安全完整打印的字符')
    return text


def _quantity(value):
    try:
        quantity = Decimal(value)
    except (InvalidOperation, TypeError, ValueError) as error:
        raise ValueError('荣湃标签数量须为有效的正整数') from error
    if (
        not quantity.is_finite() or quantity <= 0
        or quantity > 9007199254740991
        or quantity != quantity.to_integral_value()
    ):
        raise ValueError('荣湃标签数量须为有效的正整数')
    return quantity


def _field_values(record, count, source_qr=None):
    values = {key: _safe_field(record.get(key), name) for key, name in _FIELD_NAMES.items()}
    for key in ('model', 'trace_no'):
        if not values[key]:
            raise ValueError(f'荣湃标签缺少{_FIELD_NAMES[key]}')
    quantity = _quantity(values['quantity'])
    if source_qr is None:
        values['quantity'] = format(quantity, 'f').split('.')[0]
        return values

    source = get_native_qr_payload('', source_qr)
    segments = source.split(';')
    if len(segments) == count + 1 and not segments[-1].strip():
        segments.pop()
    if len(segments) != count:
        raise ValueError('荣湃原始二维码与八个或十个字段的规则不一致')
    original = values.copy()
    for index, key in enumerate(_QR_FIELDS[:count]):
        if key is None:
            if segments[index].strip() != _FIXED_FIELDS[index]:
                raise ValueError(f'荣湃原始二维码第{index + 1}段固定标识应为{_FIXED_FIELDS[index]}')
            continue
        original[key] = _safe_field(segments[index], _FIELD_NAMES[key])
        matches = (
            _quantity(original[key]) == quantity
            if key == 'quantity' else original[key] == values[key]
        )
        if not matches:
            raise ValueError(f'荣湃原始二维码{_FIELD_NAMES[key]}与解析结果不一致，请核对该字段和解析规则')
    return original


def build_native_rongpai_label(record, _template=None, copies=NATIVE_LABEL_COPIES, source_qr=None):
    # Historical jobs without a rule snapshot used the ten-field template.
    count_text = str(record.get('qr_field_count', 10))
    if count_text not in ('8', '10'):
        raise ValueError('荣湃原始二维码与八个或十个字段的规则不一致')
    count = int(count_text)
    if source_qr is None:
        source_qr = record.get('source_qr') or None
    values = _field_values(record, count, source_qr)
    payload = ';'.join(
        _FIXED_FIELDS[index] if key is None else values[key]
        for index, key in enumerate(_QR_FIELDS[:count])
    ) + (';' if count == 10 else '')
    payload = get_native_qr_payload(payload, source_qr)

    title_size = fit_native_text_size(
        values['model'], 540 - 24, size_pixels=_TITLE_FONT,
        min_size_pixels=NATIVE_LABEL_FONT_SIZE_PIXELS, field_name='型号', bold=True,
    )
    text_items = [(24, 18, values['model'], True, title_size)]
    barcode_commands = []
    for index, (key, caption, bold, size) in enumerate(_VISIBLE_ROWS):
        y = 58 + index * 67
        value = values[key] or '-'
        field_name = _FIELD_NAMES[key]
        size = fit_native_text_size(value, 540 - 180, size_pixels=size, field_name=field_name, bold=bold)
        text_items.extend(((24, y, caption, False), (180, y, value, bold, size)))
        if values[key]:
            # Attach the barcode to its own text. The remaining row space belongs
            # between this barcode and the next field, including for larger values.
            text_height = max(
                get_native_arial_font().getbbox(caption, anchor='lt')[3],
                get_native_arial_font(bold=bold, size_pixels=size).getbbox(value, anchor='lt')[3],
            )
            barcode_commands.append(build_fitted_reprint_barcode_command(
                values[key], 24, y + text_height + 4, _BARCODE_HEIGHT, 540, field_name,
            ))

    qr = build_reprint_qr_image(payload, 164, (552, 152, 792, 344), 610, 166, center_x=688)
    right = qr.symbol_x + qr.symbol_size
    msl = 'MSL: ' + (values['version'] or '-')
    msl_size = fit_native_text_size(msl, right - 548, min_size_pixels=13, field_name='版本号', bold=True)
    for caption, y, bold, size in (('RoHS', 86, False, NATIVE_LABEL_FONT_SIZE_PIXELS),
                                   (msl, 120, True, msl_size)):
        font = get_native_arial_font(bold=bold, size_pixels=size)
        mask, offset = font.getmask2(caption, mode='1', anchor='lt')
        ink_right = offset[0] + mask.getbbox()[2]
        text_items.append((right - ink_right, y, caption, bold, size))
    text_items.append((626, 360, '2Pai Semi', True, _LARGE_FONT))
    pb = get_native_image_mask('pb-logo.png', 64, 64)
    images = (
        (pb, (right - pb.getbbox()[2], 12)),
        (qr.image, (qr.x, qr.y)),
        (get_native_image_mask('rongpai-logo.png', 42, 42), (574, 350)),
    )
    setup = b'SIZE 100 mm,50 mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\n'
    commands = '\r\n'.join((*barcode_commands, f'PRINT 1,{copies}', '')).encode('ascii')
    return setup + build_native_text_bitmap(text_items, images) + commands
