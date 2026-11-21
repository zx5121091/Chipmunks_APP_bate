from decimal import Decimal, InvalidOperation

from .common import (
    NATIVE_LABEL_COPIES,
    build_reprint_qr_image,
    build_native_text_bitmap,
    fit_native_text_size,
    get_excel_cell_text,
    get_native_arial_font,
    get_native_image_mask,
    get_native_qr_payload,
    get_native_text_width,
)


_ROWS = (
    ('model', 'Part No:', '型号'),
    ('version', 'item No:', '版本号'),
    ('code_no', 'Code NO:', 'Code NO'),
    ('package', 'Package:', '封装'),
    ('batch', 'LOT NO:', '批次'),
    ('quantity', 'QTY:', '数量'),
    ('production_date', 'DATE:', '生产日期'),
    ('origin', 'Origin:', '产地'),
)
_QR_FIELDS = tuple(key for key, *_ in _ROWS) + ('trace_no',)
_LABEL_X = 32
_VALUE_X = 154
_VALUE_RIGHT = 480
_FIRST_ROW_Y = 24
_ROW_STEP = 43
_QR_CENTER_X = 638
_QR_Y = 100
_TRACE_LEFT = 490
_TRACE_RIGHT = 780
_TRACE_Y = 330
_MAX_QR_BYTES = 367


def _field_values(record, source_qr):
    if source_qr is not None:
        fields = source_qr.split(',')
        if len(fields) != len(_QR_FIELDS):
            raise ValueError('沁恒原始二维码须包含完整的九个字段')
        # Code NO and Origin are often ignored by the parser. Read all printed
        # fields from this supplier's original QR to keep the text consistent.
        values = dict(zip(_QR_FIELDS, fields))
        if values['model'].strip() != get_excel_cell_text(record.get('model')):
            raise ValueError('沁恒原始二维码型号与解析结果不一致')
    else:
        values = {
            key: get_excel_cell_text(record.get(key))
            for key in _QR_FIELDS if key not in ('code_no', 'origin')
        }
        values.update(code_no='---', origin='China')
    for key, value in values.items():
        if any(ord(char) < 32 or ord(char) > 126 for char in value):
            raise ValueError(f'沁恒标签字段 {key} 含无法打印的字符')
        if ',' in value or '"' in value:
            raise ValueError(f'沁恒标签字段 {key} 含二维码分隔符或打印指令引号')
    for key in ('model', 'quantity', 'trace_no'):
        if not values[key].strip():
            raise ValueError(f'沁恒标签缺少字段 {key}')
    try:
        quantity = Decimal(values['quantity'])
        parsed_quantity = Decimal(get_excel_cell_text(record.get('quantity')))
    except InvalidOperation as error:
        raise ValueError('沁恒标签数量须为有效的正整数') from error
    if (
        not quantity.is_finite() or quantity <= 0
        or quantity != quantity.to_integral_value()
        or quantity > 9007199254740991 or not parsed_quantity.is_finite() or quantity != parsed_quantity
    ):
        raise ValueError('沁恒标签数量与解析结果不一致或数量无效')
    return values


def build_native_wch_label(record, _template=None, copies=NATIVE_LABEL_COPIES, source_qr=None):
    """Build WCH's 100x50 mm label for unpack and reprint."""
    if source_qr is not None:
        source_qr = get_native_qr_payload('', source_qr, max_bytes=_MAX_QR_BYTES)
    values = _field_values(record, source_qr)
    text_items = []
    for index, (key, caption, field_name) in enumerate(_ROWS):
        y = _FIRST_ROW_Y + index * _ROW_STEP
        value = values[key]
        displayed_value = value if value.strip() else '-'
        size = fit_native_text_size(displayed_value, _VALUE_RIGHT - _VALUE_X, field_name=field_name)
        value_y = y
        if key == 'code_no':
            # Top alignment puts short dash glyphs above the caption's center.
            caption_ink = get_native_arial_font().getmask(caption).getbbox()
            value_ink = get_native_arial_font(size_pixels=size).getmask(displayed_value).getbbox()
            caption_center = (caption_ink[1] + caption_ink[3]) / 2
            value_center = (value_ink[1] + value_ink[3]) / 2
            value_y += round(caption_center - value_center)
        text_items.extend((
            (_LABEL_X, y, caption, False),
            (_VALUE_X, value_y, displayed_value, False, size),
        ))

    trace_text = values['trace_no']
    trace_max_width = 2 * min(_QR_CENTER_X - _TRACE_LEFT, _TRACE_RIGHT - _QR_CENTER_X)
    trace_size = fit_native_text_size(trace_text, trace_max_width, field_name='追溯码')
    trace_width = get_native_text_width(trace_text, trace_size)
    trace_x = round(_QR_CENTER_X - trace_width / 2)
    text_items.append((trace_x, _TRACE_Y, trace_text, False, trace_size))

    # Fit the supplied 162x42 logo into a 20x5 mm box, retaining its ratio.
    logo = get_native_image_mask('wch-logo.png', 154)
    images = ((logo, (_QR_CENTER_X - logo.width // 2, 24)),)
    payload = source_qr if source_qr is not None else get_native_qr_payload(
        ','.join(values[key] for key in _QR_FIELDS), max_bytes=_MAX_QR_BYTES,
    )
    qr_image = build_reprint_qr_image(
        payload, 198, (484, 78, 800, 326), 539, _QR_Y, center_x=_QR_CENTER_X,
    )
    images += ((qr_image.image, (qr_image.x, qr_image.y)),)
    setup = b'SIZE 100 mm,50 mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\n'
    commands = f'PRINT 1,{copies}\r\n'.encode('ascii')
    return setup + build_native_text_bitmap(text_items, images) + commands
