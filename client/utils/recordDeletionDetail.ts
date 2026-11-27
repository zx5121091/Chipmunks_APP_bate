import { packageFieldValue } from './packageRecognition';
import { formatDateTime } from './time';

export const recordDeletionDetail = (record: {
  id: string; traceNo?: string; sourceNo?: string; scanned_at?: string | null; created_at: string;
}): string => {
  const trace = packageFieldValue(record.traceNo);
  if (trace) return `追溯码：${trace}`;
  const box = packageFieldValue(record.sourceNo);
  if (box) return `箱号：${box}`;

  const scanned = formatDateTime(record.scanned_at);
  if (scanned !== '-' && record.scanned_at) {
    const date = new Date(record.scanned_at);
    const seconds = record.scanned_at.includes('T') && Number.isFinite(date.getTime())
      ? ':' + String(date.getSeconds()).padStart(2, '0') : '';
    return `扫码时间：${scanned}${seconds}\n记录编号：${record.id}`;
  }
  return `记录保存时间：${formatDateTime(record.created_at)}\n记录编号：${record.id}`;
};
