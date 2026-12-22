/** 与 SQLite 的 UPPER(TRIM(...)) 一致。只作分组键，展示、保存和打印沿用原编码。 */
export const inventoryCodeGroupKey = (code?: string | null): string =>
  (code ?? '').trim().replace(/[a-z]+/g, part => part.toUpperCase());
