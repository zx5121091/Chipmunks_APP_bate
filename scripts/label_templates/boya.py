from .common import (
    NATIVE_LABEL_COPIES,
    NATIVE_LABEL_DPI,
    NATIVE_LABEL_FONT_SIZE_PIXELS,
    build_native_text_bitmap,
    build_reprint_qr_image,
    fit_native_text_size,
    get_native_centered_text_x,
    get_native_image_mask,
    get_native_qr_payload,
    get_positional_reprint_quantity,
    normalize_print_value,
    validate_reprint_quantity,
)


NATIVE_LABEL_BOYA_HEADER_FONT_SIZE_PIXELS = round(14 * NATIVE_LABEL_DPI / 72)
NATIVE_LABEL_BOYA_QR_X = 610
NATIVE_LABEL_BOYA_QR_Y = 190

_BOYA_LOGO_POSITION = (28, 8)
_BOYA_ROHS_ELLIPSE = (694, 72, 770, 148)
_BOYA_QR_BOUNDS = (554, 154, 800, 400)
_BOYA_VALUE_X = 210


def build_native_boya_label(record, _template=None, copies=NATIVE_LABEL_COPIES, source_qr=None):
    """生成珠海博雅的 100x50mm 拆包或补打标签。"""
    fields = (
        ('model', '型号', 'PART NO.:', 80),
        ('package', '封装', 'PACKAGE:', 130),
        ('quantity', '数量', 'QUANTITY:', 180),
        ('batch', '批次', 'LOT ID:', 230),
        ('production_date', '生产日期', 'DATE CODE:', 280),
        ('source_no', '箱号', 'Track ID:', 330),
    )
    values = [
        normalize_print_value(record.get(key), field_name)
        for key, field_name, _caption, _y in fields
    ]
    scan_payload = '/'.join(value.replace('/', '-') for value in values)
    payload = get_native_qr_payload(scan_payload, source_qr, max_bytes=192)
    if source_qr is not None:
        parts = payload.split('/')
        labeled = [value for caption, _, value in (part.partition(':') for part in parts)
                   if caption.strip().upper() == 'QUANTITY']
        if labeled:
            validate_reprint_quantity(labeled[0] if len(labeled) == 1 else '', values[2])
        else:
            qr_quantity = get_positional_reprint_quantity(payload, '/', 6, 2, ((0, values[0]), (1, values[1]), (3, values[3])))
            if qr_quantity is not None:
                validate_reprint_quantity(qr_quantity, values[2])
    qr = build_reprint_qr_image(
        payload, 198, _BOYA_QR_BOUNDS, NATIVE_LABEL_BOYA_QR_X, NATIVE_LABEL_BOYA_QR_Y,
    )

    header = 'BOYA MICROELECTRONICS'
    text_items = [
        (
            get_native_centered_text_x(
                header,
                size_pixels=NATIVE_LABEL_BOYA_HEADER_FONT_SIZE_PIXELS,
            ),
            28,
            header,
            False,
            NATIVE_LABEL_BOYA_HEADER_FONT_SIZE_PIXELS,
        ),
        (28, 365, 'MSL3', True),
        (701, 102, 'RoHS', True),
    ]
    for (_key, field_name, caption, y), value in zip(fields, values):
        # The model occupies the full row up to the RoHS mark. Later rows
        # reserve the QR region even when the current code has fewer modules.
        right_edge = _BOYA_ROHS_ELLIPSE[0] if y == 80 else _BOYA_QR_BOUNDS[0]
        size = fit_native_text_size(value, right_edge - 4 - _BOYA_VALUE_X, field_name=field_name)
        text_items.append((28, y, caption, False))
        item = (_BOYA_VALUE_X, y, value, False)
        text_items.append(item if size == NATIVE_LABEL_FONT_SIZE_PIXELS else (*item, size))
    setup_commands = '\r\n'.join([
        'SIZE 100 mm,50 mm',
        'GAP 3 mm,0 mm',
        'DIRECTION 1',
        'CLS',
        '',
    ]).encode('ascii')
    print_commands = '\r\n'.join([
        f'PRINT 1,{copies}',
        '',
    ]).encode('ascii')
    image_items = [
        (get_native_image_mask('boya-logo.png', 70), _BOYA_LOGO_POSITION),
        (qr.image, (qr.x, qr.y)),
    ]
    ellipse_items = ((_BOYA_ROHS_ELLIPSE, 3),)
    return (
        setup_commands
        + build_native_text_bitmap(text_items, image_items, ellipse_items)
        + print_commands
    )
