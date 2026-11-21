import type { ErpAccountKey } from './erpAccounts';
import type { CurrentStockRow } from './erpCurrentStock';

export type StockQuerySnapshot = {
  inventoryCode: string;
  specification: string;
  queriedAt: string;
  rows: CurrentStockRow[];
};

type StockQueryOutcome = { result: StockQuerySnapshot; error?: never } | { result?: never; error: string };

// One outcome per account, kept only for the lifetime of the app process.
const outcomes = new Map<ErpAccountKey, StockQueryOutcome>();
let selectedAccountKey: ErpAccountKey | undefined;

export const getStockQuerySelectedAccount = () => selectedAccountKey;

export const rememberStockQueryAccount = (accountKey: ErpAccountKey) => {
  selectedAccountKey = accountKey;
};

export const getStockQueryOutcome = (accountKey: ErpAccountKey) => outcomes.get(accountKey);

export const saveStockQueryOutcome = (accountKey: ErpAccountKey, outcome: StockQueryOutcome) => {
  outcomes.set(accountKey, outcome);
};

export const clearStockQueryOutcome = (accountKey: ErpAccountKey) => outcomes.delete(accountKey);

export const clearStockQuerySession = () => {
  selectedAccountKey = undefined;
  outcomes.clear();
};
