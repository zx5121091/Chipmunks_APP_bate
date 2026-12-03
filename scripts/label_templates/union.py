from math import ceil, floor

from .code128 import build_fitted_reprint_barcode_command
from .common import (
    NATIVE_LABEL_COPIES,
    NATIVE_LABEL_WIDTH_DOTS,
    build_reprint_qr_image,
    build_native_text_bitmap,
    fit_native_text_size,
    get_excel_cell_text,
    get_native_image_mask,
    get_native_qr_payload,
    get_native_text_width,
    get_positional_reprint_quantity,
    validate_reprint_quantity,
)


_FIELDS = (
    ('model', 'P/N:', 20, 100, 95, 131, 20, 430),
    ('quantity', 'QTY:', 20, 164, 95, 195, 20, 430),
    ('trace_no', 'TRACE NO.:', 20, 228, 166, 259, 20, 430),
    ('batch', 'LOT NO.:', 20, 292, 136, 323, 20, 430),
    ('source_no', 'DATE CODE:', 450, 100, 600, 131, 450, 780),
    ('version', 'MARK:', 450, 164, 540, 195, 450, 780),
    ('production_date', 'DATE:', 450, 228, 530, 259, 450, 610),
)
_FIELD_NAMES = {
    'model': '型号', 'quantity': '数量', 'trace_no': '追溯码',
    'batch': '批次', 'source_no': '箱号', 'version': '版本号',
    'production_date': '生产日期',
}
_QR_BOUNDS = (614, 221, NATIVE_LABEL_WIDTH_DOTS, 400)
_MAX_QR_BYTES = 192
_DATE_CAPTION_GAP_DOTS = 4


def _field_value(record, key):
    value = get_excel_cell_text(record.get(key)) or '-'
    if any(ord(char) < 32 or ord(char) > 126 for char in value):
        raise ValueError(f'盈力标签字段 {key} 含无法打印的字符')
    if ';' in value or '"' in value:
        raise ValueError(f'盈力标签字段 {key} 含二维码分隔符或打印指令引号')
    return value


def build_native_union_label(record, _template=None, copies=NATIVE_LABEL_COPIES, source_qr=None):
    """Build Union Semiconductor's 100x50 mm label for unpack and reprint."""
    values = {key: _field_value(record, key) for key, *_ in _FIELDS}
    text_items = []
    barcode_commands = []
    for key, caption, label_x, text_y, value_x, barcode_y, barcode_x, right_edge in _FIELDS:
        value = values[key]
        field_name = _FIELD_NAMES[key]
        text_right = right_edge
        if key == 'production_date':
            default_width = get_native_text_width(value)
            if default_width > text_right - value_x:
                # Keep long dates between the caption and the QR quiet zone.
                text_right = _QR_BOUNDS[0]
                minimum_x = label_x + ceil(get_native_text_width(caption)) + _DATE_CAPTION_GAP_DOTS
                value_x = max(minimum_x, min(value_x, floor(text_right - default_width)))
        size = fit_native_text_size(value, text_right - value_x, field_name=field_name)
        text_items.extend(((label_x, text_y, caption, False), (value_x, text_y, value, False, size)))
        if value != '-':
            # The left-column text boundary already reserves 20 blank dots.
            if barcode_x == 20:
                wide_right_edge = narrow_right_edge = right_edge
            elif key == 'production_date':
                wide_right_edge = _QR_BOUNDS[0] - 20
                # The QR's own blank border is at least 12 dots wide. It can
                # also satisfy the one-dot barcode's 10-dot quiet zone while
                # every dark bar still ends before that reserved QR region.
                narrow_right_edge = _QR_BOUNDS[0]
            else:
                wide_right_edge = NATIVE_LABEL_WIDTH_DOTS - 20
                narrow_right_edge = NATIVE_LABEL_WIDTH_DOTS - 10
            barcode_commands.append(build_fitted_reprint_barcode_command(
                value, barcode_x, barcode_y, 22, wide_right_edge, field_name,
                narrow_right_edge=narrow_right_edge,
            ))

    text_items.extend(((494, 20, 'RoHS', True), (587, 20, 'HF', True)))
    images = (
        (get_native_image_mask('union-logo.png', 260), (20, 8)),
        (get_native_image_mask('pb-logo.png', 42, 42), (308, 12)),
        (get_native_image_mask('esd-warning.png', 47), (365, 10)),
        (get_native_image_mask('keep-dry.png', 47), (422, 7)),
    )
    boxes = (
        (((485, 8), (566, 8), (566, 56), (485, 56), (485, 8)), 2),
        (((579, 8), (634, 8), (634, 56), (579, 56), (579, 8)), 2),
    )
    scan_payload = ';'.join(values[key] for key, *_ in _FIELDS)
    scan_payload = get_native_qr_payload(scan_payload, source_qr, max_bytes=_MAX_QR_BYTES)
    if source_qr is not None:
        qr_quantity = get_positional_reprint_quantity(scan_payload, ';', 7, 1, ((0, values['model']), (3, values['batch'])))
        if qr_quantity is not None:
            validate_reprint_quantity(qr_quantity, values['quantity'])
    qr_image = build_reprint_qr_image(scan_payload, 132, _QR_BOUNDS, 620, 235)
    images += ((qr_image.image, (qr_image.x, qr_image.y)),)
    setup = b'SIZE 100 mm,50 mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\n'
    commands = '\r\n'.join((
        *barcode_commands,
        f'PRINT 1,{copies}',
        '',
    )).encode('ascii')
    return setup + build_native_text_bitmap(text_items, images, line_items=boxes) + commands
