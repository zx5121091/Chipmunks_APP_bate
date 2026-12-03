import math

from .common import (
    NATIVE_LABEL_COPIES,
    NATIVE_LABEL_FONT_SIZE_PIXELS,
    build_native_text_bitmap,
    build_reprint_qr_image,
    fit_native_text_size,
    get_native_image_mask,
    get_native_right_aligned_text_x,
    get_native_qr_payload,
    get_native_text_width,
    get_positional_reprint_quantity,
    normalize_print_value,
    validate_reprint_quantity,
)
from .code128 import build_fitted_reprint_barcode_command, build_reprint_barcode_command, get_reprint_barcode_width


_BAR_HEIGHT = 32  # 4 mm at 8 dots/mm
NATIVE_LABEL_MODEL_BARCODE_MODULE_DOTS = 1
NATIVE_LABEL_BARCODE_MODULE_DOTS = 2
NATIVE_LABEL_QR_X = 575
NATIVE_LABEL_QR_Y = 20
NATIVE_LABEL_QR_SIZE_DOTS = 200  # 25 mm black symbol, excluding the quiet zone
NATIVE_LABEL_RIGHT_EDGE_X = 773
NATIVE_LABEL_COMPLIANCE_FIRST_Y = 250
NATIVE_LABEL_COMPLIANCE_ROW_GAP_DOTS = 26
NATIVE_LABEL_LEFT_VALUE_X = 150
NATIVE_LABEL_RIGHT_VALUE_X = 455

_DEVICE_CAPTION = 'DEVICE:'
_DEVICE_X = 30
_QTY_X = 350
_BAR_OFFSET = 24
_ROW_PITCH = 82
_GEEHY_LOGO_POSITION = (30, 16)
_GEEHY_LOGO_WIDTH = 180
_DEVICE_TEXT_Y = _GEEHY_LOGO_POSITION[1] + 58 + 8  # visible logo bottom + 1 mm
_LOT_TEXT_Y = _DEVICE_TEXT_Y + _ROW_PITCH
_TRACE_TEXT_Y = _LOT_TEXT_Y + _ROW_PITCH
_BOX_TEXT_Y = _TRACE_TEXT_Y + _ROW_PITCH
_DEVICE_BARCODE_Y = _DEVICE_TEXT_Y + _BAR_OFFSET
_LOT_BARCODE_Y = _LOT_TEXT_Y + _BAR_OFFSET
_MODEL_TEXT_GAP_DOTS = 8
_BARCODE_QUIET_MODULES = 10
_BARCODE_QUIET_DOTS = _BARCODE_QUIET_MODULES * NATIVE_LABEL_BARCODE_MODULE_DOTS
_PART_NUMBER_X = 30
_BOX_CAPTION = 'BOX ID:'
_BOX_TEXT_RIGHT = 720
_BOX_TEXT_GAP_DOTS = 8
_BOX_MSL_GAP_DOTS = 10
_PB_SIZE_DOTS = 40
_PB_POSITION = (
    NATIVE_LABEL_RIGHT_EDGE_X - _PB_SIZE_DOTS,
    NATIVE_LABEL_COMPLIANCE_FIRST_Y + 86,
)


def build_native_scan_payload(
    model,
    batch,
    package,
    version,
    quantity,
    production_date,
    trace_no,
    source_no,
):
    fields = (
        model,
        batch,
        package,
        version,
        quantity,
        production_date,
        trace_no,
        source_no,
    )
    return '/'.join(field.replace('/', '-') for field in fields)


def _layout_model_text(model):
    right_edge = _QTY_X - _MODEL_TEXT_GAP_DOTS
    min_x = _DEVICE_X + math.ceil(get_native_text_width(_DEVICE_CAPTION)) + _MODEL_TEXT_GAP_DOTS
    size = fit_native_text_size(model, right_edge - min_x, field_name='型号')
    width = get_native_text_width(model, size)
    x = min(NATIVE_LABEL_LEFT_VALUE_X, math.floor(right_edge - width))
    return (x, _DEVICE_TEXT_Y, model, False, size)


