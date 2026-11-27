export const isRongpaiSupplier = (name?: string | null) =>
  name?.trim().replace(/（/g, '(').replace(/）/g, ')') === '荣湃半导体(上海)有限公司';

export function getRongpaiFieldCount(count: number, raw: string): 8 | 10 {
  const fields = raw.split(';');
  if (fields.length === count + 1 && fields[count].trim() === '') fields.pop();
  if ((count !== 8 && count !== 10) || fields.length !== count || fields[5]?.trim() !== 'A' ||
      (count === 10 && fields[8]?.trim() !== '1')) {
    throw new Error('荣湃原码与命中的八段或十段规则不一致，请核对解析规则');
  }
  return count;
}

export function buildRongpaiChildQr(raw: string, quantity: number, trace: string, box?: string) {
  const fields = raw.split(';');
  fields[3] = String(quantity);
  fields[4] = trace;
  if (box !== undefined) fields[7] = box;
  return fields.join(';');
}
