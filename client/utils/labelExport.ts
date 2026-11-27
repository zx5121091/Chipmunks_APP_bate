import type { ExcelSheet } from './excel';
import {
  buildExcelSheet,
  buildMaterialDetailColumns,
  buildMaterialWarehouseColumn,
  EXCEL_HEADERS,
} from './excelSchema';
import { parseQuantity } from './quantity';
import { formatTime } from './time';

export interface UnpackLabelExportRecord {
  warehouse_name?: string;
  label_type?: 'shipped' | 'remaining';
  order_no?: string;
  customer_name?: string;
  supplier?: string;
  package_supplier?: string | null;
  inventory_code?: string;
  inventory_name?: string | null;
  specification?: string | null;
  source_qr?: string | null;
  qr_field_count?: 6 | 7 | 8 | 10 | null;
  model?: string;
  version?: string;
  package?: string;
  batch?: string;
  original_quantity?: string | number;
  new_quantity?: string | number;
  productionDate?: string;
  traceNo?: string;
  new_traceNo?: string;
  sourceNo?: string;
  new_sourceNo?: string | null;
  unpacked_at?: string;
}

const getLabelTraceNo = (record: UnpackLabelExportRecord): string => {
  return record.new_traceNo || record.traceNo || '';
};

export const buildUnpackLabelSheet = (
  records: UnpackLabelExportRecord[],
  sheetName = '标签明细'
): ExcelSheet =>
  buildExcelSheet(
    sheetName,
    [
      buildMaterialWarehouseColumn<UnpackLabelExportRecord>(),
      {
        header: EXCEL_HEADERS.labelType,
        value: (record) => (record.label_type === 'shipped' ? '发货标签' : '剩余标签'),
      },
      { header: EXCEL_HEADERS.outboundNo, value: (record) => record.order_no || '' },
      { header: EXCEL_HEADERS.customer, value: (record) => record.customer_name || '' },
      { header: EXCEL_HEADERS.supplier, value: (record) => record.package_supplier || record.supplier || '' },
      ...buildMaterialDetailColumns<UnpackLabelExportRecord>({
        includeWarehouse: false,
        quantityColumns: [
          {
            header: EXCEL_HEADERS.originalQuantity,
            value: (record) => parseQuantity(record.original_quantity, { min: 0 }) ?? 0,
          },
          {
            header: EXCEL_HEADERS.labelQuantity,
            value: (record) => parseQuantity(record.new_quantity, { min: 0 }) ?? 0,
          },
        ],
        traceNoValue: getLabelTraceNo,
      }),
      ...(records.some(record => record.source_qr) ? [
        { header: '原始二维码', value: (record: UnpackLabelExportRecord) => record.source_qr || '' },
        { header: '存货名称', value: (record: UnpackLabelExportRecord) => record.inventory_name || '' },
        { header: '规格型号', value: (record: UnpackLabelExportRecord) => record.specification || '' },
      ] : []),
      ...(records.some(record => record.qr_field_count != null) ? [
        { header: '二维码段数', value: (record: UnpackLabelExportRecord) => record.qr_field_count ?? '' },
      ] : []),
      { header: EXCEL_HEADERS.unpackTime, value: (record) => formatTime(record.unpacked_at) },
    ],
    records.map(record => record.new_sourceNo ? { ...record, sourceNo: record.new_sourceNo } : record)
  );