def _layout_trace_and_box(trace, box, trace_right, box_right):
    fields = ((trace, 'T/C:', trace_right, _TRACE_TEXT_Y, '追溯码'),
              (box, _BOX_CAPTION, box_right, _BOX_TEXT_Y, '箱号'))
    min_xs = [_QTY_X + math.ceil(get_native_text_width(caption)) + _BOX_TEXT_GAP_DOTS
              for _, caption, _, _, _ in fields]
    starts = [min(NATIVE_LABEL_RIGHT_VALUE_X, max(min_x, math.floor(right - get_native_text_width(value))))
              for (value, _, right, _, _), min_x in zip(fields, min_xs)]
    if max(starts) < NATIVE_LABEL_RIGHT_VALUE_X:
        shared_x = max(max(min_xs), min(starts))
        # A very long trace may need its full width even at the minimum font.
        # In that case move the BOX caption left with its value, preserving the gap.
        shared_x = min(shared_x, max(min_xs[0], math.floor(trace_right - get_native_text_width(trace, 18))))
        starts = [shared_x, shared_x]
    items = []
    for (value, _, right, y, name), x in zip(fields, starts):
        size = fit_native_text_size(value, right - x, field_name=name)
        items.append((x, y, value, False) if size == NATIVE_LABEL_FONT_SIZE_PIXELS else (x, y, value, False, size))
    return items


def _layout_field_text(value, caption, caption_x, value_x, y, right_edge, field_name):
    min_x = caption_x + math.ceil(get_native_text_width(caption)) + _MODEL_TEXT_GAP_DOTS
    size = fit_native_text_size(value, right_edge - min_x, field_name=field_name)
    text_x = min(value_x, math.floor(right_edge - get_native_text_width(value, size)))
    return (text_x, y, value, False) if size == NATIVE_LABEL_FONT_SIZE_PIXELS else (text_x, y, value, False, size)


def build_native_apm_label(record, template, copies=NATIVE_LABEL_COPIES, source_qr=None):
    """生成极海或领芯的 100x50mm 拆包或补打标签。"""
    def value(key, field_name):
        return normalize_print_value(record.get(key), field_name)

    model = value('model', '型号')
    model_text = _layout_model_text(model)
    model_barcode = build_reprint_barcode_command(
        model, _DEVICE_X, _DEVICE_BARCODE_Y, _BAR_HEIGHT,
        NATIVE_LABEL_MODEL_BARCODE_MODULE_DOTS, _QTY_X - _BARCODE_QUIET_DOTS, '型号',
    )
    quantity = value('quantity', '数量')
    batch = value('batch', '批次')
    production_date = value('production_date', '生产日期')
    package = value('package', '封装')
    trace_no = value('trace_no', '追溯码') if record.get('trace_no') not in (None, '') else ''
    source_no = value('source_no', '箱号')
    raw_version = '' if record.get('version') is None else str(record['version'])
    version_is_apm_part_number = len(raw_version) == 12 and raw_version.isdigit()
    version = (
        ''
        if version_is_apm_part_number or not raw_version
        else value('version', '版本号')
    )
    part_number = value('version' if version_is_apm_part_number else 'inventory_code', 'P/N')
    msl3_x = get_native_right_aligned_text_x('MSL3', NATIVE_LABEL_RIGHT_EDGE_X, True)
    scan_identifier = version or part_number
    scan_payload = build_native_scan_payload(
        model,
        batch,
        package,
        scan_identifier,
        quantity,
        production_date,
        trace_no,
        source_no,
    )
    scan_payload = get_native_qr_payload(scan_payload, source_qr, max_bytes=192)
    if source_qr is not None:
        qr_quantity = get_positional_reprint_quantity(scan_payload, '/', 8, 4, ((0, model), (1, batch), (2, package)))
        if qr_quantity is not None:
            validate_reprint_quantity(qr_quantity, quantity)
    # Keep enough space for the neighboring fields even for long dates or versions.
    qr_left = 528
    for caption, field, name in (('QTY:', quantity, '数量'), ('DATE:', production_date, '生产日期')):
        text_end = (_QTY_X + math.ceil(get_native_text_width(caption)) + _MODEL_TEXT_GAP_DOTS
                    + math.ceil(get_native_text_width(field, 18)))
        bar_end = _QTY_X + get_reprint_barcode_width(field, 1, name)
        qr_left = max(qr_left, text_end + 4, bar_end + 4)
    if version:
        qr_left = max(qr_left, 304 + math.ceil(get_native_text_width(f'VER: {version}', 18)))
    # Preserve field-specific overflow errors for values wider than the entire column.
    qr_left = min(qr_left, NATIVE_LABEL_QR_X - 12)
    qr = build_reprint_qr_image(
        scan_payload, NATIVE_LABEL_QR_SIZE_DOTS,
        (qr_left, 0, 800, _TRACE_TEXT_Y), NATIVE_LABEL_QR_X, NATIVE_LABEL_QR_Y,
        error_correction='H',
    )
    trace_y = _TRACE_TEXT_Y
    trace_bar_y = trace_y + _BAR_OFFSET
    box_y = _BOX_TEXT_Y
    box_bar_y = box_y + _BAR_OFFSET
    compliance_gap = min(NATIVE_LABEL_COMPLIANCE_ROW_GAP_DOTS, (_PB_POSITION[1] - trace_y) // 3)
    upper_right_edge = qr.x - 4
    left_right_edge = _QTY_X - 4
    coo_x = get_native_right_aligned_text_x('COO:CN', NATIVE_LABEL_RIGHT_EDGE_X, True)
    rohs_x = get_native_right_aligned_text_x('RoHS', NATIVE_LABEL_RIGHT_EDGE_X, True)

    def fitted_text(x, y, value, right_edge, field_name):
        size = fit_native_text_size(value, right_edge - x, field_name=field_name)
        return (x, y, value, False) if size == NATIVE_LABEL_FONT_SIZE_PIXELS else (x, y, value, False, size)

    trace_text = trace_no or '-'
    trace_text_right = coo_x - 4
    trace_item, box_item = _layout_trace_and_box(
        trace_text, source_no, trace_text_right, min(_BOX_TEXT_RIGHT, msl3_x - _BOX_MSL_GAP_DOTS),
    )
    box_caption_x = min(_QTY_X, box_item[0] - math.ceil(get_native_text_width(_BOX_CAPTION)) - _BOX_TEXT_GAP_DOTS)

    def barcode(value, x, y, right_edge, field_name, *, narrow_right_edge=None):
        return build_fitted_reprint_barcode_command(
            value, x, y, _BAR_HEIGHT,
            right_edge, field_name, narrow_right_edge=narrow_right_edge,
        )

    # Leave room for the wider neighboring barcode in each paired row.
    left_barcode_right = _QTY_X - _BARCODE_QUIET_DOTS
    # The QR bitmap starts with four blank modules. Share that blank space
    # with the barcodes' quiet zones while keeping their ink outside the bitmap.
    qr_ink_left = qr.x + 4 * qr.cell_dots
    upper_wide_right = min(upper_right_edge, qr_ink_left - _BARCODE_QUIET_DOTS)
    upper_narrow_right = min(upper_right_edge, qr_ink_left - _BARCODE_QUIET_MODULES)
    trace_right = min(rohs_x, msl3_x)
    trace_commands = []
    if trace_no:
        trace_commands.append(barcode(
            trace_no, _QTY_X, trace_bar_y, trace_right - _BARCODE_QUIET_DOTS, '追溯码',
            narrow_right_edge=trace_right - _BARCODE_QUIET_MODULES,
        ))

    pb_x, _ = _PB_POSITION
    box_barcode = barcode(
        source_no, _QTY_X, box_bar_y, pb_x - _BARCODE_QUIET_DOTS, '箱号',
        narrow_right_edge=pb_x - _BARCODE_QUIET_MODULES,
    )

    text_items = [
        *([fitted_text(300, 22, f'VER: {version}', upper_right_edge, '版本号')] if version else []),
        (_DEVICE_X, _DEVICE_TEXT_Y, _DEVICE_CAPTION, False),
        model_text,
        (_QTY_X, _DEVICE_TEXT_Y, 'QTY:', False),
        _layout_field_text(quantity, 'QTY:', _QTY_X, NATIVE_LABEL_RIGHT_VALUE_X, _DEVICE_TEXT_Y, upper_right_edge, '数量'),
        (30, _LOT_TEXT_Y, 'LOT NO:', False),
        _layout_field_text(batch, 'LOT NO:', 30, NATIVE_LABEL_LEFT_VALUE_X, _LOT_TEXT_Y, left_right_edge, '批次'),
        (350, _LOT_TEXT_Y, 'DATE:', False),
        _layout_field_text(production_date, 'DATE:', _QTY_X, NATIVE_LABEL_RIGHT_VALUE_X, _LOT_TEXT_Y, upper_right_edge, '生产日期'),
        (30, trace_y, 'PKG:', False),
        _layout_field_text(package, 'PKG:', 30, NATIVE_LABEL_LEFT_VALUE_X, trace_y, left_right_edge, '封装'),
        (350, trace_y, 'T/C:', False),
        trace_item,
        (_PART_NUMBER_X, box_y, 'P/N:', False),
        _layout_field_text(part_number, 'P/N:', _PART_NUMBER_X, NATIVE_LABEL_LEFT_VALUE_X, box_y, box_caption_x - 4, 'P/N'),
        (box_caption_x, box_y, _BOX_CAPTION, False),
        box_item,
        (
            coo_x,
            trace_y,
            'COO:CN',
            True,
        ),
        (
            rohs_x,
            trace_y + compliance_gap,
            'RoHS',
            True,
        ),
        (
            msl3_x,
            trace_y + compliance_gap * 2,
            'MSL3',
            True,
        ),
    ]
    setup_commands = '\r\n'.join([
        'SIZE 100 mm,50 mm',
        'GAP 3 mm,0 mm',
        'DIRECTION 1',
        'CLS',
        '',
    ]).encode('ascii')
    print_commands = '\r\n'.join([
        model_barcode,
        barcode(quantity, _QTY_X, _DEVICE_BARCODE_Y, upper_wide_right, '数量', narrow_right_edge=upper_narrow_right),
        barcode(batch, 30, _LOT_BARCODE_Y, left_barcode_right, '批次'),
        barcode(production_date, _QTY_X, _LOT_BARCODE_Y, upper_wide_right, '生产日期', narrow_right_edge=upper_narrow_right),
        barcode(package, 30, trace_bar_y, left_barcode_right, '封装'),
        *trace_commands,
        barcode(part_number, _PART_NUMBER_X, box_bar_y, left_barcode_right, 'P/N'),
        box_barcode,
        f'PRINT 1,{copies}',
        '',
    ]).encode('ascii')

    image_items = []
    if template.get('include_logo'):
        image_items.append((get_native_image_mask('geehy-logo.png', _GEEHY_LOGO_WIDTH), _GEEHY_LOGO_POSITION))
    image_items.append((get_native_image_mask('pb-logo.png', _PB_SIZE_DOTS, _PB_SIZE_DOTS), _PB_POSITION))
    image_items.append((qr.image, (qr.x, qr.y)))
    return setup_commands + build_native_text_bitmap(text_items, image_items) + print_commands
