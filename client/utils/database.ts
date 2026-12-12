import { beginOtaSensitiveOperation } from '@/utils/otaSafety';
import * as SQLite from 'expo-sqlite';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as DocumentPicker from 'expo-document-picker';
import { Base64 } from 'js-base64';
import { STORAGE_KEYS, UPDATE_CONFIG, ExportType, SyncConfig } from '@/constants/config';
import { formatDate, getISODateTime, getToday, getTodayLocal } from './time';
import { parseQuantity } from './quantity';
import { DocumentSyncSnapshotChangedError, inboundSyncContentVersion } from './inboundExport';
import { getTraceIdentity } from './scannerInput';
import { normalizeOrderBatch } from './orderMaterialGroups';
import { buildSalesReturnNotes, SalesReturnScanRejectionError } from './salesReturn';
import {
  buildPackageKey, buildSplitBoxLabel, getPackageMatchKey, getSplitPackageKey,
  packageFieldValue, packageKeysMatch, readPackageIdentity,
} from './packageRecognition';
import { assertValidRuleTerminator, stripRuleTerminator } from './ruleTerminator';
import {
  type ConditionOperator, type RuleConditionMode, type RuleConditionGroup,
  isConditionOperator, isRuleConditionMode, isRuleConditionGroup,
  isIgnoredRuleField, evaluateRuleConditions, joinRuleDateParts,
} from './ruleConditions';
import { migrateLegacyRuleFields } from './legacyRuleFields';
import { DONGWEI_SUPPLIER, DONGWEI_SIX_RULE_ID, createDongweiSixFallbackRule, getDongweiRuleFieldCount } from './dongweiLabel';
import { isRongpaiSupplier, getRongpaiFieldCount, buildRongpaiChildQr } from './rongpaiLabel';
import { safeJsonParseNullable } from './json';
import { logger } from './logger';
import { bindingMatchesVersion, getBindingVersions, normalizeBindingVersions } from './bindingVersions';
import { getDatabaseBackupDateString, sanitizeBackupFileName } from './backupNaming';
import { createValidatedDatabaseSnapshot, openSnapshotConnection } from './sqliteSnapshot';
import {
  getPortableSetting, PORTABLE_RELABEL_PREFIXES, PORTABLE_SETTING_KEYS, PORTABLE_SETTINGS_MARKER,
} from './portableSettings';
import { normalizeLegacyUpdateServerPreference } from './updateServerPreference';
import { beginRelabelRestoreBarrier } from './relabelRestoreBarrier';
import {
  isOutboundOrderRuleConfig,
  loadOutboundOrderRule,
  loadOutboundWarehouseOrderRules,
  type OutboundOrderRuleConfig,
  type OutboundWarehouseSampleRuleMap,
} from './outboundOrderRule';
import { getSyncConfigError, normalizeSyncConfig } from './heartbeat';
import { APP_NAME } from '@/constants/version';
import { ERP_WAREHOUSE_DELETE_MESSAGE, getErpAccountByOutboundOrderNo, isErpManagedWarehouse } from './erpAccounts';
import {
  buildInternalLabel, internalLabelPackageKey, isInternalLabelInput, isInternalLabelPackageKey, parseInternalLabel,
  type InternalLabelPackage, type InternalLabelStock,
} from './internalLabelCode';
import type { LabelReprintTask } from './labelReprint';
import {
  archiveLegacyWorkDrafts, assertWorkDraftRecoveryReady,
  beginWorkDraftIsolation, completeWorkDraftIsolation, isWorkDraftStorageKey, recoverInterruptedWorkDraftIsolation,
  releaseWorkDraftIsolationAttempt, rollbackWorkDraftIsolation,
} from './workDraftIsolation';
import {
  armDatabaseRestoreJournal, beginDatabaseRepairJournal, beginDatabaseRestoreJournal, completeDatabaseRestoreJournal,
  databaseRestoreCandidatePath, databaseRestoreMarkerPath, replaceDatabaseWithValidatedCopy,
  recoverInterruptedDatabaseRestore, releaseDatabaseRestoreJournal,
  DATABASE_RESTORE_JOURNAL_KEY,
} from './databaseRestoreJournal';
import {
  deduplicateInboundRowsById,
  normalizeInboundModel,
  normalizeInboundVersion,
  resolveInboundInventoryCodeFromBindings,
} from './inboundRecords';

// 旧版文件系统接口在当前 SDK 中仍用于数据库导入和导出。
const FS = FileSystem;

// 重新导出 STORAGE_KEYS，供其他模块使用
export { STORAGE_KEYS };

const INSTALL_ID_DB_KEY = 'install_id';
const INSTALL_ID_PREFIX = 'install_';
const DATABASE_FILE_NAME = 'palm_warehouse_v2.db';

const DATABASE_TABLE_NAMES = {
  system_config: '系统配置',
  orders: '出库单',
  materials: '出库明细',
  unpack_records: '拆包记录',
  unpack_print_tasks: '拆包打印任务',
  label_trace_reservations: '补打追溯码登记',
  internal_label_packages: '内部标签包装',
  internal_label_print_jobs: '内部标签打印任务',
  sales_return_records: '销售退货记录',
  sales_return_allocations: '退货再出库关联',
  qr_code_rules: '扫码解析规则',
  qr_rule_folders: '解析规则文件夹',
  warehouses: '仓库',
  inventory_bindings: '物料绑定',
  inventory_binding_versions: '物料绑定版本',
  inventory_suppliers: '物料供应商',
  inbound_records: '入库记录',
  inbound_documents: '入库归档登记',
  inventory_check_records: '盘点记录',
  inventory_check_documents: '盘点单号登记',
  recycle_bin: '删除回收站',
} as const;

type LogicalDatabaseTableName = keyof typeof DATABASE_TABLE_NAMES;

// Classify every table explicitly so a new data table cannot silently be omitted
// from the automatic database-backup trigger. Configuration export is separate.
const DATABASE_BACKUP_TABLE_CLASSIFICATION = {
  system_config: 'configuration',
  orders: 'business',
  materials: 'business',
  unpack_records: 'business',
  unpack_print_tasks: 'supporting',
  label_trace_reservations: 'business',
  internal_label_packages: 'business',
  internal_label_print_jobs: 'supporting',
  sales_return_records: 'business',
  sales_return_allocations: 'supporting',
  qr_code_rules: 'configuration',
  qr_rule_folders: 'configuration',
  warehouses: 'configuration',
  inventory_bindings: 'business',
  inventory_binding_versions: 'business',
  inventory_suppliers: 'configuration',
  inbound_records: 'business',
  inbound_documents: 'supporting',
  inventory_check_records: 'business',
  inventory_check_documents: 'supporting',
  recycle_bin: 'supporting',
} as const satisfies Record<LogicalDatabaseTableName, 'business' | 'configuration' | 'supporting'>;

const DATABASE_BACKUP_BUSINESS_TABLES = (Object.keys(DATABASE_BACKUP_TABLE_CLASSIFICATION) as LogicalDatabaseTableName[])
  .filter(table => DATABASE_BACKUP_TABLE_CLASSIFICATION[table] === 'business');

const SQL_METHOD_NAMES = new Set(['execAsync', 'getAllAsync', 'getFirstAsync', 'runAsync']);
const translatedDatabaseCache = new WeakMap<object, SQLite.SQLiteDatabase>();

type DatabaseRow = Record<string, unknown>;
const hidePackageMatchColumns = (result: DatabaseRow | DatabaseRow[] | null) => {
  const hideFromRow = (row: DatabaseRow | null) => {
    if (!row || !('match_package_key' in row)) return;
    // Keep the indexed projection out of public rows, wildcard joins and exports.
    delete row.match_root_package_key;
    delete row.match_parent_package_key;
    delete row.match_package_key;
  };
  if (Array.isArray(result)) result.forEach(hideFromRow);
  else hideFromRow(result);
  return result;
};

const translateDatabaseSql = (sql: string): string =>
  (Object.entries(DATABASE_TABLE_NAMES) as Array<[LogicalDatabaseTableName, string]>).reduce(
    (translatedSql, [logicalName, physicalName]) =>
      translatedSql.replace(new RegExp(`\\b${logicalName}\\b`, 'g'), `[${physicalName}]`),
    sql
  );

const getPhysicalDatabaseTableName = (logicalName: string): string =>
  DATABASE_TABLE_NAMES[logicalName as LogicalDatabaseTableName] || logicalName;

const wrapDatabaseWithChineseTableNames = (
  rawDatabase: SQLite.SQLiteDatabase
): SQLite.SQLiteDatabase => {
  const cached = translatedDatabaseCache.get(rawDatabase as object);
  if (cached) {
    return cached;
  }

  const translatedDatabase = new Proxy(rawDatabase as object, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') {
        return value;
      }

      if (SQL_METHOD_NAMES.has(String(property))) {
        return (sql: string, ...args: unknown[]) => {
          const result = Reflect.apply(value, target, [translateDatabaseSql(sql), ...args]);
          if (sql.includes('*') && (property === 'getAllAsync' || property === 'getFirstAsync')) {
            return (result as Promise<DatabaseRow | DatabaseRow[] | null>).then(hidePackageMatchColumns);
          }
          return result;
        };
      }

      return value.bind(target);
    },
  }) as SQLite.SQLiteDatabase;

  translatedDatabaseCache.set(rawDatabase as object, translatedDatabase);
  return translatedDatabase;
};

let db: SQLite.SQLiteDatabase | null = null;
let databaseNeedsClose = false;
let databaseRestoreGeneration = 0;
let isInitializing = false;
let initPromise: Promise<void> | null = null;
let idCounter = 0;
let committedWritesSinceCheckpoint = 0;
let passiveCheckpointTimer: ReturnType<typeof setTimeout> | null = null;
let serializedDatabaseOperationQueue: Promise<void> = Promise.resolve();
let databaseConnectionRefreshPromise: Promise<void> | null = null;
let databaseConnectionCheckPromise: Promise<void> | null = null;
let databaseConnectionActivityAt: number | null = null;

const WRITE_CHECKPOINT_BATCH_SIZE = 20;
const DATABASE_CONNECTION_IDLE_CHECK_MS = 15 * 60 * 1000;

// 检测是否为 Web 平台
const isWebPlatform = Platform.OS === 'web';

// 旧库的 UNIQUE(model, version) 对大小写、空白敏感；历史 JOIN 必须一组只产生一行。
// 有冲突的缺码记录保留空值，由业务入口要求核对，不能任意选择一个存货编码。
// Web 预览适配器以相同的版本键和冲突规则投影历史绑定。
// Keep the legacy first version in the binding row. Only additional versions live in
// the child table, so existing databases need no destructive conversion.
const extractPackageIdentitySql = (column: string) =>
  `CASE WHEN json_valid(${column}) THEN COALESCE(json_extract(${column}, '$[1]'), ${column}) ELSE ${column} END`;
const packageMatchColumn = (column: string) => column.replace(/[^.]+$/, 'match_$&');
const packageIdentitySql = (column: string) =>
  isWebPlatform ? extractPackageIdentitySql(column) : packageMatchColumn(column);
const PACKAGE_KEY_COLUMNS = {
  materials: ['package_key'],
  unpack_records: ['package_key', 'parent_package_key', 'root_package_key'],
  inbound_records: ['package_key'],
  inventory_check_records: ['package_key'],
  sales_return_records: ['package_key'],
};

const INVENTORY_BINDING_LOOKUP_SOURCE = `(
  SELECT scan_model, version, inventory_code, supplier FROM inventory_bindings
  UNION ALL
  SELECT b.scan_model, v.version, b.inventory_code, b.supplier
  FROM inventory_bindings b JOIN inventory_binding_versions v ON v.binding_id = b.id
)`;
const INVENTORY_BINDING_HISTORY_SOURCE = isWebPlatform ? 'inventory_bindings' : `(
  SELECT TRIM(scan_model) AS scan_model, COALESCE(TRIM(version), '') AS version,
    CASE WHEN COUNT(DISTINCT NULLIF(UPPER(TRIM(inventory_code)), '')) = 1
      THEN MIN(NULLIF(TRIM(inventory_code), '')) ELSE NULL END AS inventory_code,
    CASE WHEN COUNT(DISTINCT NULLIF(TRIM(supplier), '') COLLATE NOCASE) = 1
      THEN MIN(NULLIF(TRIM(supplier), '')) ELSE NULL END AS supplier
  FROM ${INVENTORY_BINDING_LOOKUP_SOURCE}
  GROUP BY TRIM(scan_model) COLLATE NOCASE, COALESCE(TRIM(version), '') COLLATE NOCASE
)`;

// Match SQLite's default TRIM/NOCASE semantics, including legacy padded keys.
// JS trim/toUpperCase would also fold characters that SQLite leaves distinct.
const trimHistoryBindingText = (value: string): string => {
  let start = 0;
  let end = value.length;
  while (value[start] === ' ') start += 1;
  while (end > start && value[end - 1] === ' ') end -= 1;
  return value.slice(start, end);
};
const getHistoryBindingKey = (model: string, version?: string | null): string => {
  const normalize = (value: string) => trimHistoryBindingText(value)
    .replace(/[A-Z]/g, character => character.toLowerCase());
  return JSON.stringify([normalize(model), normalize(version ?? '')]);
};
const HISTORY_BINDING_LOOKUP_BATCH_SIZE = 100;

// 数据版本
const CURRENT_DATA_VERSION = 12;

// 未指定操作符的历史条件继续使用“包含”。
export interface MatchCondition {
  fieldIndex: number; // 字段位置（从0开始）
  keyword: string; // 匹配关键字（字段值包含此关键字即匹配）
  operator?: ConditionOperator;
  group?: RuleConditionGroup;
}

export class QRCodeRuleConflictError extends Error {
  readonly ruleNames: string[];

  constructor(ruleNames: string[]) {
    const uniqueNames = Array.from(new Set(ruleNames.filter(Boolean)));
    super(`二维码同时匹配多个解析规则：${uniqueNames.join('、')}。请补充识别条件或字段前缀`);
    this.name = 'QRCodeRuleConflictError';
    this.ruleNames = uniqueNames;
  }
}

export type FieldPrefixes = Record<string, string>;

// 二维码解析规则接口
export interface QRCodeRule {
  id: string;
  name: string; // 厂家/规则名称，如"极海半导体"
  description: string; // 规则描述
  // 仅控制“解析规则”列表的展示顺序，绝不参与扫码规则匹配优先级。
  displayOrder?: number;
  // Presentation-only organization, independent from supplier and scan matching.
  folderId?: string;
  separator: string; // 分隔符，如 "/"、","、"*"等
  terminator?: string; // 整条扫码内容的可选结束符，只移除末尾完整匹配的一次
  fieldOrder: string[]; // 标准字段或 ignore:N；旧 custom:字段ID 在读取/恢复时自动转换
  customFieldIds?: string[]; // 关联的自定义字段ID列表（已弃用，保留兼容性）
  fieldPrefixes?: FieldPrefixes; // 字段前缀配置，key 与 fieldOrder 保持一致
  isActive: boolean; // 是否启用
  supplierName?: string; // 供应商名称（可选）
  supplierId?: string; // 显式关联供应商名录；旧 supplierName 仅保留为备注，不自动升级关联。
  matchConditions?: MatchCondition[]; // 识别条件（可选，用于区分相同分隔符和字段数的规则）
  packagingFields?: string[]; // 空数组表示关闭组合包装识别
  conditionMode?: RuleConditionMode; // 缺失时保持历史“全部满足”；混合模式为全部组 AND 任意组。
  created_at: string;
  updated_at: string;
}

export interface QRCodeRuleFolder {
  id: string;
  name: string;
  displayOrder?: number;
  created_at: string;
  updated_at: string;
}

export const getQRCodeRuleSegmentCount = (
  rule: Pick<QRCodeRule, 'fieldOrder' | 'customFieldIds'>
): number => {
  const fields = rule.fieldOrder || [];
  // 旧备份可能仍把占位段保留在 customFieldIds 中；结构比较时也必须计入。
  const legacyOnlyCount = (rule.customFieldIds || []).filter((id) => !fields.includes(`custom:${id}`)).length;
  return fields.length + legacyOnlyCount;
};

// 字段定义（用于显示）
export const FIELD_LABELS: Record<string, string> = {
  model: '型号',
  batch: '批次',
  package: '封装',
  version: '版本号',
  quantity: '数量',
  productionDate: '生产日期',
  traceNo: '追踪码',
  sourceNo: '箱号',
};

// 固定字段顺序（极海半导体标准格式：型号/批次/封装/版本/数量/生产日期/追踪码/箱号）
// 这个顺序是固定的，无论用户用什么分隔符，都会按这个顺序提取值
export const STANDARD_FIELD_ORDER = [
  'model', // 0: 型号
  'batch', // 1: 批次
  'package', // 2: 封装
  'version', // 3: 版本号
  'quantity', // 4: 数量
  'productionDate', // 5: 生产日期
  'traceNo', // 6: 追踪码
  'sourceNo', // 7: 箱号
];

// 可用字段列表
export const AVAILABLE_FIELDS = [
  'model',
  'batch',
  'package',
  'version',
  'quantity',
  'productionDate',
  'traceNo',
  'sourceNo',
];

// Only validates old configuration JSON; no global placeholder definitions are stored.
interface LegacyCustomField {
  id: string;
  name: string; // 字段名称（显示名称）
  type: 'text' | 'select'; // 旧配置中的字段类型
  required: boolean; // 是否必填
  options?: string[]; // 选择类型的选项
  sortOrder: number; // 排序顺序
  created_at: string;
  updated_at: string;
}

// 物料记录接口（完整版，包含极海半导体所有字段）
export interface MaterialRecord {
  id: string;
  order_no: string;
  customer_name: string;
  operation_type: 'inbound' | 'outbound' | 'inventory' | 'sales_return';
  rule_id?: string; // 使用的规则ID
  rule_name?: string; // 使用的规则名称
  // 核心字段
  model: string; // 型号
  batch: string; // 批次
  quantity: number; // 未拆包时为原始数量，拆包后为累计发货数量（数据库是 INTEGER）
  // 扩展字段
  package: string; // 封装
  version: string; // 版本号
  productionDate: string; // 生产日期年周
  traceNo: string; // 追踪码
  sourceNo: string; // 箱号
  package_key?: string;
  // 系统字段
  scanned_at: string;
  raw_content: string;
  separator?: string; // 扫码时使用的分隔符（用于显示拆分结果）
  // 自定义字段
  customFields?: Record<string, string>; // 自定义字段值，key为字段ID
  // 拆包相关
  isUnpacked?: boolean; // 是否已拆包
  unpackCount?: number; // 拆包次数
  original_quantity?: string; // 原始数量（第一次拆包时记录）
  remaining_quantity?: string; // 剩余数量（用于下次扫码拆包）
  // 出库订单对应的仓库信息
  warehouse_id?: string; // 仓库ID
  warehouse_name?: string; // 仓库名称（冗余存储）
  inventory_code?: string; // 存货编码
  erp_account_key?: string;
  user_notes?: string; // 销售退货的可选补充备注，自动来源说明独立保留。
}

// SQLite stores JSON and boolean columns as scalar values. Keep that boundary
// separate from the hydrated records used by screens and business operations.
type MaterialRecordRow = Omit<MaterialRecord, 'customFields' | 'isUnpacked'> & {
  customFields: string | null;
  isUnpacked: number | boolean | null;
};
type WarehouseRow = Omit<Warehouse, 'is_default'> & { is_default: number | null };
type InboundRecordRow = Omit<InboundRecord, 'customFields'> & {
  customFields: string | null;
  raw_content?: string | null;
};
type InventoryCheckRecordRow = Omit<InventoryCheckRecord, 'customFields'> & {
  customFields: string | null;
};

export interface OutboundExportRow {
  order_no: string;
  customer_name: string;
  warehouse_name: string;
  inventory_code: string;
  model: string;
  batch: string;
  quantity: number;
  package: string;
  version: string;
  productionDate: string;
  traceNo: string;
  sourceNo: string;
  scanned_at: string;
}

// 订单接口
export interface Order {
  id: string;
  order_no: string;
  customer_name: string;
  created_at: string;
  // 出库订单对应的仓库信息
  warehouse_id?: string; // 仓库ID
  warehouse_name?: string; // 仓库名称（冗余存储，方便显示）
  operation_type?: 'outbound' | 'sales_return';
  traceMatches?: OrderTraceMatch[];
}

interface OrderTraceMatch {
  materialId: string;
  traceNo: string;
  model?: string | null;
  batch?: string | null;
}

export type SalesReturnSourceKind = 'trace_matched' | 'trace_unknown' | 'batch';
export interface SalesReturnRecord extends Omit<MaterialRecord, 'operation_type'> {
  operation_type: 'sales_return';
  inventory_code: string;
  warehouse_id: string;
  source_kind: SalesReturnSourceKind;
  source_material_ids: string[];
  notes: string;
  returned_at: string;
}

export interface MaterialRemarkDTO {
  id: string;
  pair_id: string;
  order_no: string;
  notes: string;
  unpacked_at: string;
  new_quantity: string;
  new_traceNo: string;
}

export type RecentDocumentType = 'outbound' | 'inbound' | 'inventory';

export interface RecentDocumentSummary {
  erp_account_key?: string;
  type: RecentDocumentType;
  document_no: string;
  warehouse_id?: string;
  warehouse_name?: string;
  subject?: string;
  created_at: string;
}

// 仓库档案

// 仓库接口
export interface Warehouse {
  id: string;
  name: string; // 仓库名称
  description?: string; // 仓库描述
  is_default?: boolean; // 是否默认仓库
  sort_order?: number; // 排序值，越小越靠前
  created_at?: string; // 创建时间
}

// 物料管理接口（型号-存货编码绑定）
export interface InventoryBinding {
  id: string;
  scan_model: string; // 扫描型号
  version?: string; // 版本号（可选）
  versions?: string[]; // 完整匹配其中任意一个；空列表沿用不区分版本的绑定。
  inventory_code: string; // 存货编码
  supplier?: string; // 供应商
  description?: string; // 描述备注
  created_at: string;
}

export interface InventoryBindingPageResult {
  items: InventoryBinding[];
  total: number;
  page: number;
  pageSize: number;
}

export interface InventorySupplier {
  id: string;
  name: string;
  binding_count: number;
  rule_count?: number;
  created_at: string;
}

export interface InventoryBindingImportResult {
  inserted: number;
  updated: number;
  unchanged: number;
  conflicts: string[];
}

// 入库记录接口
export type InboundCompletionStatus = 'partial' | 'complete';

export interface InboundRecord {
  scanned_at?: string | null;
  completion_status?: InboundCompletionStatus;
  id: string;
  inbound_no: string; // 入库单号（RK+日期+序号）
  warehouse_id: string; // 仓库ID
  warehouse_name: string; // 仓库名称（冗余存储）
  inventory_code: string; // 存货编码
  scan_model: string; // 扫描型号
  batch: string; // 批次
  quantity: number; // 数量（数值类型，便于Excel求和）
  in_date: string; // 入库日期
  notes?: string; // 备注
  rawContent?: string; // 原始二维码内容（新增）
  rule_id?: string; // 实际命中的解析规则 ID
  rule_name?: string; // 实际命中的解析规则名称（便于历史展示）
  created_at: string;
  // 扩展字段
  package?: string; // 封装
  version?: string; // 版本号
  productionDate?: string; // 生产日期
  traceNo?: string; // 追踪码
  sourceNo?: string; // 箱号
  package_key?: string | null;
  customFields?: Record<string, string>; // 自定义字段
  sync_status?: DocumentSyncStatus;
  sync_file_name?: string;
  synced_at?: string;
  sync_message?: string;
  erp_account_key?: string;
}

export type DocumentSyncStatus = 'pending' | 'success' | 'failed';

export interface InboundDocumentSummary {
  erp_account_key?: string;
  erp_account_keys?: string;
  completion_status?: InboundCompletionStatus;
  inbound_no: string;
  warehouse_id: string;
  warehouse_name: string;
  in_date: string;
  created_at: string;
  record_count: number;
  model_count: number;
  total_quantity: number;
  sync_status: DocumentSyncStatus;
  sync_file_name?: string;
  synced_at?: string;
  sync_message?: string;
}

export interface InboundExportSummaryRow {
  warehouse_name: string;
  inventory_code: string;
  scan_model: string;
  version: string;
  package: string;
  total_quantity: number;
  in_date: string;
}

// 盘点记录接口
export interface InventoryCheckRecord {
  scanned_at?: string | null;
  id: string;
  check_no: string; // 盘点单号（PD+日期+序号）
  warehouse_id: string; // 仓库ID
  warehouse_name: string; // 仓库名称（冗余存储）
  inventory_code: string; // 存货编码
  scan_model: string; // 扫描型号
  batch: string; // 批次
  quantity: number; // 数量（数值类型）
  check_type: 'whole' | 'partial'; // 旧数据兼容字段；新版统一写入 whole
  actual_quantity?: number; // 实盘数量；默认等于标签数量，可按明细修正
  check_date: string; // 盘点日期
  notes?: string; // 备注
  rule_id?: string; // 实际命中的解析规则 ID
  rule_name?: string; // 实际命中的解析规则名称（便于历史展示）
  created_at: string;
  // 扩展字段
  package?: string; // 封装
  version?: string; // 版本号
  productionDate?: string; // 生产日期
  traceNo?: string; // 追踪码
  sourceNo?: string; // 箱号
  package_key?: string | null;
  customFields?: Record<string, string>; // 自定义字段
  sync_status?: DocumentSyncStatus;
  sync_file_name?: string;
  synced_at?: string;
  sync_message?: string;
  erp_account_key?: string;
  erp_account_name?: string;
  erp_quantity?: number | null;
}

export interface InventoryCheckDocumentSummary {
  check_no: string;
  warehouse_id: string;
  warehouse_name: string;
  check_date: string;
  created_at: string;
  record_count: number;
  model_count: number;
  total_quantity: number;
  whole_count: number;
  partial_count: number;
  sync_status: DocumentSyncStatus;
  sync_file_name?: string;
  synced_at?: string;
  sync_message?: string;
  erp_account_key?: string;
  erp_account_name?: string;
}

export interface InventoryCheckExportSummaryRow {
  warehouse_name: string;
  inventory_code: string;
  scan_model: string;
  version: string;
  package: string;
  total_quantity: number;
  check_date: string;
}

const normalizeDocumentSyncStatus = (value?: string | null): DocumentSyncStatus => {
  if (value === 'success' || value === 'failed') {
    return value;
  }
  return 'pending';
};

// ============== 拆包记录相关接口 ==============

// 拆包记录接口
export interface UnpackRecord {
  id: string;
  // 关联原物料
  original_material_id: string;
  // 物料信息（冗余存储，方便查询）
  order_no: string;
  customer_name: string;
  model: string;
  batch: string;
  package: string;
  version: string;
  // 拆包作业使用的仓库信息
  warehouse_id?: string;
  warehouse_name?: string;
  // ERP 存货编码
  inventory_code?: string;
  // 由物料绑定查询补充，不在拆包记录表中重复存储
  supplier?: string;
  // 数量信息
  original_quantity: string; // 原数量（拆包前的总数）
  new_quantity: string; // 当前标签数量
  // 溯源信息
  productionDate: string;
  traceNo: string; // 原追踪码
  new_traceNo: string; // 新追踪码（拆包生成）
  sourceNo: string; // 拆包前箱号
  new_sourceNo?: string | null;
  package_key?: string | null;
  parent_package_key?: string | null;
  root_package_key?: string | null;
  package_supplier?: string | null;
  source_qr?: string | null;
  qr_field_count?: 6 | 7 | 8 | 10 | null;
  inventory_name?: string | null;
  specification?: string | null;
  // 标签类型：shipped=发货标签（拆出的部分），remaining=剩余标签（剩余的部分）
  label_type: 'shipped' | 'remaining';
  // 关联ID：发货标签和剩余标签是一对，通过这个字段关联
  pair_id: string;
  // 状态
  status: 'pending' | 'printed'; // pending(待打印) / printed(已打印)
  // 备注
  notes: string;
  // 操作信息
  unpacked_at: string; // 拆包时间
  printed_at: string | null; // 打印时间
  created_at: string;
  updated_at: string;
}

export type UnpackPrintTaskStatus = 'pending' | 'submitting' | 'submitted' | 'skipped' | 'failed';

export interface UnpackPrintTask {
  pair_id: string;
  order_no: string;
  warehouse_id: string;
  warehouse_name: string;
  shipment_record_id: string;
  remainder_record_id: string;
  status: UnpackPrintTaskStatus;
  attempt_count: number;
  last_error?: string;
  last_message?: string;
  submitted_at?: string;
  // Display-only details read from the original pair, never duplicated in SQL.
  model?: string;
  shipped_traceNo?: string;
  remainder_traceNo?: string;
  shipped_sourceNo?: string;
  remainder_sourceNo?: string;
  shipped_quantity?: string;
  remaining_quantity?: string;
  created_at: string;
  updated_at: string;
}

// 备份数据接口
export interface BackupData {
  version: number;
  timestamp: string;
  backupTime?: string;
  // 只包含配置数据，不包含业务数据
  rules: QRCodeRule[];
  ruleFolders?: QRCodeRuleFolder[];
  customFields: LegacyCustomField[]; // Empty on export; accepted only for legacy JSON compatibility.
  warehouses: Warehouse[];
  outboundOrderRule?: OutboundOrderRuleConfig;
  outboundWarehouseOrderRules?: OutboundWarehouseSampleRuleMap;
  soundEnabled?: boolean;
  syncConfig?: SyncConfig | null;
  stats?: {
    rules: number;
    customFields: number;
    warehouses: number;
    hasOutboundOrderRule?: boolean;
    outboundWarehouseOrderRules?: number;
    hasSoundSetting?: boolean;
    hasSyncConfig?: boolean;
  };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const isStringRecord = (value: unknown): value is Record<string, string> => {
  return isPlainObject(value) && Object.values(value).every((item) => typeof item === 'string');
};

const isStringArray = (value: unknown): value is string[] => {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
};

const isOptionalStringLike = (value: unknown): value is string | null | undefined => {
  return value === undefined || value === null || typeof value === 'string';
};

const getBackupSortOrder = (value: Record<string, unknown>): number | null => {
  const sortOrder = value.sortOrder;
  if (typeof sortOrder === 'number' && Number.isInteger(sortOrder)) {
    return sortOrder;
  }
  if (typeof sortOrder === 'string') {
    const parsedSortOrder = Number(sortOrder);
    if (Number.isInteger(parsedSortOrder)) {
      return parsedSortOrder;
    }
  }

  const legacySortOrder = value.sort_order;
  if (typeof legacySortOrder === 'number' && Number.isInteger(legacySortOrder)) {
    return legacySortOrder;
  }
  if (typeof legacySortOrder === 'string') {
    const parsedLegacySortOrder = Number(legacySortOrder);
    if (Number.isInteger(parsedLegacySortOrder)) {
      return parsedLegacySortOrder;
    }
  }

  return null;
};

const isSyncConfigShape = (value: unknown): value is SyncConfig => {
  return (
    isPlainObject(value) &&
    typeof value.ip === 'string' &&
    typeof value.port === 'string' &&
    (value.pairingKey === undefined || typeof value.pairingKey === 'string')
  );
};

const isMatchConditionShape = (value: unknown): value is MatchCondition => {
  return (
    isPlainObject(value) &&
    typeof value.fieldIndex === 'number' &&
    Number.isInteger(value.fieldIndex) &&
    typeof value.keyword === 'string' &&
    (value.operator === undefined || isConditionOperator(value.operator)) &&
    (value.group === undefined || isRuleConditionGroup(value.group))
  );
};

const isQRCodeRuleShape = (value: unknown): value is QRCodeRule => {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.description === 'string' &&
    typeof value.separator === 'string' &&
    (value.displayOrder === undefined ||
      (typeof value.displayOrder === 'number' &&
        Number.isSafeInteger(value.displayOrder) &&
        value.displayOrder > 0)) &&
    (value.terminator === undefined || (typeof value.terminator === 'string' &&
      value.terminator.length <= 64 && !value.terminator.includes('\0'))) &&
    isStringArray(value.fieldOrder) &&
    typeof value.isActive === 'boolean' &&
    typeof value.created_at === 'string' &&
    typeof value.updated_at === 'string' &&
    (value.customFieldIds === undefined || isStringArray(value.customFieldIds)) &&
    (value.fieldPrefixes === undefined || isStringRecord(value.fieldPrefixes)) &&
    (value.supplierName === undefined || typeof value.supplierName === 'string') &&
    (value.supplierId === undefined || typeof value.supplierId === 'string') &&
    (value.folderId === undefined || typeof value.folderId === 'string') &&
    (value.conditionMode === undefined || isRuleConditionMode(value.conditionMode)) &&
    (value.matchConditions === undefined ||
      (Array.isArray(value.matchConditions) &&
        value.matchConditions.every((item) => isMatchConditionShape(item))))
  );
};

const isRuleFolderShape = (value: unknown): value is QRCodeRuleFolder =>
  isPlainObject(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
  typeof value.created_at === 'string' && typeof value.updated_at === 'string' &&
  (value.displayOrder === undefined || (typeof value.displayOrder === 'number' &&
    Number.isSafeInteger(value.displayOrder) && value.displayOrder > 0));

const isLegacyCustomFieldShape = (value: unknown): value is LegacyCustomField => {
  if (!isPlainObject(value)) {
    return false;
  }

  const sortOrder = getBackupSortOrder(value);
  return (
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    (value.type === 'text' || value.type === 'select') &&
    typeof value.required === 'boolean' &&
    sortOrder !== null &&
    typeof value.created_at === 'string' &&
    typeof value.updated_at === 'string' &&
    (value.options === undefined || value.options === null || isStringArray(value.options))
  );
};

const isWarehouseShape = (value: unknown): value is Warehouse => {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    isOptionalStringLike(value.description) &&
    (value.is_default === undefined || typeof value.is_default === 'boolean') &&
    ((value.sort_order === undefined && value.sortOrder === undefined) ||
      getBackupSortOrder(value) !== null) &&
    isOptionalStringLike(value.created_at)
  );
};

const isOutboundWarehouseOrderRulesShape = (
  value: unknown
): value is OutboundWarehouseSampleRuleMap => {
  return (
    isPlainObject(value) &&
    Object.entries(value).every(
      ([warehouseId, rule]) =>
        typeof warehouseId === 'string' && isOutboundOrderRuleConfig(rule)
    )
  );
};

const isBackupStatsShape = (
  value: unknown
): value is NonNullable<BackupData['stats']> => {
  return (
    isPlainObject(value) &&
    typeof value.rules === 'number' &&
    typeof value.customFields === 'number' &&
    typeof value.warehouses === 'number' &&
    (value.hasOutboundOrderRule === undefined ||
      typeof value.hasOutboundOrderRule === 'boolean') &&
    (value.outboundWarehouseOrderRules === undefined ||
      typeof value.outboundWarehouseOrderRules === 'number') &&
    (value.hasSoundSetting === undefined || typeof value.hasSoundSetting === 'boolean') &&
    (value.hasSyncConfig === undefined || typeof value.hasSyncConfig === 'boolean')
  );
};

export const isBackupDataShape = (value: unknown): value is BackupData => {
  return (
    isPlainObject(value) &&
    typeof value.version === 'number' &&
    typeof value.timestamp === 'string' &&
    (value.backupTime === undefined || typeof value.backupTime === 'string') &&
    Array.isArray(value.rules) &&
    value.rules.every((item) => isQRCodeRuleShape(item)) &&
    (value.ruleFolders === undefined || (Array.isArray(value.ruleFolders) && value.ruleFolders.every(isRuleFolderShape))) &&
    Array.isArray(value.customFields) &&
    value.customFields.every((item) => isLegacyCustomFieldShape(item)) &&
    Array.isArray(value.warehouses) &&
    value.warehouses.every((item) => isWarehouseShape(item)) &&
    (value.outboundOrderRule === undefined ||
      isOutboundOrderRuleConfig(value.outboundOrderRule)) &&
    (value.outboundWarehouseOrderRules === undefined ||
      isOutboundWarehouseOrderRulesShape(value.outboundWarehouseOrderRules)) &&
    (value.soundEnabled === undefined || typeof value.soundEnabled === 'boolean') &&
    (value.syncConfig === undefined ||
      value.syncConfig === null ||
      isSyncConfigShape(value.syncConfig)) &&
    (value.stats === undefined || isBackupStatsShape(value.stats))
  );
};

// 生成唯一ID
export const generateId = (): string => {
  idCounter = (idCounter + 1) % Number.MAX_SAFE_INTEGER;
  const timestamp = Date.now().toString(36);
  const counter = idCounter.toString(36).padStart(4, '0');
  const performancePart =
    typeof globalThis.performance?.now === 'function'
      ? Math.floor(globalThis.performance.now() * 1000).toString(36)
      : '';
  const randomPart = Math.random().toString(36).slice(2, 12);
  return `${timestamp}${counter}${performancePart}${randomPart}`;
};

export const generateInternalLabelPackageId = (): string =>
  (globalThis.crypto?.randomUUID?.().replace(/-/g, '') || generateId()).toUpperCase().slice(0, 32);

const parseStoredDateTimeToMillis = (value?: string | null): number => {
  if (!value) return 0;

  const normalizedValue = normalizeStoredDateTimeString(value) || value;
  const localMatch = normalizedValue.match(
    /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{1,2}))?$/
  );
  if (localMatch) {
    const [, year, month, day, hours = '0', minutes = '0'] = localMatch;
    return new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hours),
      Number(minutes)
    ).getTime();
  }

  const fallback = new Date(normalizedValue).getTime();
  return Number.isNaN(fallback) ? 0 : fallback;
};

type RuleRecordRow = {
  id: string;
  name: string;
  description?: string | null;
  separator: string;
  model_index: number | string;
  batch_index: number | string;
  quantity_index: number | string;
  trace_no_index?: number | string | null;
  package_index?: number | string | null;
  version_index?: number | string | null;
  production_date_index?: number | string | null;
  source_no_index?: number | string | null;
  field_order?: string | null;
  custom_field_ids?: string | null;
  field_prefixes?: string | null;
  terminator?: string | null;
  display_order?: number | string | null;
  folder_id?: string | null;
  is_active: number | boolean;
  supplier_name?: string | null;
  supplier_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  match_conditions?: string | null;
  condition_mode?: string | null;
  packaging_fields?: string | null;
};

const getRuleDisplayOrder = (value: unknown): number | undefined => {
  const numericValue = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(numericValue) && numericValue > 0
    ? numericValue
    : undefined;
};

const normalizeRuleRecord = (record: RuleRecordRow): QRCodeRule => {
  const legacyOrder = safeJsonParseNullable<string[]>(record.field_order ?? null, 'database.safeJsonParseNullable') || [];
  const legacyIds = safeJsonParseNullable<string[]>(record.custom_field_ids ?? null, 'database.safeJsonParseNullable') || [];
  const rawFieldPrefixes = safeJsonParseNullable<FieldPrefixes>(record.field_prefixes ?? null, 'database.safeJsonParseNullable') || {};
  const migrated = migrateLegacyRuleFields({ fieldOrder: legacyOrder, customFieldIds: legacyIds, fieldPrefixes: rawFieldPrefixes });
  const { fieldOrder, customFieldIds } = migrated;
  const fieldPrefixes = fieldOrder.reduce<FieldPrefixes>((acc, fieldName) => {
    const prefix = migrated.fieldPrefixes[fieldName];
    if (typeof prefix === 'string') {
      acc[fieldName] = prefix;
    }
    return acc;
  }, {});
  let rawMatchConditions: unknown = [];
  try {
    if (record.match_conditions != null && record.match_conditions !== '') {
      rawMatchConditions = JSON.parse(record.match_conditions);
    }
  } catch {
    throw new Error(`解析规则“${record.name}”的识别条件损坏，请重新配置`);
  }
  if (!Array.isArray(rawMatchConditions) || !rawMatchConditions.every(isMatchConditionShape)) {
    throw new Error(`解析规则“${record.name}”的识别条件配置无效`);
  }
  const conditionMode = record.condition_mode === undefined ? 'all' : record.condition_mode;
  if (!isRuleConditionMode(conditionMode)) throw new Error(`解析规则“${record.name}”的识别条件逻辑无效`);
  const matchConditions: MatchCondition[] = rawMatchConditions.map(condition => ({
    fieldIndex: condition.fieldIndex,
    keyword: condition.keyword.trim(),
    ...(condition.operator === undefined ? {} : { operator: condition.operator }),
    ...(condition.group === undefined ? {} : { group: condition.group }),
  }));
  if (matchConditions.some(condition => !condition.keyword || condition.fieldIndex < 0 ||
      condition.fieldIndex >= fieldOrder.length)) {
    throw new Error(`解析规则“${record.name}”的识别条件位置或关键字无效`);
  }

  return {
    id: record.id,
    name: record.name,
    description: record.description || '',
    displayOrder: getRuleDisplayOrder(record.display_order),
    ...(record.folder_id ? { folderId: record.folder_id } : {}),
    separator: record.separator,
    terminator: record.terminator || '',
    fieldOrder,
    customFieldIds,
    fieldPrefixes,
    isActive: record.is_active === 1,
    supplierName: record.supplier_name || undefined,
    supplierId: record.supplier_id || undefined,
    matchConditions,
    ...(record.packaging_fields ? { packagingFields: JSON.parse(record.packaging_fields) } : {}),
    ...(conditionMode === 'all' ? {} : { conditionMode }),
    created_at: record.created_at || '',
    updated_at: record.updated_at || record.created_at || '',
  };
};

const compareRulesByLegacyPresentation = (a: QRCodeRule, b: QRCodeRule): number => {
  const updatedDiff =
    parseStoredDateTimeToMillis(b.updated_at) - parseStoredDateTimeToMillis(a.updated_at);
  if (updatedDiff !== 0) return updatedDiff;

  const createdDiff =
    parseStoredDateTimeToMillis(b.created_at) - parseStoredDateTimeToMillis(a.created_at);
  if (createdDiff !== 0) return createdDiff;

  return a.name.localeCompare(b.name, 'zh-CN');
};

const sortRulesForDisplay = (rules: QRCodeRule[]): QRCodeRule[] => {
  return rules.slice().sort((a, b) => {
    const aOrder = getRuleDisplayOrder(a.displayOrder);
    const bOrder = getRuleDisplayOrder(b.displayOrder);
    if (aOrder !== undefined && bOrder !== undefined && aOrder !== bOrder) {
      return aOrder - bOrder;
    }
    if (aOrder !== undefined && bOrder === undefined) return -1;
    if (aOrder === undefined && bOrder !== undefined) return 1;
    return compareRulesByLegacyPresentation(a, b);
  });
};

type WalCheckpointResult = {
  busy?: number;
  log?: number;
  checkpointed?: number;
};

const waitForDatabaseRetry = (delayMs: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, delayMs));

const isPermanentSqlErrorMessage = (normalizedMessage: string): boolean =>
  normalizedMessage.includes('constraint') ||
  normalizedMessage.includes('syntax error') ||
  normalizedMessage.includes('no such table') ||
  normalizedMessage.includes('no such column') ||
  normalizedMessage.includes('datatype mismatch') ||
  normalizedMessage.includes('database disk image is malformed') ||
  normalizedMessage.includes('file is not a database') ||
  normalizedMessage.includes('sqlite_corrupt') || normalizedMessage.includes('sqlite_notadb');

const isClosedDatabaseError = (message: string): boolean =>
  message.includes('closed resource') || message.includes('database is closed') ||
  message.includes('database is not open') ||
  // MED-2 fix: useDatabaseOnQueue throws this when databaseNeedsClose is true after a
  // failed ROLLBACK. Including it here makes isTransientDatabaseOperationError return true
  // so the caller's retry loop triggers a reconnect rather than surfacing the raw message.
  message.includes('数据库连接未就绪');

const isSqliteLockMessage = (message: string): boolean =>
  message.includes('database is locked') || message.includes('database locked') ||
  message.includes('database table is locked') || message.includes('database is busy') ||
  message.includes('sqlite_busy') || message.includes('sqlite_locked');

const isTransientDatabaseOperationError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error || '');
  const normalizedMessage = message.toLowerCase();

  if (isPermanentSqlErrorMessage(normalizedMessage)) {
    return false;
  }

  return (
    normalizedMessage.includes('nativedatabase.') ||
    normalizedMessage.includes('nativestatement.') ||
    normalizedMessage.includes('nativedatabase.execasync') ||
    normalizedMessage.includes('nativedatabase.getfirstasync') ||
    normalizedMessage.includes('nativedatabase.getallasync') ||
    normalizedMessage.includes('finalizeasync') ||
    isSqliteLockMessage(normalizedMessage) ||
    normalizedMessage.includes('sqlite_ioerr') ||
    normalizedMessage.includes('disk i/o error') ||
    normalizedMessage.includes('disk io error') ||
    normalizedMessage.includes('cannot start a transaction') ||
    isClosedDatabaseError(normalizedMessage) ||
    normalizedMessage.includes('数据库未初始化')
  );
};

const shouldRefreshDatabaseConnectionAfterError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error || '');
  const normalizedMessage = message.toLowerCase();
  // Expo also wraps ordinary SQLITE_BUSY/LOCKED responses in NativeStatement
  // errors. Contention can be retried on the existing connection.
  if (isPermanentSqlErrorMessage(normalizedMessage) || isSqliteLockMessage(normalizedMessage)) return false;

  return (
    normalizedMessage.includes('nativedatabase.') ||
    normalizedMessage.includes('nativestatement.') ||
    normalizedMessage.includes('finalizeasync') ||
    normalizedMessage.includes('sqlite_ioerr') ||
    normalizedMessage.includes('disk i/o error') ||
    normalizedMessage.includes('disk io error') ||
    isClosedDatabaseError(normalizedMessage) ||
    normalizedMessage.includes('数据库未初始化')
  );
};

const refreshDatabaseConnectionAfterTransientError = async (
  context: string,
  error: unknown,
  failedConnection: SQLite.SQLiteDatabase | null,
): Promise<void> => {
  if (isWebPlatform) return;

  // Another operation may already have recovered while this native call was pending.
  // Its late error must never close the replacement connection.
  if (failedConnection !== db && db !== null) return;

  // Initialization owns cleanup/retry for its connection. A migration's nested
  // transaction retry must not reopen and then wait for its own init promise.
  if (!shouldRefreshDatabaseConnectionAfterError(error)) return;

  if (databaseConnectionRefreshPromise) {
    await databaseConnectionRefreshPromise;
    return;
  }

  logger.warn(`[${context}] 检测到 SQLite native 连接异常，准备重开数据库连接:`, error);

  databaseConnectionRefreshPromise = runSerializedDatabaseOperation('refreshDatabaseConnection', async () => {
    if (db && db !== failedConnection) return;
    await closeActiveDatabase();
    await initializeDatabaseOnQueue();
  });

  try {
    await databaseConnectionRefreshPromise;
  } finally {
    databaseConnectionRefreshPromise = null;
  }
};

type DatabaseRetryHandler = (
  error: unknown,
  failedConnection: SQLite.SQLiteDatabase | null,
) => Promise<void>;

const runWithTransientDatabaseRetry = async <T>(
  context: string,
  task: () => Promise<T>,
  retryDelays = [120, 300, 700],
  onRetry?: DatabaseRetryHandler
): Promise<T> => {
  let lastError: unknown;

  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    const attemptedConnection = db;
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (!isTransientDatabaseOperationError(error) || attempt >= retryDelays.length) {
        throw error;
      }

      logger.warn(
        `[${context}] 数据库操作被占用，${retryDelays[attempt]}ms 后重试第 ${attempt + 2} 次:`,
        error
      );
      await onRetry?.(error, attemptedConnection);
      await waitForDatabaseRetry(retryDelays[attempt]);
    }
  }

  throw lastError;
};

const runDatabaseReadWithRetry = async <T>(
  context: string,
  task: () => Promise<T>
): Promise<T> => {
  await initDatabase();
  return runWithTransientDatabaseRetry(
    context,
    task,
    [80, 180, 400],
    (error, connection) => refreshDatabaseConnectionAfterTransientError(context, error, connection)
  );
};

const runSerializedDatabaseOperation = async <T>(
  context: string,
  task: () => Promise<T>
): Promise<T> => {
  const finishOtaOperation = beginOtaSensitiveOperation(context === 'checkpointDatabaseToDisk');
  const queuedAt = Date.now();
  const previousOperation = serializedDatabaseOperationQueue;
  let releaseCurrentOperation!: () => void;
  const currentOperation = new Promise<void>((resolve) => {
    releaseCurrentOperation = resolve;
  });

  serializedDatabaseOperationQueue = previousOperation
    .catch(() => undefined)
    .then(() => currentOperation);

  await previousOperation.catch(() => undefined);

  const startedAt = Date.now();
  try {
    // A task queued before a failed restore must not run after its draft
    // rollback stopped midway, even if the original SQLite handle is open.
    assertWorkDraftRecoveryReady();
    return await task();
  } finally {
    releaseCurrentOperation();
    finishOtaOperation();
    const waitMs = startedAt - queuedAt;
    const elapsedMs = Date.now() - startedAt;
    if (waitMs >= 1000 || elapsedMs >= 1000) {
      logger.warn(`[SQLite] ${context} queued ${waitMs}ms, ran ${elapsedMs}ms`);
    }
  }
};

const closeDatabase = async (database: SQLite.SQLiteDatabase): Promise<void> => {
  try {
    await database.closeAsync();
  } catch (error) {
    if (!isClosedDatabaseError(String(error).toLowerCase())) throw error;
  }
};

const closeActiveDatabase = async (): Promise<void> => {
  if (db) {
    databaseNeedsClose = true;
    await closeDatabase(db);
  }
  db = null;
  databaseNeedsClose = false;
  databaseConnectionActivityAt = null;
};

const useDatabaseOnQueue = async <T>(
  context: string,
  task: (database: SQLite.SQLiteDatabase) => Promise<T>
): Promise<T> => {
  if (isWebPlatform) return runSerializedDatabaseOperation(context, () => task(createMockDatabase()));
  await initDatabase();
  return runSerializedDatabaseOperation(context, async () => {
    // A restore or reconnect which began before this operation may have failed.
    if (!db || databaseNeedsClose) throw new Error('数据库连接未就绪，请重试');
    return task(db);
  });
};

// All app SQL runs through the same queue, so no unrelated statement can join this transaction.
const runDatabaseTransaction = async <T>(
  database: SQLite.SQLiteDatabase,
  context: string,
  task: (connection: SQLite.SQLiteDatabase) => Promise<T>,
): Promise<T> => {
  await database.execAsync('BEGIN IMMEDIATE TRANSACTION');
  try {
    const result = await task(database);
    await database.execAsync('COMMIT');
    return result;
  } catch (error) {
    try {
      await database.execAsync('ROLLBACK');
    } catch (rollbackError) {
      logger.error(`[${context}] 回滚失败:`, rollbackError);
      if (database === db) {
        try { await closeActiveDatabase(); }
        catch (closeError) {
          // Keep ownership of the handle; the next operation must close it before opening again.
          databaseNeedsClose = true;
          logger.error(`[${context}] 关闭事务连接失败:`, closeError);
        }
      }
      throw new Error('数据库写入结果待核对，请刷新记录后再操作', { cause: error });
    }
    throw error;
  }
};

const runExclusiveWriteTransaction = async <T>(
  database: SQLite.SQLiteDatabase,
  context: string,
  task: (transactionDatabase: SQLite.SQLiteDatabase) => Promise<T>,
  options?: {
    skipWhen: (activeDatabase: SQLite.SQLiteDatabase) => Promise<boolean>;
    skippedResult: T;
  }
): Promise<T> => {
  const restoreGeneration = databaseRestoreGeneration;
  await initDatabase();
  return runWithTransientDatabaseRetry(
    context,
    async () => {
      const write = async (activeDatabase: SQLite.SQLiteDatabase) => {
        if (restoreGeneration !== databaseRestoreGeneration) {
          throw new Error('数据库已恢复，请重新打开作业后再保存');
        }
        if (options && await options.skipWhen(activeDatabase)) return options.skippedResult;
        const result = await runDatabaseTransaction(activeDatabase, context, task);
        scheduleCheckpointAfterWrite();
        return result;
      };
      return isWebPlatform ? runSerializedDatabaseOperation(context, () => write(database)) :
        useDatabaseOnQueue(context, write);
    },
    [120, 300, 700, 1200],
    (error, connection) => refreshDatabaseConnectionAfterTransientError(context, error, connection)
  );
};

type OrderWarehouseInfo = {
  id: string;
  name: string;
};

const normalizeTraceNo = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = getTraceIdentity(value);
  return trimmed.length > 0 ? trimmed : null;
};

const assertUniqueTraceNosInBatch = (
  records: Array<{ traceNo?: string | null; warehouse_id?: string | null }>,
  context: string
) => {
  const seen = new Set<string>();

  for (const record of records) {
    const traceNo = normalizeTraceNo(record.traceNo);
    if (!traceNo) {
      continue;
    }

    if (seen.has(traceNo)) {
      throw new Error(`${context}存在重复追踪码：${traceNo}`);
    }

    seen.add(traceNo);
  }
};

type ExistingInboundRecordIdentity = {
  id: string;
  inbound_no: string;
  warehouse_id: string;
  inventory_code?: string | null;
  scan_model: string;
  version?: string | null;
  quantity: number;
  traceNo?: string | null;
  package_key?: string | null;
  batch?: string | null;
  productionDate?: string | null;
  erp_account_key?: string | null;
};

const normalizeComparableText = (value: unknown): string => String(value ?? '').trim();

const isEquivalentInboundRecord = (
  existing: ExistingInboundRecordIdentity,
  record: InboundRecordInsert
): boolean =>
  normalizeComparableText(existing.inbound_no) === normalizeComparableText(record.inbound_no) &&
  normalizeComparableText(existing.warehouse_id) === normalizeComparableText(record.warehouse_id) &&
  normalizeComparableText(existing.inventory_code).toLocaleLowerCase() ===
    normalizeComparableText(record.inventory_code).toLocaleLowerCase() &&
  normalizeComparableText(existing.scan_model).toLocaleLowerCase() ===
    normalizeComparableText(record.scan_model).toLocaleLowerCase() &&
  normalizeComparableText(existing.version).toLocaleLowerCase() ===
    normalizeComparableText(record.version).toLocaleLowerCase() &&
  Number(existing.quantity) === Number(record.quantity) &&
  normalizeComparableText(existing.batch) === normalizeComparableText(record.batch) &&
  normalizeComparableText(existing.productionDate) === normalizeComparableText(record.productionDate) &&
  normalizeComparableText(existing.erp_account_key) === normalizeComparableText(record.erp_account_key) &&
  normalizeComparableText(existing.package_key) === normalizeComparableText(record.package_key) &&
  normalizeComparableText(existing.traceNo) === normalizeComparableText(record.traceNo);

const findTraceNoConflict = async (
  database: SQLite.SQLiteDatabase,
  newTraceNo: string,
  materialId?: string
): Promise<string | null> => {
  const trimmedNewTraceNo = getTraceIdentity(newTraceNo);
  if (!trimmedNewTraceNo) return null;

  const existingMaterial = await database.getFirstAsync<{ id: string }>(
    `SELECT id FROM materials WHERE UPPER(TRIM(traceNo)) = ?${materialId ? ' AND id != ?' : ''} LIMIT 1`,
    materialId ? [trimmedNewTraceNo, materialId] : [trimmedNewTraceNo]
  );
  if (existingMaterial) {
    return `新追踪码已被其他物料使用：${trimmedNewTraceNo}`;
  }

  const existingUnpack = await database.getFirstAsync<{ pair_id: string }>(
    `SELECT pair_id FROM unpack_records WHERE UPPER(TRIM(new_traceNo)) = ?
      OR UPPER(TRIM(traceNo)) = ? LIMIT 1`,
    [trimmedNewTraceNo, trimmedNewTraceNo]
  );
  if (existingUnpack) {
    return `新追踪码已存在拆包记录：${trimmedNewTraceNo}`;
  }
  if (await database.getFirstAsync('SELECT id FROM sales_return_records WHERE UPPER(TRIM(traceNo)) = ? LIMIT 1',
    [trimmedNewTraceNo])) {
    return `新追踪码已存在销售退货记录：${trimmedNewTraceNo}`;
  }
  if (await database.getFirstAsync('SELECT source_trace FROM label_trace_reservations WHERE trace_identity = ? LIMIT 1',
    [trimmedNewTraceNo])) {
    return `新追溯码已被标签补打登记：${trimmedNewTraceNo}`;
  }
  return null;
};

const assertUnpackTraceNoAvailable = async (
  database: SQLite.SQLiteDatabase,
  newTraceNo: string,
  materialId: string
): Promise<void> => {
  const conflict = await findTraceNoConflict(database, newTraceNo, materialId);
  if (conflict) throw new Error(conflict);
};

const getBaseUnpackTraceNo = (traceNo?: string | null): string => {
  const trimmedTraceNo = traceNo?.trim() || '';
  return trimmedTraceNo.replace(/-\d+$/, '') || trimmedTraceNo;
};

const getNextUnpackTraceNoAfter = (traceNo?: string | null): string => {
  const trimmedTraceNo = traceNo?.trim() || '';
  const baseTraceNo = getBaseUnpackTraceNo(trimmedTraceNo);
  if (!baseTraceNo) {
    return '';
  }

  const match = trimmedTraceNo.match(/^(.+)-(\d+)$/);
  const currentIndex = match ? parseInt(match[2], 10) : 0;
  return `${baseTraceNo}-${currentIndex + 1}`;
};

type RemainderScan = {
  order_no: string;
  warehouse_id?: string;
  model: string;
  batch: string;
  inventory_code?: string;
  quantity?: string | number;
};

class UnpackTraceError extends Error {}

const readOutboundTrace = async (database: SQLite.SQLiteDatabase, trace: string) => {
  const labels = await database.getAllAsync<Pick<UnpackRecord, 'label_type' | 'new_quantity' | 'warehouse_id' |
    'original_material_id' | 'inventory_code' | 'traceNo' | 'new_traceNo' | 'pair_id'>>(
    `SELECT label_type, new_quantity, warehouse_id, original_material_id, inventory_code, traceNo, new_traceNo, pair_id
     FROM unpack_records WHERE UPPER(TRIM(traceNo)) = ? OR UPPER(TRIM(new_traceNo)) = ?`,
    [trace, trace]
  );
  const matches = await database.getAllAsync<MaterialRecordRow>(
    'SELECT * FROM materials WHERE UPPER(TRIM(traceNo)) = ?', [trace]
  );
  return { labels, matches };
};

// Supplier splits allocate their child traces globally. The parent keeps the
// remainder trace even after a different warehouse takes the physical package.
// On another split the consuming row changes trace, but its shipped row retains
// the input trace. Resolve both edges before accepting the scan or its write.
const checkRemainingUnpackTrace = async (
  database: SQLite.SQLiteDatabase,
  trace: string,
  scan: RemainderScan,
  history: Awaited<ReturnType<typeof readOutboundTrace>>,
  continuingParentId?: string,
): Promise<{ parent: MaterialRecordRow; warning?: string } | null> => {
  const { labels, matches } = history;
  const remainders = labels.filter(label => label.label_type === 'remaining' &&
    (getTraceIdentity(label.new_traceNo) || getTraceIdentity(label.traceNo)) === trace &&
    parseQuantity(label.new_quantity) !== null);
  // Pre-pair backups can contain just the split material and its balance.
  const candidates = remainders.length
    ? matches.filter(row => remainders.some(label => label.original_material_id === row.id))
    : matches.filter(row => !labels.length && row.isUnpacked && parseQuantity(row.remaining_quantity) !== null);
  if (!remainders.length && !candidates.length) return null;
  if (remainders.length > 1 || candidates.length > 1) {
    throw new UnpackTraceError('余料标签对应多次拆包，请核对追溯码');
  }
  const label = remainders[0];
  const parent = candidates[0] ?? await database.getFirstAsync<MaterialRecordRow>(
    'SELECT * FROM materials WHERE id = ?', [label.original_material_id]
  );
  if (!parent) throw new UnpackTraceError('余料标签缺少原拆包记录，请核对');
  const reject = (warning: string) => ({ parent, warning });
  const sameOrder = parent.order_no === scan.order_no && parent.warehouse_id === scan.warehouse_id;
  if (sameOrder && continuingParentId !== parent.id) return reject('本单已扫过此余料标签');
  const differs = (a?: string, b?: string) => !!a?.trim() && !!b?.trim() &&
    a.trim().toUpperCase() !== b.trim().toUpperCase();
  if (differs(parent.model, scan.model) || differs(parent.batch, scan.batch) ||
      differs(parent.inventory_code, scan.inventory_code) ||
      (label && differs(label.inventory_code, scan.inventory_code))) {
    return reject('余料标签与原拆包的物料或批次不一致，请核对');
  }
  const consumed = getTraceIdentity(parent.traceNo) !== trace ||
    matches.some(row => row.id !== parent.id) ||
    labels.some(row => row.label_type === 'shipped' && getTraceIdentity(row.traceNo) === trace &&
      row.pair_id !== label?.pair_id);
  if (consumed) {
    // A later, explicit return of this label can be sold again. Inherited
    // credits from the split source alone never revive a consumed remainder.
    const credits = await getReturnCreditsWithDatabase(database, trace,
      scan.inventory_code || parent.inventory_code || '', scan.warehouse_id);
    if (!continuingParentId && credits.some(({ record, available }) => available > 0 && getTraceIdentity(record.traceNo) === trace)) {
      return null;
    }
    return reject('此余料标签已出库或已再次拆包，请核对最新标签');
  }
  const remaining = parseQuantity(parent.remaining_quantity);
  if (!parent.isUnpacked || remaining === null || (label && parseQuantity(label.new_quantity) !== remaining)) {
    return reject('余料数量与原拆包记录不一致，请核对');
  }
  if (parseQuantity(scan.quantity) !== remaining) {
    return reject(`此余料应为 ${remaining} 件，请核对标签数量`);
  }
  return { parent };
};

const padDatePart = (value: string | number): string => String(value).padStart(2, '0');

const normalizeStoredDateTimeString = (value?: string | null): string | null => {
  if (!value) {
    return value ?? null;
  }

  const normalizedValue = value.trim();
  const match = normalizedValue.match(
    /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );

  if (!match) {
    return normalizedValue;
  }

  const [, year, month, day, hours, minutes, seconds] = match;
  const normalizedDate = `${year}/${padDatePart(month)}/${padDatePart(day)}`;

  if (hours === undefined || minutes === undefined) {
    return normalizedDate;
  }

  const normalizedTime = `${padDatePart(hours)}:${padDatePart(minutes)}`;
  return seconds !== undefined
    ? `${normalizedDate} ${normalizedTime}:${padDatePart(seconds)}`
    : `${normalizedDate} ${normalizedTime}`;
};

// Business code uses this facade. Only a task that owns the queue can use the native handle.
const queuedDatabase = new Proxy({}, {
  get(_target, property) {
    if (!SQL_METHOD_NAMES.has(String(property))) return undefined;
    return (...args: unknown[]) => {
      const restoreGeneration = databaseRestoreGeneration;
      return useDatabaseOnQueue(String(property), async (database) => {
        if ((property === 'runAsync' || property === 'execAsync') && restoreGeneration !== databaseRestoreGeneration) {
          throw new Error('数据库已恢复，请重新打开作业后再保存');
        }
        const method = Reflect.get(database, property);
        return Reflect.apply(method, database, args);
      });
    };
  },
}) as SQLite.SQLiteDatabase;

const getDb = (): SQLite.SQLiteDatabase => {
  if (isWebPlatform) {
    // Web 平台返回 mock 对象
    logger.log('[Web Platform] Using mock database');
    return createMockDatabase();
  }

  return queuedDatabase;
};

// 创建 mock 数据库（用于 Web 预览）
// 使用内存存储模拟数据库功能，尽可能模拟 SQLite 行为
const mockHistoryBinding = Symbol('historyBinding');
const mockShipmentRowId = Symbol('shipmentRowId');
type MockHistoryBinding = { inventory_code: string | null; supplier: string | null };
type MockRow = Record<string, unknown> & {
  [mockHistoryBinding]?: MockHistoryBinding;
  [mockShipmentRowId]?: number | null;
};
const mockTables: Record<string, MockRow[]> = {
  warehouses: [],
  orders: [],
  materials: [],
  inventory_bindings: [],
  inventory_binding_versions: [],
  inventory_suppliers: [],
  qr_code_rules: [],
  qr_rule_folders: [],
  inbound_records: [],
  inbound_documents: [],
  inventory_check_records: [],
  inventory_check_documents: [],
  unpack_records: [],
  unpack_print_tasks: [],
  label_trace_reservations: [],
  internal_label_packages: [],
  internal_label_print_jobs: [],
  sales_return_records: [],
  sales_return_allocations: [],
  system_config: [],
};

const orderMockShipmentRows = (rows: MockRow[], sql: string, tableName: string): MockRow[] => {
  const order = sql.match(/\bORDER BY\s+(?:(?:u\.)?(unpacked_at) DESC,\s*)?(?:[mu]\.)?rowid DESC\b/i);
  if (!order) return rows;
  // Filtering keeps insertion order, which is sufficient to reproduce rowid order.
  const ordered = [...rows].reverse();
  if (order[1]) ordered.sort((left, right) =>
    String(right.unpacked_at ?? '').localeCompare(String(left.unpacked_at ?? '')));
  if (!/\bm\.rowid AS shipment_rowid\b/i.test(sql)) return ordered;
  const materialRowIds = new Map(mockTables.materials.map(({ id }, index) => [id, index + 1]));
  return ordered.map(row => Object.defineProperty({ ...row }, mockShipmentRowId, {
    value: materialRowIds.get(tableName === 'unpack_records' ? row.original_material_id : row.id) ?? null,
  }));
};

const projectMockHistoryBindings = (rows: MockRow[], sql: string): MockRow[] => {
  if (!/LEFT JOIN inventory_bindings ib\b/i.test(sql) || rows.length === 0) return rows;

  const aliases = new Map<unknown, string[]>();
  for (const version of mockTables.inventory_binding_versions) {
    if (typeof version.version !== 'string') continue;
    const versions = aliases.get(version.binding_id) ?? [];
    versions.push(version.version);
    aliases.set(version.binding_id, versions);
  }

  const groups = new Map<string, { codes: string[]; suppliers: string[] }>();
  for (const binding of mockTables.inventory_bindings) {
    const model = String(binding.scan_model ?? '');
    for (const version of [String(binding.version ?? ''), ...(aliases.get(binding.id) ?? [])]) {
      const key = getHistoryBindingKey(model, version);
      const group = groups.get(key) ?? { codes: [], suppliers: [] };
      const code = trimHistoryBindingText(String(binding.inventory_code ?? ''));
      const supplier = trimHistoryBindingText(String(binding.supplier ?? ''));
      if (code) group.codes.push(code);
      if (supplier) group.suppliers.push(supplier);
      groups.set(key, group);
    }
  }
  const soleValue = (values: string[]): string | null =>
    values.length && new Set(values.map(value => getHistoryBindingKey(value))).size === 1
      ? [...values].sort()[0] : null;
  const resolved = new Map<string, MockHistoryBinding>();
  for (const [key, { codes, suppliers }] of groups) {
    resolved.set(key, { inventory_code: soleValue(codes), supplier: soleValue(suppliers) });
  }
  return rows.map(row => {
    const key = getHistoryBindingKey(String(row.model ?? row.scan_model ?? ''), String(row.version ?? ''));
    return Object.defineProperties({ ...row }, {
      [mockHistoryBinding]: { value: resolved.get(key) },
      [mockShipmentRowId]: { value: row[mockShipmentRowId] },
    });
  });
};

// 调试函数：打印所有表的状态
const debugDumpTables = () => {
  logger.log('[MockDB] ===== Database State Dump =====');
  Object.entries(mockTables).forEach(([tableName, rows]) => {
    logger.log(`[MockDB] Table: ${tableName} (${rows.length} rows)`);
    if (rows.length > 0) {
      logger.log(`[MockDB]   First row:`, rows[0]);
    }
  });
  logger.log('[MockDB] ===== End Dump =====');
};

// 全局暴露调试函数（在控制台可以调用）
if (typeof globalThis !== 'undefined') {
  (globalThis as typeof globalThis & { debugDumpTables?: typeof debugDumpTables }).debugDumpTables =
    debugDumpTables;
}

const normalizeSqlText = (value: string): string => value.replace(/\s+/g, ' ').trim();

const extractWhereClause = (sql: string): string | null => {
  const match = normalizeSqlText(sql).match(/\bWHERE (.+?)(?: GROUP BY\b| ORDER BY\b| LIMIT\b|$)/i);
  return match ? match[1].trim() : null;
};

const stripWrappingParentheses = (value: string): string => {
  let result = value.trim();
  while (result.startsWith('(') && result.endsWith(')')) {
    let depth = 0;
    let wrapsWholeExpression = true;
    for (let i = 0; i < result.length; i += 1) {
      const char = result[i];
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
      if (depth === 0 && i < result.length - 1) {
        wrapsWholeExpression = false;
        break;
      }
    }
    if (!wrapsWholeExpression) break;
    result = result.slice(1, -1).trim();
  }
  return result;
};

const splitSqlLogical = (value: string, operator: 'AND' | 'OR'): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const normalizedOperator = operator.toUpperCase();

  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      continue;
    }
    if (depth !== 0) {
      continue;
    }

    const segment = value.slice(i, i + normalizedOperator.length);
    const before = i === 0 ? ' ' : value[i - 1];
    const after = value[i + normalizedOperator.length] || ' ';
    if (
      segment.toUpperCase() === normalizedOperator &&
      /\s/.test(before) &&
      /\s/.test(after)
    ) {
      parts.push(value.slice(start, i).trim());
      start = i + normalizedOperator.length;
      i = start - 1;
    }
  }

  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
};

const getSqlExpressionFallback = (expression: string): unknown => {
  const fallbackMatch = expression.match(/,\s*('([^']*)'|"([^"]*)"|\d+)\s*\)?$/);
  if (!fallbackMatch) {
    return '';
  }
  return fallbackMatch[2] ?? fallbackMatch[3] ?? Number(fallbackMatch[1]);
};

const getMockColumnName = (expression: string): string | null => {
  let expr = stripWrappingParentheses(expression);
  const coalesceMatch = expr.match(/^COALESCE\(([^,]+),.+\)$/i);
  if (coalesceMatch) {
    expr = coalesceMatch[1].trim();
  }

  const nullIfMatch = expr.match(/^NULLIF\(([^,]+),.+\)$/i);
  if (nullIfMatch) {
    expr = nullIfMatch[1].trim();
  }

  const trimMatch = expr.match(/^TRIM\((.+)\)$/i);
  if (trimMatch) {
    expr = trimMatch[1].trim();
  }

  const castMatch = normalizeSqlText(expr).match(/^CAST\((.+?) AS .+\)$/i);
  if (castMatch) {
    expr = castMatch[1].trim();
  }

  const columnMatch = expr.match(/(?:\w+\.)?([a-z_]\w*)$/i);
  return columnMatch ? columnMatch[1] : null;
};

const getMockExpressionValue = (row: MockRow, expression: string): unknown => {
  const expr = stripWrappingParentheses(expression);
  if (/^m\.rowid$/i.test(expr)) return row[mockShipmentRowId] ?? null;
  const binding = row[mockHistoryBinding];
  const joinedCode = expr.match(/^COALESCE\(NULLIF\(TRIM\((?:\w+\.)?inventory_code\),\s*''\),\s*ib\.inventory_code(,\s*'')?\)$/i);
  if (joinedCode) {
    return trimHistoryBindingText(String(row.inventory_code ?? '')) || binding?.inventory_code || (joinedCode[1] ? '' : null);
  }
  if (/^NULLIF\(TRIM\(ib\.supplier\),\s*''\)$/i.test(expr)) return binding?.supplier ?? null;
  if (/^CASE WHEN json_valid\(/i.test(expr)) {
    const column = expr.match(/^CASE WHEN json_valid\(([\w.]+)\)/i)?.[1];
    const value = column ? getMockExpressionValue(row, column) : null;
    return typeof value === 'string' ? getPackageMatchKey(value) : value;
  }
  const upper = expr.match(/^UPPER\((.+)\)$/i);
  if (upper) {
    const inner = getMockExpressionValue(row, upper[1]);
    return inner == null ? null : String(inner).replace(/[a-z]/g, character => character.toUpperCase());
  }
  const quotedMatch = expr.match(/^'([^']*)'$|^"([^"]*)"$/);
  if (quotedMatch) {
    return quotedMatch[1] ?? quotedMatch[2] ?? '';
  }

  if (/^-?\d+(?:\.\d+)?$/.test(expr)) {
    return Number(expr);
  }

  const columnName = getMockColumnName(expr);
  const value = columnName ? row[columnName] : undefined;
  if (/^COALESCE\(/i.test(expr)) {
    return value ?? getSqlExpressionFallback(expr);
  }
  if (/^TRIM\(/i.test(expr)) {
    return String(value ?? '').trim();
  }
  return value;
};

const getMockRightValue = (
  row: MockRow,
  expression: string,
  params: SQLite.SQLiteBindValue[],
  cursor: { index: number }
): unknown => {
  if (expression.includes('?')) {
    const value = params[cursor.index];
    cursor.index += 1;
    return /^COALESCE\(/i.test(stripWrappingParentheses(expression))
      ? value ?? getSqlExpressionFallback(expression)
      : value;
  }
  return getMockExpressionValue(row, expression);
};

const compareMockValues = (
  left: unknown,
  right: unknown,
  operator: string,
  caseInsensitive = false
): boolean => {
  if (operator === '=' || operator === '!=' || operator === '<>') {
    const leftText = String(left ?? '');
    const rightText = String(right ?? '');
    const matched = caseInsensitive
      ? leftText.toUpperCase() === rightText.toUpperCase()
      : leftText === rightText;
    return operator === '=' ? matched : !matched;
  }

  const leftNumber = Number(left);
  const rightNumber = Number(right);
  const useNumericCompare = Number.isFinite(leftNumber) && Number.isFinite(rightNumber);
  const a = useNumericCompare ? leftNumber : String(left ?? '');
  const b = useNumericCompare ? rightNumber : String(right ?? '');

  if (operator === '<') return a < b;
  if (operator === '<=') return a <= b;
  if (operator === '>') return a > b;
  if (operator === '>=') return a >= b;
  return false;
};

const evaluateMockCondition = (
  row: MockRow,
  condition: string,
  params: SQLite.SQLiteBindValue[],
  cursor: { index: number }
): boolean => {
  const normalized = stripWrappingParentheses(normalizeSqlText(condition));
  if (!normalized) {
    return true;
  }

  const orParts = splitSqlLogical(normalized, 'OR');
  if (orParts.length > 1) {
    let matched = false;
    for (const part of orParts) {
      matched = evaluateMockCondition(row, part, params, cursor) || matched;
    }
    return matched;
  }

  const andParts = splitSqlLogical(normalized, 'AND');
  if (andParts.length > 1) {
    let matched = true;
    for (const part of andParts) {
      // 即使前面的条件没有命中，也要按顺序取完所有占位参数。
      matched = evaluateMockCondition(row, part, params, cursor) && matched;
    }
    return matched;
  }

  const isNullMatch = normalized.match(/^(.+?) IS (NOT )?NULL$/i);
  if (isNullMatch) {
    const value = getMockExpressionValue(row, isNullMatch[1]);
    const isNull = value === null || value === undefined || value === '';
    return isNullMatch[2] ? !isNull : isNull;
  }

  const likeMatch = normalized.match(/^(.+?) (NOT )?LIKE (.+?)(?: ESCAPE .+)?$/i);
  if (likeMatch) {
    const left = String(getMockExpressionValue(row, likeMatch[1]) ?? '');
    const pattern = String(getMockRightValue(row, likeMatch[3], params, cursor) ?? '');
    const regexPattern = pattern
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/%/g, '.*')
      .replace(/_/g, '.');
    const matches = new RegExp(`^${regexPattern}$`, 'i').test(left);
    return likeMatch[2] ? !matches : matches;
  }

  const inMatch = normalized.match(/^(.+?) IN ?\((.+)\)$/i);
  if (inMatch) {
    const left = String(getMockExpressionValue(row, inMatch[1]) ?? '');
    const values = inMatch[2]
      .split(',')
      .map((item) => item.trim())
      .map((item) => getMockRightValue(row, item, params, cursor))
      .map((item) => String(item ?? ''));
    return values.includes(left);
  }

  const binaryMatch = normalized.match(/!=|<>|<=|>=|[=<>]/);
  if (binaryMatch) {
    const leftExpression = normalized.slice(0, binaryMatch.index).trim();
    const rightExpression = normalized.slice((binaryMatch.index ?? 0) + binaryMatch[0].length).trim();
    const left = getMockExpressionValue(row, leftExpression);
    const right = getMockRightValue(row, rightExpression, params, cursor);
    return compareMockValues(
      left,
      right,
      binaryMatch[0],
      /\bCOLLATE\s+NOCASE\b/i.test(normalized)
    );
  }

  cursor.index += (normalized.match(/\?/g) || []).length;
  logger.warn(`[MockDB] Unsupported WHERE condition, kept for preview: ${normalized}`);
  return true;
};

// 解析 WHERE 条件并过滤数据
const filterByWhere = (rows: MockRow[], whereClause: string, params: SQLite.SQLiteBindValue[] = []): MockRow[] => {
  logger.log(`[MockDB] filterByWhere: whereClause="${whereClause}", params=`, params);

  if (!whereClause) return rows;

  const result = rows.filter((row) => {
    const cursor = { index: 0 };
    return evaluateMockCondition(row, whereClause, params, cursor);
  });

  logger.log(`[MockDB] filter result: ${result.length} rows`);
  return result;
};

const splitSqlComma = (value: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;

  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      continue;
    }
    if (char === ',' && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }

  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
};

const extractGroupByClause = (sql: string): string | null => {
  const match = normalizeSqlText(sql).match(/\bGROUP BY (.+?)(?: ORDER BY\b| LIMIT\b|$)/i);
  return match ? match[1].trim() : null;
};

const getMockSelectExpressionParts = (expression: string) => {
  const trimmed = expression.trim();
  const aliasMatch = normalizeSqlText(trimmed).match(/^(.+?) AS ([a-z_]\w*)$/i);
  const valueExpression = aliasMatch ? aliasMatch[1].trim() : trimmed;
  const alias = aliasMatch?.[2] || getMockColumnName(valueExpression) || valueExpression;
  return { valueExpression, alias };
};

const getMockAggregateValue = (
  rows: MockRow[],
  expression: string
): { handled: boolean; value: unknown } => {
  const normalized = stripWrappingParentheses(expression.trim());
  const countMatch = normalizeSqlText(normalized).match(/^COUNT *\((DISTINCT )?(.+)\)$/i);
  if (countMatch) {
    const valueExpression = countMatch[2].trim();
    if (countMatch[1]) {
      const values = new Set(
        rows.map((row) => String(getMockExpressionValue(row, valueExpression) ?? ''))
      );
      return { handled: true, value: values.size };
    }
    if (valueExpression === '*') {
      return { handled: true, value: rows.length };
    }
    return {
      handled: true,
      value: rows.filter((row) => getMockExpressionValue(row, valueExpression) != null).length,
    };
  }

  const maxMatch = normalized.match(/^MAX\s*\((.+)\)$/is);
  if (maxMatch) {
    const values = rows
      .map((row) => getMockExpressionValue(row, maxMatch[1]))
      .filter((value) => value !== null && value !== undefined && value !== '');
    const maxValue = values.reduce<unknown>((current, value) => {
      if (current === undefined) {
        return value;
      }
      return String(value) > String(current) ? value : current;
    }, undefined);
    return { handled: true, value: maxValue ?? null };
  }

  const sumMatch = normalized.match(/^SUM\s*\((.+)\)$/is);
  if (sumMatch) {
    const value = rows.reduce((total, row) => {
      const nextValue = Number(getMockExpressionValue(row, sumMatch[1]) ?? 0);
      return total + (Number.isFinite(nextValue) ? nextValue : 0);
    }, 0);
    return { handled: true, value };
  }

  return { handled: false, value: undefined };
};

const getMockDocumentSyncStatus = (rows: MockRow[]): DocumentSyncStatus => {
  if (rows.length > 0 && rows.every((row) => row.sync_status === 'success')) {
    return 'success';
  }
  if (rows.some((row) => row.sync_status === 'failed')) {
    return 'failed';
  }
  return 'pending';
};

const getMockMaxValue = (rows: MockRow[], columnName: string): string => {
  return rows.reduce((current, row) => {
    const value = String(row[columnName] ?? '');
    return value > current ? value : current;
  }, '');
};

const getMockModelCount = (rows: MockRow[]): number => {
  return new Set(
    rows
      .map((row) => {
        const code = String(row.inventory_code ?? '').trim().toLowerCase();
        const model = String(row.scan_model ?? '').trim().toUpperCase();
        return code ? JSON.stringify(['code', code]) :
          model ? JSON.stringify(['model', model, String(row.version ?? '').trim().toUpperCase()]) : '';
      })
      .filter(Boolean)
  ).size;
};

const sortMockDocumentRows = <T extends { created_at: string }>(
  rows: T[],
  documentNoKey: keyof T
): T[] =>
  rows.sort((a, b) => {
    const createdDiff = String(b.created_at || '').localeCompare(String(a.created_at || ''));
    if (createdDiff !== 0) {
      return createdDiff;
    }
    return String(b[documentNoKey] || '').localeCompare(String(a[documentNoKey] || ''));
  });

const getMockInboundDocumentSummaries = (rows: MockRow[]): InboundDocumentSummary[] => {
  const groups = new Map<string, MockRow[]>();

  rows.forEach((row) => {
    const key = JSON.stringify([row.warehouse_id, row.inbound_no, String(row.erp_account_key || '').trim()]);
    const group = groups.get(key) || [];
    group.push(row);
    groups.set(key, group);
  });

  return sortMockDocumentRows(
    Array.from(groups.values()).map((groupRows) => {
      const first = groupRows[0] || {};
      return {
        inbound_no: String(first.inbound_no || ''),
        erp_account_key: String(first.erp_account_key || '').trim() || undefined,
        erp_account_keys: [...new Set(groupRows.map(row => String(row.erp_account_key || '').trim()).filter(Boolean))].join(','),
        warehouse_id: String(first.warehouse_id || ''),
        warehouse_name: getMockMaxValue(groupRows, 'warehouse_name'),
        in_date: getMockMaxValue(groupRows, 'in_date'),
        created_at: getMockMaxValue(groupRows, 'created_at'),
        record_count: groupRows.length,
        model_count: getMockModelCount(groupRows),
        total_quantity: groupRows.reduce((total, row) => total + Number(row.quantity || 0), 0),
        completion_status: groupRows.some(row => row.completion_status === 'partial') ? 'partial' : 'complete',
        sync_status: getMockDocumentSyncStatus(groupRows),
        sync_file_name: getMockMaxValue(groupRows, 'sync_file_name') || undefined,
        synced_at: getMockMaxValue(groupRows, 'synced_at') || undefined,
        sync_message: getMockMaxValue(groupRows, 'sync_message') || undefined,
      };
    }),
    'inbound_no'
  );
};

const getMockInventoryDocumentSummaries = (rows: MockRow[]): InventoryCheckDocumentSummary[] => {
  const groups = new Map<string, MockRow[]>();

  rows.forEach((row) => {
    const key = `${row.warehouse_id || ''}::${row.check_no || ''}`;
    const group = groups.get(key) || [];
    group.push(row);
    groups.set(key, group);
  });

  return sortMockDocumentRows(
    Array.from(groups.values()).map((groupRows) => {
      const first = groupRows[0] || {};
      return {
        check_no: String(first.check_no || ''),
        warehouse_id: String(first.warehouse_id || ''),
        warehouse_name: getMockMaxValue(groupRows, 'warehouse_name'),
        check_date: getMockMaxValue(groupRows, 'check_date'),
        created_at: getMockMaxValue(groupRows, 'created_at'),
        record_count: groupRows.length,
        model_count: getMockModelCount(groupRows),
        total_quantity: groupRows.reduce((total, row) => {
          const quantity = Number(row.actual_quantity ?? row.quantity ?? 0);
          return total + (Number.isFinite(quantity) ? quantity : 0);
        }, 0),
        whole_count: groupRows.filter((row) => row.check_type === 'whole').length,
        partial_count: groupRows.filter((row) => row.check_type === 'partial').length,
        sync_status: getMockDocumentSyncStatus(groupRows),
        sync_file_name: getMockMaxValue(groupRows, 'sync_file_name') || undefined,
        synced_at: getMockMaxValue(groupRows, 'synced_at') || undefined,
        sync_message: getMockMaxValue(groupRows, 'sync_message') || undefined,
        erp_account_key: getMockMaxValue(groupRows, 'erp_account_key') || undefined,
        erp_account_name: getMockMaxValue(groupRows, 'erp_account_name') || undefined,
      };
    }),
    'check_no'
  );
};

const getMockDocumentSummaryRows = (tableName: string, sql: string, rows: MockRow[]): (InboundDocumentSummary | InventoryCheckDocumentSummary)[] | null => {
  const normalizedSql = normalizeSqlText(sql);
  if (
    tableName === 'inbound_records' &&
    /\bGROUP BY inbound_no, warehouse_id\b/i.test(normalizedSql)
  ) {
    return getMockInboundDocumentSummaries(rows);
  }

  if (
    tableName === 'inventory_check_records' &&
    /\bGROUP BY check_no, warehouse_id\b/i.test(normalizedSql)
  ) {
    return getMockInventoryDocumentSummaries(rows);
  }

  return null;
};

const mapMockSelectRow = (row: MockRow, selectClause: string, groupRows?: MockRow[]): MockRow => {
  if (selectClause === '*') {
    return row;
  }

  const result: MockRow = {};
  splitSqlComma(selectClause).forEach((rawExpression) => {
    const { valueExpression, alias } = getMockSelectExpressionParts(rawExpression);
    if (/^(?:\w+\.)?\*$/.test(valueExpression)) {
      Object.assign(result, row);
      return;
    }

    const aggregate = getMockAggregateValue(groupRows || [row], valueExpression);
    if (alias === 'sync_status' && groupRows) {
      result[alias] = getMockDocumentSyncStatus(groupRows);
    } else {
      result[alias] = aggregate.handled
        ? aggregate.value
        : getMockExpressionValue(row, valueExpression);
    }
  });
  return result;
};

const groupMockRows = (rows: MockRow[], groupByClause: string): MockRow[][] => {
  const groupExpressions = splitSqlComma(groupByClause);
  const groups = new Map<string, MockRow[]>();
  rows.forEach((row) => {
    const key = groupExpressions
      .map((expression) => String(getMockExpressionValue(row, expression) ?? ''))
      .join('\u0001');
    const group = groups.get(key) || [];
    group.push(row);
    groups.set(key, group);
  });
  return Array.from(groups.values());
};

const matchesMockLike = (value: unknown, pattern: string): boolean => {
  const regexPattern = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${regexPattern}$`, 'i').test(String(value ?? ''));
};

const getMockStatisticsResult = (params: SQLite.SQLiteBindValue[] = []) => {
  const [todayOrderPattern = '', todayMaterialPattern = '', todayQuantityPattern = ''] = params;
  const orders = mockTables.orders || [];
  const materials = mockTables.materials || [];
  const sumQuantity = (rows: MockRow[]) =>
    rows.reduce((total, row) => {
      const nextValue = Number(row.quantity ?? 0);
      return total + (Number.isFinite(nextValue) ? nextValue : 0);
    }, 0);

  return {
    totalOrders: orders.length,
    todayOrders: orders.filter((row) => matchesMockLike(row.created_at, String(todayOrderPattern))).length,
    totalMaterials: materials.length,
    totalQuantity: sumQuantity(materials),
    todayMaterials: materials.filter((row) =>
      matchesMockLike(row.scanned_at, String(todayMaterialPattern))
    ).length,
    todayQuantity: sumQuantity(
      materials.filter((row) => matchesMockLike(row.scanned_at, String(todayQuantityPattern)))
    ),
  };
};

const createMockDatabase = (): SQLite.SQLiteDatabase => {
  return {
    execAsync: async (sql: string) => {
      logger.log('[MockDB] execAsync:', sql);
      if (sql.includes('CREATE TABLE')) {
        const match = sql.match(/CREATE TABLE IF NOT EXISTS (\w+)/);
        if (match) {
          const tableName = match[1];
          if (!mockTables[tableName]) {
            mockTables[tableName] = [];
            logger.log(`[MockDB] Created table: ${tableName}`);
          }
        }
      }
      // 处理 PRAGMA 语句
      if (sql.trim().startsWith('PRAGMA')) {
        logger.log('[MockDB] PRAGMA:', sql);
      }
    },
    runAsync: async (sql: string, params?: SQLite.SQLiteBindValue[]) => {
      logger.log('[MockDB] runAsync:', sql, params);

      const insertMatch = sql
        .trim()
        .match(/^INSERT(?:\s+OR\s+(REPLACE|IGNORE))?\s+INTO\s+(\w+)\s*\((.*?)\)/is);
      if (insertMatch) {
        // 提取表名和列名（使用更灵活的正则表达式）
        const conflictMode = insertMatch[1]?.toUpperCase();
        const tableName = insertMatch[2];
        const columns = splitSqlComma(insertMatch[3]);
        const row: MockRow = {};
        params?.forEach((value, index) => {
          if (index < columns.length) {
            row[columns[index]] = value;
          }
        });

        // 确保表存在
        if (!mockTables[tableName]) {
          mockTables[tableName] = [];
          logger.log(`[MockDB] Auto-created table: ${tableName}`);
        }

        const replaceKey = row.id !== undefined ? 'id' : row.key !== undefined ? 'key' : null;
        const existingIndex = tableName === 'inventory_check_documents'
          ? mockTables[tableName].findIndex(item => item.check_no === row.check_no && item.warehouse_id === row.warehouse_id)
          : replaceKey
            ? mockTables[tableName].findIndex(
                (item) => String(item[replaceKey]) === String(row[replaceKey])
              )
            : -1;

        if (conflictMode === 'IGNORE' && existingIndex >= 0) {
          logger.log(`[MockDB] Ignored duplicate insert into ${tableName}:`, row);
          return { changes: 0, lastInsertRowId: existingIndex + 1 };
        }

        if (conflictMode === 'REPLACE' && existingIndex >= 0) {
          mockTables[tableName][existingIndex] = row;
        } else {
          mockTables[tableName].push(row);
        }
        logger.log(`[MockDB] Inserted into ${tableName}:`, row);
        logger.log(`[MockDB] Table now has ${mockTables[tableName].length} rows`);
        return { changes: 1, lastInsertRowId: mockTables[tableName].length };
      }

      if (sql.trim().startsWith('UPDATE')) {
        const match = sql.match(/UPDATE (\w+) SET (.*?) WHERE (.*)/s);
        if (match) {
          const tableName = match[1];
          const setClause = match[2].trim();
          const whereClause = match[3].trim();
          const rows = mockTables[tableName] || [];

          // 解析 SET 子句（格式：column = ?, column = ?, ...）
          const setParts = setClause.split(',').map((p) => p.trim());
          const columnNames = setParts.map((part) => part.split('=')[0].trim());

          // 找到匹配的行
          let updatedCount = 0;
          if (whereClause && params) {
            const filtered = filterByWhere(rows, whereClause, params.slice(columnNames.length));
            filtered.forEach((row) => {
              // 更新字段值
              columnNames.forEach((col, index) => {
                row[col] = params[index];
              });
              updatedCount++;
            });
          } else {
            updatedCount = rows.length;
          }
          logger.log(`[MockDB] Updated ${updatedCount} rows in ${tableName}`);
          return { changes: updatedCount, lastInsertRowId: 0 };
        }
      }

      if (sql.trim().startsWith('DELETE')) {
        const match = normalizeSqlText(sql).match(/^DELETE FROM (\w+)(?: WHERE (.*))?$/);
        if (match) {
          const tableName = match[1];
          const whereClause = match[2];
          const rows = mockTables[tableName] || [];

          if (whereClause && params) {
            const filtered = filterByWhere(rows, whereClause, params);
            // 从原数组中删除匹配的行
            filtered.forEach((row) => {
              const index = rows.indexOf(row);
              if (index > -1) {
                rows.splice(index, 1);
              }
            });
            logger.log(`[MockDB] Deleted ${filtered.length} rows from ${tableName}`);
            return { changes: filtered.length, lastInsertRowId: 0 };
          } else {
            const count = rows.length;
            mockTables[tableName] = [];
            logger.log(`[MockDB] Cleared ${tableName} (${count} rows)`);
            return { changes: count, lastInsertRowId: 0 };
          }
        }
      }

      return { changes: 0, lastInsertRowId: 0 };
    },
    getAllAsync: async <T>(sql: string, params?: SQLite.SQLiteBindValue[]): Promise<T[]> => {
      logger.log('[MockDB] getAllAsync:', sql, params);

      if (sql.trim().startsWith('SELECT')) {
        const match = sql.match(/FROM (\w+)/);
        if (match) {
          const tableName = match[1];

          // 检查表是否存在
          if (!mockTables[tableName]) {
            logger.log(
              `[MockDB] Table "${tableName}" does not exist! Available tables:`,
              Object.keys(mockTables)
            );
            return [];
          }

          const results = mockTables[tableName] || [];

          // 提取 SELECT 指定的字段
          const selectMatch = normalizeSqlText(sql).match(/SELECT (.+?) FROM/i);
          const selectClause = selectMatch ? selectMatch[1].trim() : '*';

          // 处理 WHERE 条件
          let filteredResults = [...results];
          // 改进正则表达式，更可靠地提取 WHERE 子句
          const whereClause = extractWhereClause(sql);
          if (whereClause) {
            logger.log(`[MockDB] Detected WHERE clause: "${whereClause}"`);
            filteredResults = filterByWhere(results, whereClause, params || []);
          } else {
            logger.log(`[MockDB] No WHERE clause detected or no params provided`);
          }

          const summaryRows = getMockDocumentSummaryRows(tableName, sql, filteredResults);
          if (summaryRows) {
            logger.log(`[MockDB] Selected ${summaryRows.length} document summaries from ${tableName}`);
            return summaryRows as T[];
          }

          // 处理 ORDER BY
          if (sql.includes('ORDER BY')) {
            const orderMatch = sql.match(/ORDER BY (\w+) (DESC|ASC)/);
            if (orderMatch) {
              const column = orderMatch[1];
              const direction = orderMatch[2];
              filteredResults.sort((a, b) => {
                const aVal = a[column] || '';
                const bVal = b[column] || '';
                if (direction === 'DESC') {
                  return aVal > bVal ? -1 : 1;
                } else {
                  return aVal < bVal ? -1 : 1;
                }
              });
              logger.log(`[MockDB] ORDER BY: ${column} ${direction}`);
            }
          }

          // 处理 LIMIT
          filteredResults = orderMockShipmentRows(filteredResults, sql, tableName);
          const limitMatch = sql.match(/LIMIT (\d+)/);
          if (limitMatch) {
            const limit = parseInt(limitMatch[1], 10);
            filteredResults = filteredResults.slice(0, limit);
            logger.log(`[MockDB] LIMIT: ${limit}`);
          }

          filteredResults = projectMockHistoryBindings(filteredResults, sql);
          const groupByClause = extractGroupByClause(sql);
          if (groupByClause) {
            const mappedGroups = groupMockRows(filteredResults, groupByClause).map((groupRows) =>
              mapMockSelectRow(groupRows[0], selectClause, groupRows)
            );
            logger.log(
              `[MockDB] Selected ${mappedGroups.length} grouped rows (${selectClause}) from ${tableName}`
            );
            return mappedGroups as T[];
          }

          // 如果是 SELECT *，返回整行
          if (selectClause === '*') {
            logger.log(`[MockDB] Selected ${filteredResults.length} rows from ${tableName}`);
            return filteredResults as T[];
          }

          // 如果是 COUNT 等聚合函数，特殊处理
          if (/\b(?:COUNT|SUM)\s*\(/i.test(selectClause)) {
            const result = mapMockSelectRow(filteredResults[0] || {}, selectClause, filteredResults);
            logger.log(`[MockDB] Selected aggregate (${selectClause}) from ${tableName}:`, result);
            return [result] as T[];
          }

          // 否则只返回指定的字段
          const mappedResults = filteredResults.map((row) => mapMockSelectRow(row, selectClause));

          logger.log(
            `[MockDB] Selected ${mappedResults.length} rows (${selectClause}) from ${tableName}`
          );
          return mappedResults as T[];
        }
      }

      return [];
    },
    getFirstAsync: async <T>(sql: string, params?: SQLite.SQLiteBindValue[]): Promise<T | null> => {
      logger.log('[MockDB] getFirstAsync:', sql, params);

      if (sql.trim().startsWith('SELECT')) {
        if (sql.includes('totalOrders') && sql.includes('todayQuantity')) {
          const result = getMockStatisticsResult(params || []);
          logger.log('[MockDB] statistics result:', result);
          return result as T;
        }

        const match = sql.match(/FROM (\w+)/);
        if (match) {
          const tableName = match[1];

          // 检查表是否存在
          if (!mockTables[tableName]) {
            logger.log(
              `[MockDB] Table "${tableName}" does not exist! Available tables:`,
              Object.keys(mockTables)
            );
            return null;
          }

          const results = mockTables[tableName] || [];

          // 提取 SELECT 指定的字段
          const selectMatch = normalizeSqlText(sql).match(/SELECT (.+?) FROM/i);
          if (selectMatch) {
            const selectClause = selectMatch[1].trim();

            // 处理 WHERE 条件
            let filteredResults = [...results];
            // 改进正则表达式，更可靠地提取 WHERE 子句
            const whereClause = extractWhereClause(sql);
            if (whereClause) {
              logger.log(`[MockDB] Detected WHERE clause: "${whereClause}"`);
              filteredResults = filterByWhere(results, whereClause, params || []);
            } else {
              logger.log(`[MockDB] No WHERE clause detected or no params provided`);
            }

            filteredResults = projectMockHistoryBindings(orderMockShipmentRows(filteredResults, sql, tableName), sql);
            const groupByClause = extractGroupByClause(sql);
            if (groupByClause) {
              const firstGroup = groupMockRows(filteredResults, groupByClause)[0];
              if (!firstGroup) {
                return null;
              }
              const result = mapMockSelectRow(firstGroup[0], selectClause, firstGroup);
              logger.log(`[MockDB] Found first grouped row (${selectClause}) in ${tableName}:`, result);
              return result as T;
            }

            // 如果是 COUNT(*) 等聚合函数，始终返回计数
            if (/\b(?:COUNT|SUM)\s*\(/i.test(selectClause)) {
              const result = mapMockSelectRow(filteredResults[0] || {}, selectClause, filteredResults);
              logger.log(`[MockDB] aggregate result (${selectClause}):`, result);
              return result as T;
            }

            // 如果有结果
            if (filteredResults.length > 0) {
              const row = filteredResults[0];

              // 如果是 SELECT *，返回整行
              if (selectClause === '*') {
                logger.log(`[MockDB] Found first row (*) in ${tableName}:`, row);
                return row as T;
              }

              // 否则只返回指定的字段
              const result = mapMockSelectRow(row, selectClause);
              logger.log(`[MockDB] Found first row (${selectClause}) in ${tableName}:`, result);
              return result as T;
            }
          }
        }
      }

      logger.log('[MockDB] No result found');
      return null;
    },
  } as unknown as SQLite.SQLiteDatabase;
};

// 新版独立数据库的首个结构版本
const DB_VERSION = 1;

const ensureRecycleBinTableAndTriggers = async (
  database: SQLite.SQLiteDatabase
): Promise<void> => {
  await database.execAsync(`
    CREATE TABLE IF NOT EXISTS recycle_bin (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      original_id TEXT,
      warehouse_id TEXT,
      document_no TEXT,
      payload TEXT NOT NULL,
      deleted_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_recycle_bin_entity_deleted
    ON recycle_bin (entity_type, deleted_at DESC);

    CREATE INDEX IF NOT EXISTS idx_recycle_bin_expires
    ON recycle_bin (expires_at);
  `);

  await database.execAsync(`
    DROP TRIGGER IF EXISTS trg_recycle_deleted_materials;
    DROP TRIGGER IF EXISTS trg_recycle_deleted_orders;
    DROP TRIGGER IF EXISTS trg_recycle_deleted_unpack_records;
    DROP TRIGGER IF EXISTS trg_recycle_deleted_warehouses;

    CREATE TRIGGER trg_recycle_deleted_materials
    AFTER DELETE ON materials
    BEGIN
      INSERT INTO recycle_bin (
        id, entity_type, original_id, warehouse_id, document_no, payload, deleted_at, expires_at
      ) VALUES (
        lower(hex(randomblob(16))),
        '出库明细',
        OLD.id,
        OLD.warehouse_id,
        OLD.order_no,
        json_object(
          'id', OLD.id,
          'order_no', OLD.order_no,
          'customer_name', OLD.customer_name,
          'operation_type', OLD.operation_type,
          'model', OLD.model,
          'batch', OLD.batch,
          'quantity', OLD.quantity,
          'package', OLD.package,
          'version', OLD.version,
          'productionDate', OLD.productionDate,
          'traceNo', OLD.traceNo,
          'sourceNo', OLD.sourceNo,
          'package_key', OLD.package_key,
          'scanned_at', OLD.scanned_at,
          'raw_content', OLD.raw_content,
          'customFields', OLD.customFields,
          'isUnpacked', OLD.isUnpacked,
          'original_quantity', OLD.original_quantity,
          'remaining_quantity', OLD.remaining_quantity,
          'warehouse_id', OLD.warehouse_id,
          'warehouse_name', OLD.warehouse_name,
          'inventory_code', OLD.inventory_code,
          'rule_id', OLD.rule_id,
          'rule_name', OLD.rule_name
        ),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+90 days')
      );
    END;

    CREATE TRIGGER trg_recycle_deleted_orders
    AFTER DELETE ON orders
    BEGIN
      INSERT INTO recycle_bin (
        id, entity_type, original_id, warehouse_id, document_no, payload, deleted_at, expires_at
      ) VALUES (
        lower(hex(randomblob(16))),
        '出库单',
        OLD.id,
        OLD.warehouse_id,
        OLD.order_no,
        json_object(
          'id', OLD.id,
          'order_no', OLD.order_no,
          'customer_name', OLD.customer_name,
          'warehouse_id', OLD.warehouse_id,
          'warehouse_name', OLD.warehouse_name,
          'created_at', OLD.created_at
        ),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+90 days')
      );
    END;

    CREATE TRIGGER trg_recycle_deleted_unpack_records
    AFTER DELETE ON unpack_records
    BEGIN
      INSERT INTO recycle_bin (
        id, entity_type, original_id, warehouse_id, document_no, payload, deleted_at, expires_at
      ) VALUES (
        lower(hex(randomblob(16))),
        '拆包记录',
        OLD.id,
        OLD.warehouse_id,
        OLD.order_no,
        json_object(
          'id', OLD.id,
          'original_material_id', OLD.original_material_id,
          'order_no', OLD.order_no,
          'customer_name', OLD.customer_name,
          'model', OLD.model,
          'batch', OLD.batch,
          'package', OLD.package,
          'version', OLD.version,
          'warehouse_id', OLD.warehouse_id,
          'warehouse_name', OLD.warehouse_name,
          'inventory_code', OLD.inventory_code,
          'original_quantity', OLD.original_quantity,
          'new_quantity', OLD.new_quantity,
          'productionDate', OLD.productionDate,
          'traceNo', OLD.traceNo,
          'new_traceNo', OLD.new_traceNo,
          'new_sourceNo', OLD.new_sourceNo,
          'parent_package_key', OLD.parent_package_key,
          'root_package_key', OLD.root_package_key,
          'package_supplier', OLD.package_supplier,
          'sourceNo', OLD.sourceNo,
          'package_key', OLD.package_key,
          'label_type', OLD.label_type,
          'pair_id', OLD.pair_id,
          'status', OLD.status,
          'notes', OLD.notes,
          'unpacked_at', OLD.unpacked_at,
          'printed_at', OLD.printed_at,
          'created_at', OLD.created_at,
          'updated_at', OLD.updated_at
        ),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+90 days')
      );
    END;

    CREATE TRIGGER trg_recycle_deleted_warehouses
    AFTER DELETE ON warehouses
    BEGIN
      INSERT INTO recycle_bin (
        id, entity_type, original_id, warehouse_id, document_no, payload, deleted_at, expires_at
      ) VALUES (
        lower(hex(randomblob(16))),
        '仓库',
        OLD.id,
        OLD.id,
        NULL,
        json_object(
          'id', OLD.id,
          'name', OLD.name,
          'description', OLD.description,
          'is_default', OLD.is_default,
          'sort_order', OLD.sort_order,
          'created_at', OLD.created_at
        ),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+90 days')
      );
    END;
  `);

  await database.runAsync(
    "DELETE FROM recycle_bin WHERE datetime(expires_at) <= datetime('now')"
  );
};

const ensureTraceNoUniqueIndex = async (
  database: SQLite.SQLiteDatabase,
  tableName: 'inbound_records' | 'inventory_check_records',
  indexName: string
): Promise<void> => {
  await database.execAsync(`
    CREATE TRIGGER IF NOT EXISTS ${indexName}_insert_guard
    BEFORE INSERT ON ${tableName}
    WHEN NEW.traceNo IS NOT NULL
      AND TRIM(NEW.traceNo) != ''
      AND EXISTS (
        SELECT 1 FROM ${tableName}
        WHERE traceNo = NEW.traceNo
        LIMIT 1
      )
    BEGIN
      SELECT RAISE(ABORT, '追踪码已存在');
    END;

    CREATE TRIGGER IF NOT EXISTS ${indexName}_update_guard
    BEFORE UPDATE OF traceNo ON ${tableName}
    WHEN NEW.traceNo IS NOT NULL
      AND TRIM(NEW.traceNo) != ''
      AND EXISTS (
        SELECT 1 FROM ${tableName}
        WHERE traceNo = NEW.traceNo
          AND id != OLD.id
        LIMIT 1
      )
    BEGIN
      SELECT RAISE(ABORT, '追踪码已存在');
    END;
  `);

  const duplicate = await database.getFirstAsync<{ traceNo: string; count: number }>(
    `SELECT traceNo, COUNT(*) as count
     FROM ${tableName}
     WHERE traceNo IS NOT NULL AND TRIM(traceNo) != ''
     GROUP BY traceNo
     HAVING COUNT(*) > 1
     LIMIT 1`
  );

  if (duplicate) {
    logger.warn(
      `[DB Migration] ${tableName} 存在历史重复追踪码，已启用触发器防止新增重复，跳过唯一索引:`,
      duplicate.traceNo,
      duplicate.count
    );
    return;
  }

  await database.execAsync(`
    CREATE UNIQUE INDEX IF NOT EXISTS ${indexName}
    ON ${tableName} (traceNo)
    WHERE traceNo IS NOT NULL AND TRIM(traceNo) != '';
  `);
};

const ensureTraceNoUniqueIndexes = async (database: SQLite.SQLiteDatabase): Promise<void> => {
  await ensureTraceNoUniqueIndex(database, 'inbound_records', 'idx_inbound_records_trace_unique');
};

const ensurePackageMatchIndexes = async (database: SQLite.SQLiteDatabase): Promise<void> => {
  const schemaObjects = await database.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE name GLOB 'idx_*_match_*package_key' OR name GLOB 'trg_*_package_match_*'",
  );
  const existingNames = new Set(schemaObjects.map(({ name }) => name));
  const pendingTables = Object.entries(PACKAGE_KEY_COLUMNS).filter(([table, columns]) =>
    !columns.every(column => existingNames.has(`idx_${table}_${packageMatchColumn(column)}`)) ||
    !existingNames.has(`trg_${table}_package_match_insert`) || !existingNames.has(`trg_${table}_package_match_update`),
  );
  if (!pendingTables.length) return;

  await runDatabaseTransaction(database, 'migratePackageMatchIndexes', async transaction => {
    for (const [table, columns] of pendingTables) {
      const tableColumns = await transaction.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
      for (const column of columns) {
        const matchColumn = packageMatchColumn(column);
        if (!tableColumns.some(({ name }) => name === matchColumn)) {
          // No type affinity: preserve even non-text scalar results from historical JSON.
          await transaction.execAsync(`ALTER TABLE ${table} ADD COLUMN ${matchColumn}`);
        }
      }
      const assignments = (prefix: string) => columns.map(column =>
        `${packageMatchColumn(column)} = ${extractPackageIdentitySql(`${prefix}${column}`)}`).join(', ');
      const differs = (prefix: string) => columns.map(column =>
        `${prefix}${packageMatchColumn(column)} IS NOT ${extractPackageIdentitySql(`${prefix}${column}`)}`).join(' OR ');
      await transaction.execAsync(`UPDATE ${table} SET ${assignments('')} WHERE ${differs('')}`);

      // The Android backup worker may use SQLite without JSON. VACUUM can copy
      // ordinary columns and indexes without executing these application write triggers.
      for (const column of columns) {
        const matchColumn = packageMatchColumn(column);
        await transaction.execAsync(`
          CREATE INDEX IF NOT EXISTS idx_${table}_${matchColumn} ON ${table} (${matchColumn})
          WHERE ${matchColumn} IS NOT NULL
        `);
      }
      await transaction.execAsync(`
        CREATE TRIGGER IF NOT EXISTS trg_${table}_package_match_insert AFTER INSERT ON ${table}
        WHEN ${differs('NEW.')}
        BEGIN
          -- LOW-B correction: this UPDATE targets only the match_* columns. The UPDATE
          -- trigger is declared as AFTER UPDATE OF <original columns>, so match_* columns
          -- are not in the OF list and this UPDATE does NOT fire the update trigger at all.
          -- No recursion, no extra evaluation — the WHEN guard on the update trigger is
          -- never even reached.
          UPDATE ${table} SET ${assignments('NEW.')} WHERE rowid = NEW.rowid;
        END;
        CREATE TRIGGER IF NOT EXISTS trg_${table}_package_match_update AFTER UPDATE OF ${columns.join(', ')} ON ${table}
        WHEN ${differs('NEW.')}
        BEGIN
          UPDATE ${table} SET ${assignments('NEW.')} WHERE rowid = NEW.rowid;
        END;
      `);
    }
  });
};

const ensureRollingInventoryTraceNoIndex = async (
  database: SQLite.SQLiteDatabase
): Promise<void> => {
  await database.execAsync(`
    DROP TRIGGER IF EXISTS idx_inventory_check_records_trace_unique_insert_guard;
    DROP TRIGGER IF EXISTS idx_inventory_check_records_trace_unique_update_guard;
    DROP INDEX IF EXISTS idx_inventory_check_records_trace_unique;

    CREATE INDEX IF NOT EXISTS idx_inventory_check_records_trace_lookup
    ON inventory_check_records (traceNo)
    WHERE traceNo IS NOT NULL AND TRIM(traceNo) != '';
  `);
};

const ensureInventoryCheckErpSnapshotColumns = async (
  database: SQLite.SQLiteDatabase
): Promise<void> => {
  const columns = await database.getAllAsync<{ name: string }>(
    'PRAGMA table_info(inventory_check_records)'
  );
  const columnNames = new Set(columns.map((column) => column.name));
  const missingColumns = [
    ['erp_account_key', 'TEXT'],
    ['erp_account_name', 'TEXT'],
    ['erp_quantity', 'REAL'],
  ] as const;

  for (const [columnName, columnType] of missingColumns) {
    if (!columnNames.has(columnName)) {
      await database.execAsync(
        `ALTER TABLE inventory_check_records ADD COLUMN ${columnName} ${columnType}`
      );
    }
  }
};

const withDatabaseMaintenanceLease = async <T,>(task: () => Promise<T>): Promise<T> => {
  if (Platform.OS !== 'android') return task();
  const maintenance = requireOptionalNativeModule<{
    acquireAsync: () => Promise<boolean>;
    releaseAsync: () => Promise<void>;
  }>('WarehouseDatabaseMaintenance');
  if (!maintenance) throw new Error('请安装支持数据库恢复保护的新版本后再恢复数据库');
  if (!await maintenance.acquireAsync()) throw new Error('后台数据库备份正在生成快照，请稍后重试恢复');
  try { return await task(); }
  finally { await maintenance.releaseAsync(); }
};

const openInitializedDatabaseOnQueue = async (
  validate?: (connection: SQLite.SQLiteDatabase) => Promise<void>,
  settingsSource: 'upgrade' | 'backup' = 'upgrade',
): Promise<void> => {
  await runWithTransientDatabaseRetry('initDatabase', async () => {
    await closeActiveDatabase();
    const connection = await openWarehouseDatabase();
    try {
      await performDatabaseInitialization(connection, settingsSource);
      await validate?.(connection);
      db = connection;
    } catch (error) {
      try { await closeDatabase(connection); }
      catch (closeError) {
        db = connection;
        databaseNeedsClose = true;
        logger.warn('[initDatabase] 关闭初始化失败的数据库连接失败:', closeError);
      }
      throw error;
    }
  }, [120, 300]);
  databaseConnectionActivityAt = Date.now();
};

const initializeDatabaseOnQueue = async (recover = true): Promise<void> => {
  if (db && !databaseNeedsClose) return;
  await closeActiveDatabase();
  let pendingRollback: string | undefined;
  const deferRollback = (id: string) => { pendingRollback = id; };
  if (recover) {
    const restoreJournal = await AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY);
    if (restoreJournal !== null) {
      await withDatabaseMaintenanceLease(async () => {
        try {
          await recoverInterruptedWorkDraftIsolation(deferRollback);
          const recovery = await recoverInterruptedDatabaseRestore(validateRestoreFile, async repair => {
            if (repair && pendingRollback) {
              // A user-selected replacement supersedes the old rollback.
              // Retain its archive for manual review, never merge into a different database.
              await recoverInterruptedWorkDraftIsolation();
              pendingRollback = undefined;
            }
            await openInitializedDatabaseOnQueue(
              repair ? validateRestoredDatabaseSchema : undefined, repair ? 'backup' : 'upgrade',
            );
          });
          if (recovery === 'repaired') databaseRestoreGeneration++;
        } catch (error) {
          if (db) databaseNeedsClose = true;
          throw error;
        }
      });
    } else {
      if (FileSystem.documentDirectory) {
        const databasePath = getDatabaseFilePath();
        if (await hasUntrackedRestoreFiles(databasePath) && !await hasSQLiteHeader(databasePath)) {
          throw new Error('原数据库无法打开，已保留旧恢复副本，请选择有效的数据库备份');
        }
      }
      await recoverInterruptedWorkDraftIsolation(deferRollback);
    }
  }
  if (!db) await openInitializedDatabaseOnQueue();
  if (pendingRollback && db) {
    try { await mergeRollbackDrafts(db, pendingRollback); }
    catch (error) {
      databaseNeedsClose = true;
      throw error;
    }
  }
  if (recover && FileSystem.documentDirectory) {
    const databasePath = getDatabaseFilePath();
    try {
      if (await hasUntrackedRestoreFiles(databasePath)) {
        await withDatabaseMaintenanceLease(async () => {
          if (await AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY) === null) {
            await quarantineUntrackedRestoreFiles(databasePath);
          }
        });
      }
    } catch (error) {
      logger.warn('[initDatabase] 暂未归档旧版数据库恢复副本:', error);
    }
  }
};

export const initDatabase = (): Promise<void> => {
  if (isWebPlatform) return Promise.resolve();
  if (databaseConnectionRefreshPromise) return databaseConnectionRefreshPromise;
  if (initPromise) return initPromise;
  if (db && !databaseNeedsClose) return Promise.resolve();
  isInitializing = true;
  initPromise = runSerializedDatabaseOperation('initDatabase', () => initializeDatabaseOnQueue())
    .finally(() => { isInitializing = false; initPromise = null; });
  return initPromise;
};

const openWarehouseDatabase = async (): Promise<SQLite.SQLiteDatabase> =>
  wrapDatabaseWithChineseTableNames(
    await SQLite.openDatabaseAsync(DATABASE_FILE_NAME, { useNewConnection: true })
  );

const performDatabaseInitialization = async (
  db: SQLite.SQLiteDatabase, settingsSource: 'upgrade' | 'backup',
): Promise<void> => {
  // The first CREATE/DELETE can also be locked during native reload or backup.
  // Set the wait policy before any schema, cleanup write or journal-mode change.
  await db.execAsync('PRAGMA busy_timeout = 5000;');
  logger.log(
    '[performDatabaseInitialization] openDatabaseAsync 完成，db对象:',
    db ? '已创建' : 'null'
  );

  // 先创建 system_config 表（用于版本管理和安装ID）
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS system_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  await db.runAsync(`
    DELETE FROM system_config
    WHERE key LIKE 'export_count_%'
      AND substr(key, -10) GLOB '????-??-??'
      AND date(substr(key, -10)) < date('now', '-30 days')
  `);

  // 检查安装 ID（存储在数据库中，避免 AsyncStorage 被清理导致数据丢失）
  const installIdResult = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM system_config WHERE key = ?',
    [INSTALL_ID_DB_KEY]
  );

  if (!installIdResult) {
    // 首次运行，生成并保存安装 ID
    const newInstallId = `${INSTALL_ID_PREFIX}${Date.now()}`;
    await db.runAsync('INSERT INTO system_config (key, value) VALUES (?, ?)', [
      INSTALL_ID_DB_KEY,
      newInstallId,
    ]);
    logger.log('[initDatabase] 首次运行，生成安装 ID:', newInstallId);
  } else {
    logger.log('[initDatabase] 检测到现有安装，installId:', installIdResult.value);
  }

  // 检查数据库版本
  const versionResult = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM system_config WHERE key = ?',
    ['db_version']
  );
  const configVersion = versionResult ? parseInt(versionResult.value, 10) : 0;
  const userVersionResult = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const pragmaUserVersion = Number(userVersionResult?.user_version || 0);
  const currentVersion = Math.max(configVersion || 0, pragmaUserVersion || 0);
  const targetDbVersion = DB_VERSION;

  logger.log(
    '[DB Version] 当前数据库版本:',
    currentVersion,
    'system_config:',
    configVersion,
    'user_version:',
    pragmaUserVersion,
    '期望版本:',
    DB_VERSION
  );

  if (currentVersion > DB_VERSION) {
    throw new Error('数据库版本高于当前应用，请安装匹配或更新版本的应用');
  } else if (currentVersion > 0 && currentVersion < DB_VERSION) {
    throw new Error('数据库结构版本过旧，新版应用不提供旧表兼容迁移');
  }

  // 创建所有表
  await db.execAsync(`
      -- 可靠性与性能配置
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA wal_autocheckpoint = 1000;
      PRAGMA cache_size = -64000;
      PRAGMA temp_store = MEMORY;
      -- 保持 mmap 在低端/32 位设备也更稳，避免超大映射导致初始化失败
      PRAGMA mmap_size = 268435456;
      PRAGMA page_size = 4096;
      PRAGMA foreign_keys = ON;

      -- 订单表
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        order_no TEXT NOT NULL,
        customer_name TEXT,
        warehouse_id TEXT,
        warehouse_name TEXT,
        created_at TEXT NOT NULL
      );

      -- 物料表
      CREATE TABLE IF NOT EXISTS materials (
        id TEXT PRIMARY KEY,
        order_no TEXT DEFAULT '',
        customer_name TEXT,
        operation_type TEXT NOT NULL DEFAULT 'outbound',
        model TEXT NOT NULL,
        batch TEXT DEFAULT '',
        quantity INTEGER NOT NULL DEFAULT 0,
        package TEXT DEFAULT '',
        version TEXT DEFAULT '',
        productionDate TEXT DEFAULT '',
        traceNo TEXT DEFAULT '',
        sourceNo TEXT DEFAULT '',
        scanned_at TEXT NOT NULL,
        raw_content TEXT,
        customFields TEXT,
        isUnpacked INTEGER DEFAULT 0,
        original_quantity TEXT,
        remaining_quantity TEXT,
        warehouse_id TEXT,
        warehouse_name TEXT,
        inventory_code TEXT,
        rule_id TEXT,
        rule_name TEXT
      );

      -- 拆包记录表
      CREATE TABLE IF NOT EXISTS unpack_records (
        id TEXT PRIMARY KEY,
        original_material_id TEXT NOT NULL,
        order_no TEXT NOT NULL,
        customer_name TEXT,
        model TEXT NOT NULL,
        batch TEXT,
        package TEXT,
        version TEXT,
        warehouse_id TEXT,
        warehouse_name TEXT,
        inventory_code TEXT,
        original_quantity TEXT NOT NULL,
        new_quantity TEXT NOT NULL,
        productionDate TEXT,
        traceNo TEXT,
        new_traceNo TEXT,
        sourceNo TEXT,
        label_type TEXT,
        pair_id TEXT NOT NULL,
        status TEXT,
        notes TEXT,
        unpacked_at TEXT NOT NULL,
        printed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- 二维码规则表
      CREATE TABLE IF NOT EXISTS unpack_print_tasks (
        pair_id TEXT PRIMARY KEY,
        order_no TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        warehouse_name TEXT,
        shipment_record_id TEXT NOT NULL,
        remainder_record_id TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        last_message TEXT,
        submitted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS label_trace_reservations (
        source_trace TEXT NOT NULL PRIMARY KEY,
        traceNo TEXT NOT NULL,
        trace_identity TEXT NOT NULL UNIQUE
      );

      -- 实收退货数量独立保存，不能混进正数出库统计和导出。
      CREATE TABLE IF NOT EXISTS internal_label_packages (
        id TEXT PRIMARY KEY,
        account_key TEXT NOT NULL,
        warehouse_code TEXT NOT NULL,
        inventory_code TEXT NOT NULL,
        label_json TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_revision INTEGER NOT NULL,
        pending_job_id TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_internal_label_stock
      ON internal_label_packages (account_key, warehouse_code, inventory_code, state);

      CREATE TABLE IF NOT EXISTS internal_label_print_jobs (
        id TEXT PRIMARY KEY,
        task_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sales_return_records (
        id TEXT PRIMARY KEY,
        order_no TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        warehouse_name TEXT,
        erp_account_key TEXT,
        inventory_code TEXT NOT NULL,
        model TEXT NOT NULL,
        version TEXT,
        package TEXT,
        batch TEXT,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        productionDate TEXT,
        traceNo TEXT,
        sourceNo TEXT,
        raw_content TEXT NOT NULL,
        separator TEXT,
        customFields TEXT,
        rule_id TEXT,
        rule_name TEXT,
        scanned_at TEXT NOT NULL,
        returned_at TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_material_ids TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL,
        user_notes TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS sales_return_allocations (
        id TEXT PRIMARY KEY,
        return_id TEXT NOT NULL,
        material_id TEXT NOT NULL,
        pair_id TEXT NOT NULL DEFAULT '',
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        created_at TEXT NOT NULL,
        UNIQUE (return_id, material_id, pair_id)
      );

      CREATE TABLE IF NOT EXISTS qr_rule_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        display_order INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS qr_code_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        separator TEXT NOT NULL,
        field_order TEXT NOT NULL,
        custom_field_ids TEXT,
        is_active INTEGER DEFAULT 1,
        supplier_name TEXT,
        supplier_id TEXT,
        match_conditions TEXT,
        condition_mode TEXT NOT NULL DEFAULT 'all',
        field_prefixes TEXT,
        terminator TEXT NOT NULL DEFAULT '',
        display_order INTEGER,
        folder_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- 仓库表
      CREATE TABLE IF NOT EXISTS warehouses (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        is_default INTEGER DEFAULT 0,
        sort_order INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      );

      -- 物料管理表（存货编码绑定）
      CREATE TABLE IF NOT EXISTS inventory_bindings (
        id TEXT PRIMARY KEY,
        scan_model TEXT NOT NULL,
        version TEXT DEFAULT '',
        inventory_code TEXT NOT NULL UNIQUE,
        supplier TEXT,
        description TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(scan_model, version)
      );

      CREATE TABLE IF NOT EXISTS inventory_binding_versions (
        binding_id TEXT NOT NULL REFERENCES inventory_bindings(id) ON DELETE CASCADE,
        version TEXT NOT NULL CHECK (TRIM(version) != ''),
        UNIQUE(binding_id, version COLLATE NOCASE)
      );
      CREATE INDEX IF NOT EXISTS idx_inventory_binding_versions_version
      ON inventory_binding_versions (TRIM(version) COLLATE NOCASE, binding_id);

      -- 物料绑定使用的供应商名录，绑定仍保存原有供应商文本。
      CREATE TABLE IF NOT EXISTS inventory_suppliers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        created_at TEXT NOT NULL
      );

      -- 入库记录表
      CREATE TABLE IF NOT EXISTS inbound_records (
        id TEXT PRIMARY KEY,
        inbound_no TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        warehouse_name TEXT NOT NULL,
        inventory_code TEXT,
        scan_model TEXT NOT NULL,
        batch TEXT,
        quantity INTEGER NOT NULL,
        in_date TEXT NOT NULL,
        notes TEXT,
        raw_content TEXT,
        created_at TEXT NOT NULL,
        package TEXT,
        version TEXT,
        productionDate TEXT,
        traceNo TEXT,
        sourceNo TEXT,
        customFields TEXT,
        rule_id TEXT,
        rule_name TEXT,
        sync_status TEXT DEFAULT 'pending',
        sync_file_name TEXT,
        synced_at TEXT,
        sync_message TEXT
      );

      CREATE TABLE IF NOT EXISTS inbound_documents (
        inbound_no TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        erp_account_key TEXT NOT NULL,
        archive_id TEXT NOT NULL,
        archive_revision INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (inbound_no, warehouse_id, erp_account_key)
      );

      CREATE TABLE IF NOT EXISTS inventory_check_documents (
        check_no TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        archive_id TEXT NOT NULL,
        archive_revision INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (check_no, warehouse_id)
      );

      -- 盘点记录表
      CREATE TABLE IF NOT EXISTS inventory_check_records (
        id TEXT PRIMARY KEY,
        check_no TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        warehouse_name TEXT NOT NULL,
        inventory_code TEXT,
        scan_model TEXT NOT NULL,
        batch TEXT,
        quantity INTEGER,
        check_type TEXT NOT NULL,
        actual_quantity INTEGER,
        check_date TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL,
        package TEXT,
        version TEXT,
        productionDate TEXT,
        traceNo TEXT,
        sourceNo TEXT,
        customFields TEXT,
        rule_id TEXT,
        rule_name TEXT,
        sync_status TEXT DEFAULT 'pending',
        sync_file_name TEXT,
        synced_at TEXT,
        sync_message TEXT,
        erp_account_key TEXT,
        erp_account_name TEXT,
        erp_quantity REAL
      );
    `);

  await ensureInventoryCheckErpSnapshotColumns(db);
  const inventoryDocumentColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(inventory_check_documents)');
  if (!inventoryDocumentColumns.some(column => column.name === 'archive_revision')) {
    await db.execAsync('ALTER TABLE inventory_check_documents ADD COLUMN archive_revision INTEGER NOT NULL DEFAULT 1');
  }
  const registered = await db.getFirstAsync('SELECT value FROM system_config WHERE key = ?', ['inventory_document_registry_v1']);
  if (!registered) {
    // A retry after interruption keeps all previously assigned identities.
    await db.execAsync(`INSERT OR IGNORE INTO inventory_check_documents (check_no, warehouse_id, archive_id)
      SELECT check_no, warehouse_id, lower(hex(randomblob(16))) FROM inventory_check_records GROUP BY check_no, warehouse_id`);
    await db.runAsync('INSERT OR REPLACE INTO system_config (key, value) VALUES (?, ?)', ['inventory_document_registry_v1', '1']);
  }
  const inboundCompletionColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(inbound_records)');
  if (!inboundCompletionColumns.some(column => column.name === 'completion_status')) {
    // Existing receipts were only savable after full reconciliation; preserve that lock.
    await db.execAsync("ALTER TABLE inbound_records ADD COLUMN completion_status TEXT NOT NULL DEFAULT 'complete'");
  }

  const ruleColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(qr_code_rules)');
  if (!ruleColumns.some(column => column.name === 'terminator')) {
    await db.execAsync("ALTER TABLE qr_code_rules ADD COLUMN terminator TEXT NOT NULL DEFAULT ''");
  }
  if (!ruleColumns.some(column => column.name === 'display_order')) {
    await db.execAsync('ALTER TABLE qr_code_rules ADD COLUMN display_order INTEGER');
  }
  if (!ruleColumns.some(column => column.name === 'folder_id')) {
    await db.execAsync('ALTER TABLE qr_code_rules ADD COLUMN folder_id TEXT');
  }
  await db.execAsync('CREATE INDEX IF NOT EXISTS idx_qr_code_rules_folder ON qr_code_rules (folder_id)');
  if (!ruleColumns.some(column => column.name === 'condition_mode')) {
    await db.execAsync("ALTER TABLE qr_code_rules ADD COLUMN condition_mode TEXT NOT NULL DEFAULT 'all'");
  }
  if (!ruleColumns.some(column => column.name === 'supplier_id')) {
    await db.execAsync('ALTER TABLE qr_code_rules ADD COLUMN supplier_id TEXT');
  }
  if (!ruleColumns.some(column => column.name === 'packaging_fields')) {
    await db.execAsync('ALTER TABLE qr_code_rules ADD COLUMN packaging_fields TEXT');
  }
  for (const table of Object.keys(PACKAGE_KEY_COLUMNS)) {
    const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
    if ((table === 'inbound_records' || table === 'inventory_check_records') &&
        !columns.some(column => column.name === 'scanned_at')) {
      await db.execAsync(`ALTER TABLE ${table} ADD COLUMN scanned_at TEXT`);
    }
    if (!columns.some(column => column.name === 'package_key')) {
      await db.execAsync(`ALTER TABLE ${table} ADD COLUMN package_key TEXT`);
    }
    // Retire the old expression index before installing the plain match index.
    await db.execAsync(`DROP INDEX IF EXISTS idx_${table}_package_identity`);
    await db.execAsync(`CREATE INDEX IF NOT EXISTS idx_${table}_package_key ON ${table} (package_key)`);
  }
  const unpackPackageColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(unpack_records)');
  for (const column of ['parent_package_key', 'root_package_key', 'new_sourceNo', 'package_supplier', 'source_qr', 'inventory_name', 'specification']) {
    if (!unpackPackageColumns.some(item => item.name === column)) {
      await db.execAsync(`ALTER TABLE unpack_records ADD COLUMN ${column} TEXT`);
    }
  }
  if (!unpackPackageColumns.some(item => item.name === 'qr_field_count')) {
    await db.execAsync('ALTER TABLE unpack_records ADD COLUMN qr_field_count INTEGER');
  }
  await db.execAsync(`
    DROP INDEX IF EXISTS idx_unpack_root_identity;
    DROP INDEX IF EXISTS idx_unpack_parent_identity;
    CREATE INDEX IF NOT EXISTS idx_unpack_parent_package ON unpack_records (parent_package_key);
    CREATE INDEX IF NOT EXISTS idx_unpack_root_package ON unpack_records (root_package_key);
    CREATE INDEX IF NOT EXISTS idx_materials_legacy_package ON materials (rule_id, sourceNo) WHERE package_key IS NULL;
    CREATE INDEX IF NOT EXISTS idx_inbound_legacy_package ON inbound_records (rule_id, sourceNo) WHERE package_key IS NULL;
  `);
  await ensurePackageMatchIndexes(db);
  await runDatabaseTransaction(db, 'migrateLegacyRuleFields', async transaction => {
    const rows = await transaction.getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules');
    for (const row of rows) {
      const order = safeJsonParseNullable<string[]>(row.field_order ?? null, 'ruleMigration.fieldOrder') || [];
      const ids = safeJsonParseNullable<string[]>(row.custom_field_ids ?? null, 'ruleMigration.customFieldIds') || [];
      if (!ids.length && !order.some(field => field.startsWith('custom:'))) continue;
      const rule = normalizeRuleRecord(row);
      await transaction.runAsync(
        'UPDATE qr_code_rules SET field_order = ?, field_prefixes = ?, custom_field_ids = ? WHERE id = ?',
        [JSON.stringify(rule.fieldOrder), JSON.stringify(rule.fieldPrefixes), '[]', rule.id],
      );
    }
    // Retire both historical physical names only after every rule was migrated.
    // DDL is part of this transaction: any failure preserves definitions and rules together.
    await transaction.execAsync('DROP TABLE IF EXISTS "规则占位字段"; DROP TABLE IF EXISTS custom_fields;');
  });
  // 只移除已停用的派生台账，业务记录中的批次和日期字段继续保留。
  await db.execAsync('DROP TABLE IF EXISTS "批次库存流水"; DROP TABLE IF EXISTS batch_stock_events;');
  for (const table of ['materials', 'inbound_records']) {
    const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!columns.some(column => column.name === 'erp_account_key')) {
      await db.execAsync(`ALTER TABLE ${table} ADD COLUMN erp_account_key TEXT`);
    }
  }
  if (!await db.getFirstAsync('SELECT value FROM system_config WHERE key = ?', ['inbound_document_registry_v1'])) {
    // Backfill only after old databases have gained the ERP account column.
    await db.execAsync(`INSERT OR IGNORE INTO inbound_documents (inbound_no, warehouse_id, erp_account_key, archive_id)
      SELECT inbound_no, warehouse_id, COALESCE(TRIM(erp_account_key), ''), lower(hex(randomblob(16)))
      FROM inbound_records GROUP BY inbound_no, warehouse_id, COALESCE(TRIM(erp_account_key), '')`);
    await db.runAsync('INSERT OR REPLACE INTO system_config (key, value) VALUES (?, ?)', ['inbound_document_registry_v1', '1']);
  }
  await ensureTraceNoUniqueIndexes(db);
  await ensureRollingInventoryTraceNoIndex(db);
  await ensureRecycleBinTableAndTriggers(db);
  await runDatabaseTransaction(db, 'seedInventorySuppliers', seedInventorySuppliersWithDatabase);

  await db.execAsync(`
      CREATE INDEX IF NOT EXISTS idx_orders_warehouse_created
      ON orders (warehouse_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_orders_warehouse_order_no
      ON orders (warehouse_id, order_no DESC);

      CREATE INDEX IF NOT EXISTS idx_materials_order_warehouse
      ON materials (order_no, warehouse_id);

      CREATE INDEX IF NOT EXISTS idx_materials_trace_warehouse
      ON materials (traceNo, warehouse_id);

      CREATE INDEX IF NOT EXISTS idx_materials_batch_warehouse
      ON materials (batch, warehouse_id);

      CREATE INDEX IF NOT EXISTS idx_materials_model_warehouse
      ON materials (model, warehouse_id);

      CREATE INDEX IF NOT EXISTS idx_materials_operation_warehouse_scanned
      ON materials (operation_type, warehouse_id, scanned_at DESC);

      CREATE INDEX IF NOT EXISTS idx_unpack_records_order_warehouse
      ON unpack_records (order_no, warehouse_id);

      CREATE INDEX IF NOT EXISTS idx_unpack_records_original_material
      ON unpack_records (original_material_id);

      CREATE INDEX IF NOT EXISTS idx_unpack_records_pair
      ON unpack_records (pair_id);

      CREATE INDEX IF NOT EXISTS idx_unpack_records_trim_trace
      ON unpack_records (TRIM(traceNo));

      CREATE INDEX IF NOT EXISTS idx_unpack_records_trim_new_trace
      ON unpack_records (TRIM(new_traceNo));

      CREATE INDEX IF NOT EXISTS idx_sales_return_order_warehouse
      ON sales_return_records (order_no, warehouse_id, inventory_code);
      CREATE INDEX IF NOT EXISTS idx_sales_return_trace
      ON sales_return_records (traceNo, inventory_code, warehouse_id);
      CREATE INDEX IF NOT EXISTS idx_sales_return_trim_trace
      ON sales_return_records (TRIM(traceNo));
      CREATE INDEX IF NOT EXISTS idx_materials_trace_identity
      ON materials (UPPER(TRIM(traceNo)), warehouse_id);
      CREATE INDEX IF NOT EXISTS idx_inbound_trace_identity
      ON inbound_records (UPPER(TRIM(traceNo)));
      CREATE INDEX IF NOT EXISTS idx_unpack_trace_identity
      ON unpack_records (UPPER(TRIM(traceNo)));
      CREATE INDEX IF NOT EXISTS idx_unpack_new_trace_identity
      ON unpack_records (UPPER(TRIM(new_traceNo)));
      CREATE INDEX IF NOT EXISTS idx_sales_return_trace_identity
      ON sales_return_records (UPPER(TRIM(traceNo)));
      CREATE INDEX IF NOT EXISTS idx_sales_return_untraced_batch
      ON sales_return_records (TRIM(batch)) WHERE COALESCE(TRIM(traceNo), '') = '' AND package_key IS NULL;
      CREATE INDEX IF NOT EXISTS idx_sales_return_allocation_return
      ON sales_return_allocations (return_id);
      CREATE INDEX IF NOT EXISTS idx_sales_return_allocation_material
      ON sales_return_allocations (material_id);

      CREATE INDEX IF NOT EXISTS idx_unpack_print_tasks_order_warehouse
      ON unpack_print_tasks (order_no, warehouse_id, created_at);

      CREATE INDEX IF NOT EXISTS idx_inbound_records_no
      ON inbound_records (inbound_no);

      CREATE INDEX IF NOT EXISTS idx_inbound_records_warehouse_created
      ON inbound_records (warehouse_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_inventory_check_records_no
      ON inventory_check_records (check_no);

      CREATE INDEX IF NOT EXISTS idx_inventory_check_records_warehouse_created
      ON inventory_check_records (warehouse_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_warehouses_sort
      ON warehouses (sort_order ASC, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_inventory_bindings_supplier
      ON inventory_bindings (TRIM(supplier) COLLATE NOCASE);

      CREATE INDEX IF NOT EXISTS idx_inventory_bindings_model_version
      ON inventory_bindings (TRIM(scan_model) COLLATE NOCASE, COALESCE(TRIM(version), '') COLLATE NOCASE);

      CREATE INDEX IF NOT EXISTS idx_qr_code_rules_supplier
      ON qr_code_rules (supplier_id);
    `);

  // 初始化默认数据
  const isoDateTime = getISODateTime();

  // 检查是否已有默认规则
  const defaultRule = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM qr_code_rules WHERE id = ?',
    ['default_jihai']
  );

  if (!defaultRule) {
    await db.runAsync(
      `INSERT INTO qr_code_rules (id, name, description, separator, field_order, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'default_jihai',
        '极海半导体',
        '型号/批次/封装/版本号/数量/生产日期年周/追踪码/箱号',
        '/',
        JSON.stringify([
          'model',
          'batch',
          'package',
          'version',
          'quantity',
          'productionDate',
          'traceNo',
          'sourceNo',
        ]),
        1,
        isoDateTime,
        isoDateTime,
      ]
    );
    logger.log('创建默认二维码规则');
  }

  // 设置数据库版本号
  await db.runAsync('INSERT OR REPLACE INTO system_config (key, value) VALUES (?, ?)', [
    'db_version',
    targetDbVersion.toString(),
  ]);
  await db.execAsync(`PRAGMA user_version = ${targetDbVersion}`);
  if (settingsSource === 'upgrade') {
    await migratePortableSettings(db);
  } else if (!await hasPortableSettingsMarker(db)) {
    // A repair has no trusted previous SQLite settings. Do not resurrect the
    // old device's AsyncStorage credentials, relabel jobs or finished orders.
    await writeSystemConfigEntries(db, [[PORTABLE_SETTINGS_MARKER, '1']]);
  }
  // Initialization may have to wait for journal recovery. Ordinary transactions
  // have their own bounded retries, so keep any single write-lock wait short.
  await db.execAsync('PRAGMA busy_timeout = 1000;');
  logger.log('[initDatabase] 数据库版本已设置为:', targetDbVersion);

  logger.log('[initDatabase] SQLite 数据库初始化成功');
};

// 强制重新初始化数据库（用于清除数据后）
export const reinitializeDatabase = async (): Promise<void> => {
  if (!isWebPlatform) await runSerializedDatabaseOperation('reinitializeDatabase', async () => {
    await closeActiveDatabase();
    await initializeDatabaseOnQueue();
  });
};

// ========== 订单相关函数 ==========

type ExistingOrderHeader = {
  id: string;
  customer_name: string;
  warehouse_id: string | null;
  warehouse_name: string | null;
};

const readExistingOrderHeader = async (
  database: SQLite.SQLiteDatabase,
  orderNo: string,
  warehouse?: OrderWarehouseInfo
): Promise<ExistingOrderHeader | null> => {
  if (warehouse) {
    return database.getFirstAsync<ExistingOrderHeader>(
      `SELECT id, customer_name, warehouse_id, warehouse_name
       FROM orders
       WHERE order_no = ?
         AND (warehouse_id = ? OR warehouse_id IS NULL OR warehouse_id = '')
       ORDER BY CASE WHEN warehouse_id = ? THEN 0 ELSE 1 END
       LIMIT 1`,
      [orderNo, warehouse.id, warehouse.id]
    );
  }
  return database.getFirstAsync<ExistingOrderHeader>(
    'SELECT id, customer_name, warehouse_id, warehouse_name FROM orders WHERE order_no = ? LIMIT 1',
    [orderNo]
  );
};

const isOrderHeaderUnchanged = (
  existingOrder: ExistingOrderHeader | null,
  customerName?: string,
  warehouse?: OrderWarehouseInfo,
): boolean => Boolean(existingOrder &&
  (customerName === undefined || customerName === existingOrder.customer_name) &&
  (!warehouse || (warehouse.id === existingOrder.warehouse_id && warehouse.name === existingOrder.warehouse_name)));

const upsertOrderWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  orderNo: string,
  customerName?: string,
  warehouse?: OrderWarehouseInfo
): Promise<void> => {
  const existingOrder = await readExistingOrderHeader(database, orderNo, warehouse);
  if (existingOrder) {
    const customerChanged = customerName !== undefined && customerName !== existingOrder.customer_name;
    const warehouseChanged = warehouse && (
      warehouse.id !== existingOrder.warehouse_id || warehouse.name !== existingOrder.warehouse_name
    );
    // 更新现有订单
    const updates: string[] = [];
    const params: SQLite.SQLiteBindValue[] = [];

    if (customerChanged) {
      updates.push('customer_name = ?');
      params.push(customerName);
    }
    if (warehouseChanged) {
      updates.push('warehouse_id = ?');
      updates.push('warehouse_name = ?');
      params.push(warehouse.id);
      params.push(warehouse.name);
    }

    if (updates.length > 0) {
      params.push(existingOrder.id);

      await database.runAsync(`UPDATE orders SET ${updates.join(', ')} WHERE id = ?`, params);

      // 如果更新了客户名称或仓库信息，同步更新物料
      const materialUpdates: string[] = [];
      const materialParams: SQLite.SQLiteBindValue[] = [];

      if (customerChanged) {
        materialUpdates.push('customer_name = ?');
        materialParams.push(customerName);
      }
      if (warehouseChanged) {
        materialUpdates.push('warehouse_id = ?');
        materialUpdates.push('warehouse_name = ?');
        materialParams.push(warehouse.id);
        materialParams.push(warehouse.name);
      }

      if (materialUpdates.length > 0) {
        const scopeParams: SQLite.SQLiteBindValue[] = [orderNo];
        let scopeSql = 'order_no = ?';

        if (existingOrder.warehouse_id) {
          scopeSql += ' AND warehouse_id = ?';
          scopeParams.push(existingOrder.warehouse_id);
        } else if (warehouse) {
          scopeSql += ' AND (warehouse_id = ? OR warehouse_id IS NULL OR warehouse_id = \'\')';
          scopeParams.push(warehouse.id);
        }

        await database.runAsync(
          `UPDATE materials SET ${materialUpdates.join(', ')} WHERE ${scopeSql}`,
          [...materialParams, ...scopeParams]
        );

        // 同步更新拆包记录
        await database.runAsync(
          `UPDATE unpack_records SET ${materialUpdates.join(', ')} WHERE ${scopeSql}`,
          [...materialParams, ...scopeParams]
        );
      }
    }
    return;
  }

  // 创建新订单
  const newOrder: Order = {
    id: generateId(),
    order_no: orderNo,
    customer_name: customerName || '',
    created_at: getISODateTime(),
    warehouse_id: warehouse?.id || undefined,
    warehouse_name: warehouse?.name || undefined,
  };

  await database.runAsync(
    'INSERT INTO orders (id, order_no, customer_name, created_at, warehouse_id, warehouse_name) VALUES (?, ?, ?, ?, ?, ?)',
    [
      newOrder.id,
      newOrder.order_no,
      newOrder.customer_name,
      newOrder.created_at,
      newOrder.warehouse_id || null,
      newOrder.warehouse_name || null,
    ]
  );
};

// 添加或更新订单
export const upsertOrder = async (
  orderNo: string,
  customerName?: string,
  warehouse?: OrderWarehouseInfo
): Promise<void> => {
  try {
    const database = getDb();
    await runExclusiveWriteTransaction(database, 'upsertOrder', async (transactionDatabase) => {
      await upsertOrderWithDatabase(transactionDatabase, orderNo, customerName, warehouse);
    }, {
      skipWhen: async activeDatabase => isOrderHeaderUnchanged(
        await readExistingOrderHeader(activeDatabase, orderNo, warehouse), customerName, warehouse
      ),
      skippedResult: undefined,
    });
  } catch (error) {
    logger.error('保存订单失败:', error);
    throw error;
  }
};

// 获取订单信息
export const getOrder = async (orderNo: string, warehouseId?: string): Promise<Order | null> => {
  try {
    // 参数验证
    if (!orderNo || typeof orderNo !== 'string' || orderNo.trim() === '') {
      logger.warn('[getOrder] 无效的 orderNo:', orderNo);
      return null;
    }

    const trimmedOrderNo = orderNo.trim();
    const trimmedWarehouseId =
      typeof warehouseId === 'string' && warehouseId.trim() !== '' ? warehouseId.trim() : '';

    const result = await runDatabaseReadWithRetry('getOrder', () => {
      const database = getDb();
      return trimmedWarehouseId
        ? database.getFirstAsync<Order>(
            `SELECT * FROM orders
             WHERE order_no = ?
               AND (warehouse_id = ? OR warehouse_id IS NULL OR warehouse_id = '')
             ORDER BY CASE WHEN warehouse_id = ? THEN 0 ELSE 1 END
             LIMIT 1`,
            [trimmedOrderNo, trimmedWarehouseId, trimmedWarehouseId]
          )
        : database.getFirstAsync<Order>('SELECT * FROM orders WHERE order_no = ?', [
            trimmedOrderNo,
          ]);
    });
    return result || null;
  } catch (error) {
    logger.error('[getOrder] 获取订单失败:', error);
    throw error;
  }
};

// 获取所有订单
export const getAllOrders = async (): Promise<Order[]> => {
  try {
    const orders = await runDatabaseReadWithRetry('getAllOrders', () =>
      getDb().getAllAsync<Order>('SELECT * FROM orders')
    );
    return sortOrdersByOrderNo(deduplicateOrdersByBusinessKey(orders));
  } catch (error) {
    logger.error('获取订单列表失败:', error);
    throw error;
  }
};

export const getRecentDocumentSummaries = async (
  requestedLimit = 3
): Promise<RecentDocumentSummary[]> => {
  const limit = Math.max(1, Math.min(10, Math.trunc(requestedLimit) || 3));

  try {
    const rows = await runDatabaseReadWithRetry('getRecentDocumentSummaries', () =>
      getDb().getAllAsync<Omit<RecentDocumentSummary, 'type'> & { document_type: RecentDocumentType }>(
        `SELECT
          document_type,
          document_no,
          warehouse_id,
          warehouse_name,
          erp_account_key,
          subject,
          created_at
        FROM (
          SELECT
            'outbound' AS document_type,
            order_no AS document_no,
            warehouse_id,
            MAX(warehouse_name) AS warehouse_name,
            '' AS erp_account_key,
            MAX(customer_name) AS subject,
            MAX(created_at) AS created_at
          FROM orders
          WHERE TRIM(order_no) != ''
          GROUP BY order_no, warehouse_id

          UNION ALL

          SELECT
            'inbound' AS document_type,
            inbound_no AS document_no,
            warehouse_id,
            MAX(warehouse_name) AS warehouse_name,
            COALESCE(TRIM(erp_account_key), '') AS erp_account_key,
            '' AS subject,
            MAX(created_at) AS created_at
          FROM inbound_records
          WHERE TRIM(inbound_no) != ''
          GROUP BY inbound_no, warehouse_id, COALESCE(TRIM(erp_account_key), '')

          UNION ALL

          SELECT
            'inventory' AS document_type,
            check_no AS document_no,
            warehouse_id,
            MAX(warehouse_name) AS warehouse_name,
            '' AS erp_account_key,
            '' AS subject,
            MAX(created_at) AS created_at
          FROM inventory_check_records
          WHERE TRIM(check_no) != ''
          GROUP BY check_no, warehouse_id
        ) recent_documents
        ORDER BY created_at DESC, document_no DESC
        LIMIT ?`,
        [limit]
      )
    );

    return rows.map((row) => ({
      type:
        row.document_type === 'inbound' || row.document_type === 'inventory'
          ? row.document_type
          : 'outbound',
      document_no: String(row.document_no || ''),
      warehouse_id: row.warehouse_id || undefined,
      warehouse_name: row.warehouse_name || undefined,
      ...(row.erp_account_key ? { erp_account_key: row.erp_account_key } : {}),
      subject: row.subject || undefined,
      created_at: String(row.created_at || ''),
    }));
  } catch (error) {
    logger.error('[getRecentDocumentSummaries] 获取最近单据失败:', error);
    throw error;
  }
};

export type OrderTimeFilter = 'today' | 'all';
export type OrderSearchType = 'order' | 'customer' | 'batch' | 'trace';

const ORDER_NO_SORT_PATTERN = /^IO-(\d{4})-(\d{2})-(\d{2})-(\d+)$/i;

const getOrderNoSortMeta = (orderNo?: string | null) => {
  const normalizedOrderNo = (orderNo || '').trim().toUpperCase();
  const match = normalizedOrderNo.match(ORDER_NO_SORT_PATTERN);

  if (!match) {
    return {
      dateKey: '',
      sequence: -1,
      normalizedOrderNo,
    };
  }

  return {
    dateKey: `${match[1]}-${match[2]}-${match[3]}`,
    sequence: Number.parseInt(match[4] || '0', 10) || 0,
    normalizedOrderNo,
  };
};

const compareOrdersByOrderNo = (
  a: Pick<Order, 'order_no' | 'created_at'>,
  b: Pick<Order, 'order_no' | 'created_at'>
) => {
  const orderMetaA = getOrderNoSortMeta(a.order_no);
  const orderMetaB = getOrderNoSortMeta(b.order_no);

  if (!orderMetaA.dateKey && !orderMetaB.dateKey) {
    const createdDiff =
      parseStoredDateTimeToMillis(b.created_at) - parseStoredDateTimeToMillis(a.created_at);
    if (createdDiff !== 0) {
      return createdDiff;
    }
  }

  const dateDiff = orderMetaB.dateKey.localeCompare(orderMetaA.dateKey);
  if (dateDiff !== 0) {
    return dateDiff;
  }

  const sequenceDiff = orderMetaB.sequence - orderMetaA.sequence;
  if (sequenceDiff !== 0) {
    return sequenceDiff;
  }

  const orderNoDiff = orderMetaB.normalizedOrderNo.localeCompare(orderMetaA.normalizedOrderNo, undefined, {
    numeric: true,
  });
  if (orderNoDiff !== 0) {
    return orderNoDiff;
  }

  return parseStoredDateTimeToMillis(b.created_at) - parseStoredDateTimeToMillis(a.created_at);
};

const sortOrdersByOrderNo = <T extends Pick<Order, 'order_no' | 'created_at'>>(orders: T[]): T[] =>
  [...orders].sort(compareOrdersByOrderNo);

const getOrderBusinessKey = (order: Pick<Order, 'order_no' | 'warehouse_id'>) =>
  `${(order.warehouse_id || '').trim()}::${(order.order_no || '').trim()}`;

const getOrderCompletenessScore = (order: Order) =>
  Number(Boolean(order.customer_name?.trim())) +
  Number(Boolean(order.warehouse_id?.trim())) +
  Number(Boolean(order.warehouse_name?.trim()));

const isBetterDuplicateOrderCandidate = (candidate: Order, current: Order) => {
  const scoreDiff = getOrderCompletenessScore(candidate) - getOrderCompletenessScore(current);
  if (scoreDiff !== 0) {
    return scoreDiff > 0;
  }

  return parseStoredDateTimeToMillis(candidate.created_at) > parseStoredDateTimeToMillis(current.created_at);
};

const deduplicateOrdersByBusinessKey = (orders: Order[]): Order[] => {
  const byKey = new Map<string, Order>();

  orders.forEach((order) => {
    const key = getOrderBusinessKey(order);
    const current = byKey.get(key);
    if (!current || isBetterDuplicateOrderCandidate(order, current)) {
      byKey.set(key, order);
    }
  });

  return Array.from(byKey.values());
};

const appendCreatedAtDateWhere = (
  conditions: string[],
  params: SQLite.SQLiteBindValue[],
  filter: OrderTimeFilter
) => {
  if (filter === 'all') return;
  const today = getToday();
  const [year, month, day] = today.split('-');
  const localDates = [...new Set([month, String(Number(month))].flatMap(m =>
    [day, String(Number(day))].map(d => `${year}-${m}-${d}`)))];
  // Legacy stamps are local calendar dates. Only explicit offsets need conversion.
  conditions.push(`(CASE WHEN UPPER(TRIM(created_at)) LIKE '%Z'
      OR INSTR(SUBSTR(created_at, 11), '+') > 0 OR INSTR(SUBSTR(created_at, 11), '-') > 0
    THEN date(created_at, 'localtime') = ?
    ELSE REPLACE(SUBSTR(REPLACE(TRIM(created_at), 'T', ' '), 1,
      INSTR(REPLACE(TRIM(created_at), 'T', ' ') || ' ', ' ') - 1), '/', '-') IN (${localDates.map(() => '?').join(',')})
    END)`);
  params.push(today, ...localDates);
};

const matchesCreatedAtDateFilter = (createdAt: string | undefined, filter: OrderTimeFilter): boolean => {
  return filter === 'all' || formatDate(createdAt?.trim()) === getToday();
};

const filterOrdersInMemory = (
  orders: Order[],
  params: {
    searchText?: string;
    searchType?: OrderSearchType;
    warehouseId?: string;
    timeFilter?: OrderTimeFilter;
    batchOrderKeys?: Set<string>;
  }
) => {
  const searchText = params.searchText?.trim().toLowerCase() || '';
  const timeFilter = params.timeFilter || 'all';

  return orders
    .filter((order) => !params.warehouseId || order.warehouse_id === params.warehouseId)
    .filter((order) => matchesCreatedAtDateFilter(order.created_at, timeFilter))
    .filter((order) => {
      if (!searchText) return true;
      if (params.searchType === 'customer') {
        return (order.customer_name || '').toLowerCase().includes(searchText);
      }
      if (params.searchType === 'batch') {
        return params.batchOrderKeys?.has(getOrderBusinessKey(order)) ?? false;
      }
      return order.order_no.toLowerCase().includes(searchText);
    })
    .sort(compareOrdersByOrderNo);
};

type ScopedOrderTraceMatch = OrderTraceMatch & Pick<Order, 'order_no' | 'warehouse_id'>;

const collectTraceMatches = (
  record: Pick<MaterialRecord, 'id' | 'order_no' | 'warehouse_id' | 'traceNo' | 'model' | 'batch'>,
  keyword: string,
  extraTraceNo?: string,
): ScopedOrderTraceMatch[] => [record.traceNo, extraTraceNo].flatMap(value => {
  const traceNo = packageFieldValue(value);
  return traceNo && traceNo.toLowerCase().includes(keyword) ? [{
    materialId: record.id, traceNo, model: record.model, batch: record.batch,
    order_no: record.order_no, warehouse_id: record.warehouse_id,
  }] : [];
});

const attachOrderTraceMatches = (orders: Order[], matches: ScopedOrderTraceMatch[]): Order[] => {
  const byOrder = new Map<string, Map<string, OrderTraceMatch>>();
  for (const { order_no, warehouse_id, ...match } of matches) {
    const key = getOrderBusinessKey({ order_no, warehouse_id });
    const orderMatches = byOrder.get(key) ?? new Map();
    orderMatches.set(JSON.stringify([match.materialId, match.traceNo]), match);
    byOrder.set(key, orderMatches);
  }
  return orders.flatMap(order => {
    const matchesForOrder = byOrder.get(getOrderBusinessKey(order));
    return matchesForOrder ? [{ ...order, traceMatches: [...matchesForOrder.values()] }] : [];
  });
};

const getTraceFilteredOrders = async (keyword: string, warehouseId: string | undefined, timeFilter: OrderTimeFilter) => {
  if (isWebPlatform) {
    const [orders, scanned, unpacked] = await Promise.all([getAllOrders(), getAllMaterials(), getAllUnpackRecords()]);
    const scannedById = new Map(scanned.map(record => [record.id, record]));
    const matches = [
      ...scanned.filter(record => !record.operation_type || record.operation_type === 'outbound')
        .flatMap(record => collectTraceMatches(record, keyword)),
      ...unpacked.flatMap(record => collectTraceMatches({
        ...record, id: record.original_material_id,
        warehouse_id: record.warehouse_id || scannedById.get(record.original_material_id)?.warehouse_id,
      }, keyword, record.new_traceNo)),
    ];
    for (const match of matches) {
      if (match.warehouse_id) continue;
      const owners = orders.filter(order => order.order_no === match.order_no);
      if (owners.length === 1) match.warehouse_id = owners[0].warehouse_id;
    }
    return attachOrderTraceMatches(filterOrdersInMemory(orders, { warehouseId, timeFilter }), matches);
  }

  const traceCondition = (column: 'm.traceNo' | 'u.traceNo' | 'u.new_traceNo') =>
    `TRIM(${column}, ' -—–') <> '' AND INSTR(LOWER(${column}), ?) > 0`;
  const unpackedHits = (column: 'u.traceNo' | 'u.new_traceNo') => `
    SELECT u.order_no, COALESCE(NULLIF(u.warehouse_id, ''), m.warehouse_id),
           u.original_material_id, u.model, u.batch, TRIM(${column})
    FROM unpack_records u LEFT JOIN materials m ON m.id = u.original_material_id
    WHERE ${traceCondition(column)}`;
  const conditions: string[] = [];
  const params: SQLite.SQLiteBindValue[] = [keyword, keyword, keyword];
  if (warehouseId) {
    conditions.push('o.warehouse_id = ?');
    params.push(warehouseId);
  }
  appendCreatedAtDateWhere(conditions, params, timeFilter);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await runDatabaseReadWithRetry('getTraceFilteredOrders', () =>
    getDb().getAllAsync<Order & OrderTraceMatch>(`
      WITH hits AS (
        SELECT m.order_no, m.warehouse_id, m.id AS materialId, m.model, m.batch, TRIM(m.traceNo) AS traceNo
        FROM materials m WHERE COALESCE(NULLIF(m.operation_type, ''), 'outbound') = 'outbound'
          AND ${traceCondition('m.traceNo')}
        UNION ALL ${unpackedHits('u.traceNo')}
        UNION ALL ${unpackedHits('u.new_traceNo')}
      )
      SELECT o.*, h.materialId, h.model, h.batch, h.traceNo
      FROM orders o JOIN hits h ON h.order_no = o.order_no AND (
        COALESCE(h.warehouse_id, '') = COALESCE(o.warehouse_id, '') OR (
          COALESCE(h.warehouse_id, '') = '' AND NOT EXISTS (
            SELECT 1 FROM orders other WHERE other.order_no = o.order_no
              AND COALESCE(other.warehouse_id, '') <> COALESCE(o.warehouse_id, '')
          )
        )
      ) ${where}`, params));
  const orders = new Map<string, Order>();
  const matches = rows.map(({ materialId, traceNo, model, batch, ...order }) => {
    orders.set(order.id, order);
    return { materialId, traceNo, model, batch, order_no: order.order_no, warehouse_id: order.warehouse_id };
  });
  return sortOrdersByOrderNo(attachOrderTraceMatches(deduplicateOrdersByBusinessKey([...orders.values()]), matches));
};

export const getFilteredOrders = async (params: {
  searchText?: string;
  searchType?: OrderSearchType;
  warehouseId?: string;
  timeFilter?: OrderTimeFilter;
}): Promise<Order[]> => {
  try {
    const searchText = params.searchText?.trim() || '';
    const searchType = params.searchType || 'order';
    const timeFilter = params.timeFilter || 'all';

    if (searchType === 'trace' && searchText) {
      return await getTraceFilteredOrders(searchText.toLowerCase(), params.warehouseId, timeFilter);
    }

    if (isWebPlatform) {
      const allOrders = await getAllOrders();
      let batchOrderKeys: Set<string> | undefined;

      if (searchText && searchType === 'batch') {
        const materials = await getAllMaterials(params.warehouseId);
        const batchKeyword = normalizeOrderBatch(searchText);
        batchOrderKeys = new Set(
          materials
            .filter(material => normalizeOrderBatch(material.batch) === batchKeyword)
            .map(getOrderBusinessKey)
        );
      }

      return filterOrdersInMemory(allOrders, {
        searchText,
        searchType,
        warehouseId: params.warehouseId,
        timeFilter,
        batchOrderKeys,
      });
    }

    const conditions: string[] = [];
    const queryParams: SQLite.SQLiteBindValue[] = [];

    if (params.warehouseId) {
      conditions.push('warehouse_id = ?');
      queryParams.push(params.warehouseId);
    }

    appendCreatedAtDateWhere(conditions, queryParams, timeFilter);

    if (searchText) {
      if (searchType === 'customer') {
        conditions.push('customer_name LIKE ?');
        queryParams.push(`%${searchText}%`);
      } else if (searchType === 'batch') {
        conditions.push(`EXISTS (
          SELECT 1 FROM materials m WHERE m.order_no = orders.order_no
            AND COALESCE(m.warehouse_id, '') = COALESCE(orders.warehouse_id, '')
            AND TRIM(m.batch) = ? COLLATE NOCASE
        )`);
        queryParams.push(searchText);
      } else {
        conditions.push('order_no LIKE ?');
        queryParams.push(`%${searchText}%`);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orders = await runDatabaseReadWithRetry('getFilteredOrders', () =>
      getDb().getAllAsync<Order>(`SELECT * FROM orders ${whereClause}`, queryParams)
    );
    return sortOrdersByOrderNo(deduplicateOrdersByBusinessKey(orders));
  } catch (error) {
    logger.error('[getFilteredOrders] 查询订单失败:', error);
    throw error;
  }
};

const INTERNAL_LABEL_PACKAGE_LIKE = internalLabelPackageKey('%');
const INTERNAL_SPLIT_DELETE_MESSAGE = '这条内部标签已确认拆包，关联的出库和子标签必须保留，不能直接删除';

// 删除订单及其所有物料记录
export const deleteOrder = async (orderNo: string, warehouseId?: string | null): Promise<void> => {
  try {
    if (!orderNo || typeof orderNo !== 'string' || orderNo.trim() === '') {
      logger.warn('[deleteOrder] 无效的 orderNo:', orderNo);
      return;
    }

    const database = getDb();
    const trimmedOrderNo = orderNo.trim();
    const normalizedWarehouseId =
      warehouseId && typeof warehouseId === 'string' && warehouseId.trim() !== ''
        ? warehouseId.trim()
        : null;
    const warehouseClause = normalizedWarehouseId
      ? ' AND warehouse_id = ?'
      : " AND (warehouse_id IS NULL OR warehouse_id = '')";
    const params = normalizedWarehouseId ? [trimmedOrderNo, normalizedWarehouseId] : [trimmedOrderNo];

    await runExclusiveWriteTransaction(database, 'deleteOrder', async (transactionDatabase) => {
      const internalSplit = await transactionDatabase.getFirstAsync(
        `SELECT 1 FROM unpack_records WHERE order_no = ?${warehouseClause}
         AND (parent_package_key LIKE ? OR package_key LIKE ?) LIMIT 1`,
        [...params, INTERNAL_LABEL_PACKAGE_LIKE, INTERNAL_LABEL_PACKAGE_LIKE]
      );
      if (internalSplit) throw new Error(INTERNAL_SPLIT_DELETE_MESSAGE);
      const returns = await transactionDatabase.getAllAsync<{ id: string }>(
        `SELECT id FROM sales_return_records WHERE order_no = ?${warehouseClause}`, params);
      for (const row of returns) await deleteSalesReturnWithDatabase(transactionDatabase, row.id);
      const rows = await transactionDatabase.getAllAsync<{ id: string }>(`SELECT id FROM materials WHERE order_no = ?${warehouseClause}`, params);
      const labels = await transactionDatabase.getAllAsync<{ id: string; original_material_id: string }>(
        `SELECT id, original_material_id FROM unpack_records WHERE order_no = ?${warehouseClause}`, params);
      const sourceIds = new Set(rows.map(row => row.id));
      for (const label of labels) {
        const parent = label.original_material_id;
        if (sourceIds.has(parent)) continue;
        if (!parent?.trim() || await transactionDatabase.getFirstAsync('SELECT id FROM materials WHERE id = ?', [parent])) {
          throw new Error('拆包记录与当前单据或仓库归属不一致，请核对后再删除');
        }
        // Retained labels still own a print task and may have downstream users.
        sourceIds.add(parent);
      }
      await deleteMaterialsWithDatabase(transactionDatabase, [...sourceIds], new Set(labels.map(row => row.id)));

      // 最后删除订单
      await transactionDatabase.runAsync(`DELETE FROM orders WHERE order_no = ?${warehouseClause}`, params);
    });
  } catch (error) {
    logger.error('删除订单失败:', error);
    throw error;
  }
};

// ========== 销售退货：实收事件与再次出库额度 ==========

type SalesReturnStoredRow = Omit<SalesReturnRecord, 'source_material_ids' | 'customFields'> & {
  source_material_ids: string;
  customFields?: string | null;
};

const mapSalesReturnRecord = (row: SalesReturnStoredRow): SalesReturnRecord => ({
  ...row,
  // 旧自动备注按结构化来源重新展示；人工补充说明原样保留。
  notes: buildStoredSalesReturnNotes(row),
  operation_type: 'sales_return',
  package_key: row.package_key || undefined,
  quantity: Number(row.quantity),
  rule_id: row.rule_id || undefined,
  rule_name: row.rule_name || undefined,
  erp_account_key: row.erp_account_key || undefined,
  separator: row.separator || undefined,
  source_material_ids: safeJsonParseNullable<string[]>(row.source_material_ids,
    'salesReturn.sourceMaterials') || [],
  customFields: safeJsonParseNullable<Record<string, string>>(row.customFields ?? null,
    'salesReturn.customFields') || undefined,
});

export type SalesReturnSourceResult = {
  kind: SalesReturnSourceKind;
  customers: string[];
  message: string;
};

const buildStoredSalesReturnNotes = (record: {
  quantity: number; source_kind: SalesReturnSourceKind;
  batch?: string; user_notes?: string; package_key?: string | null;
}): string => {
  if (record.package_key) {
    return ['销售退货', record.source_kind === 'trace_matched' ? '已核对包装和发货客户' : '未查到该包装的历史发货记录',
      record.user_notes?.trim(), `实收 ${record.quantity}`].filter(Boolean).join('；');
  }
  if (record.source_kind === 'batch' && !record.batch?.trim()) {
    return ['销售退货',
      '无追溯码及批次；历史来源未知', record.user_notes?.trim(), `实收 ${record.quantity}`]
      .filter(Boolean).join('；');
  }
  return [buildSalesReturnNotes(record.source_kind, record.user_notes),
    `实收 ${record.quantity}`, record.source_kind === 'batch' && record.batch?.trim()
      ? `批次：${record.batch.trim()}` : ''].filter(Boolean).join('；');
};

const checkSalesReturnSourceWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  params: { traceNo?: string; packageKey?: string; batch?: string; inventoryCode: string; customerName: string; accountKey?: string }
): Promise<SalesReturnSourceResult & { sourceMaterialIds: string[]; shippedQuantity?: number }> => {
  const traceNo = getTraceIdentity(params.traceNo);
  const batch = normalizeComparableText(params.batch);
  const code = normalizeComparableText(params.inventoryCode).toUpperCase();
  const codeMatches = (row: { inventory_code?: string }) =>
    !row.inventory_code?.trim() || row.inventory_code.trim().toUpperCase() === code;
  const unshippedRemainderMessage = '此余料标签尚无后续发货记录，请扫描客户实际收到的标签';
  type ShipmentSource = {
    id: string;
    customer_name?: string;
    inventory_code?: string;
    quantity: number | string;
    shipment_at?: string;
    shipment_rowid?: number;
  };
  let history: ShipmentSource[];
  if (params.packageKey) {
    const key = params.packageKey;
    await assertPackageIsNotSplitWithDatabase(database, key);
    const identity = getPackageMatchKey(key);
    // A direct shipment of a split label can only happen after its original
    // shipped label, once the package has been accepted back as a return.
    const direct = await database.getFirstAsync<MaterialRecord>(
      `SELECT * FROM materials WHERE (${packageIdentitySql('package_key')}) = ? AND operation_type = 'outbound' ORDER BY rowid DESC LIMIT 1`, [identity]);
    const label = direct ? null : await database.getFirstAsync<UnpackRecord>(
      `SELECT * FROM unpack_records WHERE (${packageIdentitySql('package_key')}) = ? AND label_type = 'shipped' LIMIT 1`, [identity]);
    const last = direct || (label && {
      id: label.original_material_id, customer_name: label.customer_name, inventory_code: label.inventory_code,
      quantity: label.new_quantity,
    }) || (isInternalLabelPackageKey(key) ? undefined : await findLegacyPackage<MaterialRecordRow>(database, 'materials', key));
    if (!last && await database.getFirstAsync(
      `SELECT id FROM unpack_records WHERE (${packageIdentitySql('package_key')}) = ? AND label_type = 'remaining' LIMIT 1`, [identity])) {
      throw new SalesReturnScanRejectionError(unshippedRemainderMessage);
    }
    history = last ? [last] : [];
    if (last && (!last.inventory_code?.trim() || !codeMatches(last))) {
      throw new Error('此包装的历史存货编码与当前退货不符或缺失，本次未录入');
    }
  } else if (traceNo) {
    const splitShipment = await database.getFirstAsync<{ new_traceNo: string }>(
      `SELECT new_traceNo FROM unpack_records WHERE label_type = 'shipped' AND UPPER(TRIM(traceNo)) = ?
        AND UPPER(TRIM(new_traceNo)) != '' AND UPPER(TRIM(new_traceNo)) != ? LIMIT 1`,
      [traceNo, traceNo]
    );
    if (splitShipment) {
      throw new SalesReturnScanRejectionError(`原标签 ${traceNo} 已拆包，请扫描实际发货子标签后验收退货`);
    }
    const direct = await database.getAllAsync<ShipmentSource>(
      `SELECT m.id, m.customer_name, m.quantity, m.scanned_at AS shipment_at, m.rowid AS shipment_rowid,
        COALESCE(NULLIF(TRIM(m.inventory_code), ''), ib.inventory_code) AS inventory_code
       FROM materials m LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
       ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(m.model) COLLATE NOCASE
       AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE = COALESCE(TRIM(m.version), '') COLLATE NOCASE
       WHERE m.operation_type = 'outbound' AND UPPER(TRIM(m.traceNo)) = ?
       ORDER BY m.rowid DESC LIMIT 1`, [traceNo]);
    const labels = await database.getAllAsync<ShipmentSource>(
      `SELECT u.original_material_id AS id, u.customer_name, u.new_quantity AS quantity, u.unpacked_at AS shipment_at,
        m.rowid AS shipment_rowid,
        COALESCE(NULLIF(TRIM(u.inventory_code), ''), ib.inventory_code) AS inventory_code
       FROM unpack_records u LEFT JOIN materials m ON m.id = u.original_material_id
       LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
       ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(u.model) COLLATE NOCASE
       AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE = COALESCE(TRIM(u.version), '') COLLATE NOCASE
       WHERE u.label_type = 'shipped' AND (UPPER(TRIM(u.traceNo)) = ? OR UPPER(TRIM(u.new_traceNo)) = ?)
       ORDER BY u.unpacked_at DESC, u.rowid DESC LIMIT 1`, [traceNo, traceNo]);
    const timeKey = (row: ShipmentSource) => (row.shipment_at ?? '').replace(/\//g, '-').replace('T', ' ');
    // The split parent keeps the remainder's trace for subsequent scanning.
    // Only a different outbound row or an actual shipped label proves dispatch.
    const remainder = await database.getFirstAsync<{ original_material_id: string }>(
      "SELECT original_material_id FROM unpack_records WHERE label_type = 'remaining' AND UPPER(TRIM(new_traceNo)) = ? LIMIT 1", [traceNo]);
    const shipments = [...direct.filter(row => row.id !== remainder?.original_material_id && row.id !== labels[0]?.id), ...labels];
    if (remainder && !shipments.length) throw new SalesReturnScanRejectionError(unshippedRemainderMessage);
    history = shipments
      .sort((left, right) => timeKey(right).localeCompare(timeKey(left)) ||
        (right.shipment_rowid ?? 0) - (left.shipment_rowid ?? 0))
      .slice(0, 1);
    if (history.some(row => !row.inventory_code?.trim())) {
      throw new Error(`追溯码 ${traceNo} 历史存货信息不完整，请先核对型号绑定，本次未录入`);
    }
    if (history.length && !history.some(codeMatches)) {
      throw new Error(`追溯码 ${traceNo} 对应其他存货编码，本次退货未录入`);
    }
    history = history.filter(codeMatches);
  } else {
    history = batch ? (await database.getAllAsync<MaterialRecord>(
      'SELECT * FROM materials WHERE TRIM(batch) = ?', [batch]))
      .filter(codeMatches) : [];
  }
  const customers = Array.from(new Set(history.map(row => row.customer_name?.trim() || '').filter(Boolean)));
  const sourceMaterialIds = Array.from(new Set(history.map(row => row.id)));
  if (!traceNo && !params.packageKey) return {
    kind: 'batch', customers, sourceMaterialIds,
    message: batch ? `无追溯码，按批次 ${batch} 登记；批次不限制客户` : '无追溯码及批次，历史来源未知',
  };
  if (history.length && !customers.length) {
    throw new Error('查到了历史发货但缺少客户归属，请核对原出库单后再验收退货');
  }
  if (!history.length) return {
    kind: 'trace_unknown', customers, sourceMaterialIds,
    message: `未查到可核验的历史发货客户，按客户 ${params.customerName.trim()} 退货登记；历史来源未知`,
  };
  if (!customers.some(customer => customer === params.customerName.trim())) {
    throw new Error(`${params.packageKey ? '该包装' : '该追溯码'}对应客户 ${customers.join('、')}，与当前退货客户 ${params.customerName.trim()} 不符，本次未录入`);
  }
  const shippedQuantity = parseQuantity(history[0].quantity);
  if (shippedQuantity === null) {
    throw new SalesReturnScanRejectionError('该标签的原发货数量无效，请核对原出库记录，本次未录入');
  }
  return { kind: 'trace_matched', customers, sourceMaterialIds, shippedQuantity,
    message: `${params.packageKey ? '包装' : '追溯码'}客户核对通过：${params.customerName.trim()}` };
};

export const checkSalesReturnSource = async (params: {
  traceNo?: string; packageKey?: string; batch?: string; inventoryCode: string; customerName: string; accountKey?: string
}): Promise<SalesReturnSourceResult> => runDatabaseReadWithRetry('checkSalesReturnSource', () =>
  checkSalesReturnSourceWithDatabase(getDb(), params));

const getReturnSourcesWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  traceNo: string,
  batch?: string,
  packageKey?: string,
): Promise<SalesReturnStoredRow[]> => {
  const trace = getTraceIdentity(traceNo);
  let records: SalesReturnStoredRow[];
  if (trace || packageKey) {
    const identity = packageKey ? getPackageMatchKey(packageKey) : '';
    const directMatch = `(${packageIdentitySql('package_key')}) = ?`;
    if (!isWebPlatform) {
      const direct = packageKey ? `(${packageIdentitySql('r.package_key')}) = ?` : 'UPPER(TRIM(r.traceNo)) = ?';
      const remainder = packageKey ? `(${packageIdentitySql('u.package_key')}) = ?` :
        '(UPPER(TRIM(u.traceNo)) = ? OR UPPER(TRIM(u.new_traceNo)) = ?)';
      return database.getAllAsync<SalesReturnStoredRow>(
        `SELECT r.* FROM sales_return_records r WHERE ${direct}
         OR r.id IN (
           SELECT a.return_id FROM unpack_records u
           JOIN sales_return_allocations a ON a.material_id = u.original_material_id
           WHERE u.label_type = 'remaining' AND ${remainder}
         )`, packageKey ? [identity, identity] : [trace, trace, trace]);
    }
    records = await database.getAllAsync<SalesReturnStoredRow>(
      packageKey ? `SELECT * FROM sales_return_records WHERE ${directMatch}`
        : 'SELECT * FROM sales_return_records WHERE UPPER(TRIM(traceNo)) = ?', [identity || trace]);
    // 拆包剩余新码沿用它的退货来源额度，扣减仍落在原实收记录上。
    const remainingLabels = await database.getAllAsync<UnpackRecord>(
      `SELECT * FROM unpack_records WHERE label_type = 'remaining'
       AND ${packageKey ? directMatch : '(UPPER(TRIM(traceNo)) = ? OR UPPER(TRIM(new_traceNo)) = ?)'}`,
      packageKey ? [identity] : [trace, trace]);
    const parentIds = Array.from(new Set(remainingLabels.map(row => row.original_material_id)));
    if (parentIds.length) {
      const origins = await database.getAllAsync<{ return_id: string }>(
        `SELECT return_id FROM sales_return_allocations WHERE material_id IN (${parentIds.map(() => '?').join(',')})`, parentIds);
      const originIds = Array.from(new Set(origins.map(row => row.return_id)));
      if (originIds.length) records.push(...await database.getAllAsync<SalesReturnStoredRow>(
        `SELECT * FROM sales_return_records WHERE id IN (${originIds.map(() => '?').join(',')})`, originIds));
    }
  } else {
    records = batch?.trim() ? await database.getAllAsync<SalesReturnStoredRow>(
      `SELECT * FROM sales_return_records WHERE COALESCE(TRIM(traceNo), '') = '' AND package_key IS NULL AND TRIM(batch) = ?`,
      [batch.trim()]) : [];
  }
  return records;
};

const getReturnCreditsWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  traceNo: string,
  inventoryCode: string,
  warehouseId?: string | null,
  batch?: string,
  sourceSnapshot?: readonly SalesReturnStoredRow[]
): Promise<Array<{ record: SalesReturnRecord; available: number }>> => {
  const records = sourceSnapshot ?? await getReturnSourcesWithDatabase(database, traceNo, batch);
  const code = inventoryCode.trim().toUpperCase();
  const unique = new Map<string, SalesReturnRecord>();
  for (const row of records) {
    if ((code && row.inventory_code.trim().toUpperCase() !== code) ||
      (warehouseId?.trim() && row.warehouse_id !== warehouseId.trim())) continue;
    unique.set(row.id, mapSalesReturnRecord(row));
  }
  const ids = [...unique.keys()];
  if (!ids.length) return [];
  const allocations = await database.getAllAsync<{ return_id: string; quantity: number }>(
    `SELECT return_id, quantity FROM sales_return_allocations WHERE return_id IN (${ids.map(() => '?').join(',')})`, ids);
  const consumed = new Map<string, number>();
  for (const item of allocations) consumed.set(item.return_id,
    (consumed.get(item.return_id) || 0) + Number(item.quantity));
  return [...unique.values()].sort((a, b) => a.returned_at.localeCompare(b.returned_at) || a.id.localeCompare(b.id))
    .map(record => ({ record, available: Math.max(0, record.quantity - (consumed.get(record.id) || 0)) }));
};

export const getReturnedTraceAllowance = async (
  traceNo: string, inventoryCode: string, warehouseId?: string
): Promise<{ quantity: number; hasHistory: boolean }> => runDatabaseReadWithRetry('getReturnedTraceAllowance', async () => {
  const credits = await getReturnCreditsWithDatabase(getDb(), traceNo, inventoryCode, warehouseId);
  const sale = traceNo.trim() ? await getDb().getFirstAsync<{ id: string }>(
    'SELECT id FROM materials WHERE UPPER(TRIM(traceNo)) = ? LIMIT 1', [getTraceIdentity(traceNo)]) : null;
  const label = traceNo.trim() ? await getDb().getFirstAsync<{ id: string }>(
    'SELECT id FROM unpack_records WHERE UPPER(TRIM(traceNo)) = ? OR UPPER(TRIM(new_traceNo)) = ? LIMIT 1',
    [getTraceIdentity(traceNo), getTraceIdentity(traceNo)]) : null;
  return { quantity: credits.reduce((sum, item) => sum + item.available, 0),
    hasHistory: credits.length > 0 || !!sale || !!label };
});

const allocateSalesReturnWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  material: Pick<MaterialWritePayload, 'id' | 'traceNo' | 'inventory_code' | 'warehouse_id' | 'batch' | 'package_key'>,
  quantity: number,
  pairId = ''
): Promise<void> => {
  // Both scope checks run inside this write transaction. Read the source once,
  // then apply each scope without repeating trace/remaining-label lookups.
  const sources = await getReturnSourcesWithDatabase(database, material.traceNo || '', material.batch, material.package_key);
  if (sources.length === 0) return;
  const warehouseScope = isInternalLabelPackageKey(material.package_key) ? undefined : material.warehouse_id;
  const credits = await getReturnCreditsWithDatabase(database, material.traceNo || '',
    material.inventory_code || '', warehouseScope, material.batch, sources);
  if (!credits.length) {
    if (material.traceNo?.trim() || material.package_key) {
      const otherScope = await getReturnCreditsWithDatabase(database, material.traceNo || '', '', undefined, undefined, sources);
      if (otherScope.length) throw new Error(`${material.package_key ? '该包装' : '该追溯码'}已关联销售退货，存货编码或回库仓库与当前出库不一致，本次未录入`);
    }
    return; // 未涉及退货的普通库存沿用原规则。
  }
  const existing = await database.getAllAsync<{ quantity: number }>(
    'SELECT quantity FROM sales_return_allocations WHERE material_id = ? AND pair_id = ?', [material.id || '', pairId]);
  if (existing.length) {
    if (existing.reduce((sum, row) => sum + Number(row.quantity), 0) !== quantity) {
      throw new Error('退货再次出库任务已保存且数量不同，请重新加载核对');
    }
    return;
  }
  const available = credits.reduce((sum, item) => sum + item.available, 0);
  if ((material.traceNo?.trim() || material.package_key) && quantity > available) {
    throw new Error(`退货可再次出库数量仅 ${available}，本次 ${quantity} 超出已验收数量`);
  }
  let remaining = Math.min(quantity, available);
  for (const item of credits) {
    const allocated = Math.min(item.available, remaining);
    if (!allocated) continue;
    await database.runAsync(
      'INSERT INTO sales_return_allocations (id, return_id, material_id, pair_id, quantity, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [generateId(), item.record.id, material.id || '', pairId, allocated, getISODateTime()]);
    remaining -= allocated;
    if (!remaining) break;
  }
};

export const saveSalesReturnWithOrder = async (params: {
  material: MaterialWritePayload; requiredQuantity: number; notes?: string
}): Promise<SalesReturnRecord> => {
  const material = prepareMaterialWritePayload(params.material);
  const quantity = parseQuantity(material.quantity, { min: 1 });
  const required = parseQuantity(params.requiredQuantity, { min: 1 });
  if (quantity === null || required === null) throw new Error('退货实收数量和应退数量必须为正整数');
  if (!material.order_no?.trim() || !material.customer_name?.trim() ||
    !material.warehouse_id?.trim() || !material.inventory_code?.trim() || !material.model?.trim()) {
    throw new Error('退货单、客户、仓库或存货信息不完整，本次未录入');
  }
  if (typeof material.raw_content !== 'string' || !material.raw_content.trim()) {
    throw new Error('退货扫码原始内容为空，本次未录入');
  }
  return runExclusiveWriteTransaction(getDb(), 'saveSalesReturnWithOrder', async transaction => {
    const existing = await transaction.getFirstAsync<SalesReturnStoredRow>(
      'SELECT * FROM sales_return_records WHERE id = ?', [material.id || '']);
    if (existing) {
      const same = ['order_no', 'customer_name', 'warehouse_id', 'inventory_code', 'model', 'version',
        'package', 'batch', 'traceNo', 'sourceNo', 'productionDate', 'raw_content', 'erp_account_key', 'separator', 'package_key']
        .every(key => normalizeComparableText(existing[key as keyof SalesReturnStoredRow]) ===
          normalizeComparableText(material[key as keyof MaterialWritePayload]));
      const fieldsKey = (fields?: Record<string, string>) => JSON.stringify(Object.entries(fields || {})
        .sort(([left], [right]) => left.localeCompare(right)));
      if (!same || Number(existing.quantity) !== quantity ||
        fieldsKey(safeJsonParseNullable<Record<string, string>>(existing.customFields ?? null,
          'salesReturn.idempotencyFields') || undefined) !== fieldsKey(material.customFields)) {
        throw new Error('退货扫码任务已保存且内容不同，请重新加载核对');
      }
      return mapSalesReturnRecord(existing);
    }
    if (await transaction.getFirstAsync('SELECT id FROM materials WHERE id = ?', [material.id || ''])) {
      throw new Error('退货扫码任务 ID 与已有出库记录冲突');
    }
    await validateInternalLabelMaterial(transaction, material);
    const prior = await transaction.getAllAsync<SalesReturnStoredRow>(
      'SELECT * FROM sales_return_records WHERE order_no = ? AND warehouse_id = ?',
      [material.order_no.trim(), material.warehouse_id!.trim()]);
    const traceNo = material.traceNo?.trim() || '';
    const packageKey = material.package_key;
    if (packageKey && prior.some(row => packageKeysMatch(row.package_key, packageKey))) {
      throw new SalesReturnScanRejectionError('此包装已在本退货单登记，本次未录入');
    }
    if (traceNo && prior.some(row => getTraceIdentity(row.traceNo) === getTraceIdentity(traceNo))) {
      throw new SalesReturnScanRejectionError(`追溯码 ${traceNo} 已在本退货单登记，本次未录入`);
    }
    const received = prior.filter(row => row.inventory_code.trim().toUpperCase() === material.inventory_code!.trim().toUpperCase())
      .reduce((sum, row) => sum + Number(row.quantity), 0);
    if (received + quantity > required) {
      throw new SalesReturnScanRejectionError(`退货数量超出应退数量，应退 ${required}、已收 ${received}、本次 ${quantity}`);
    }
    // MED-1 fix: legacy returns written before the packageKey field existed identify only
    // by traceNo. getReturnSourcesWithDatabase does not include them when searching by
    // packageKey, so merge them into the source snapshot before the first credit query.
    // This ensures the "already returned" gate and the per-shipment cap both operate on the
    // same complete set, with correct allocation-adjusted available quantities.
    const identity = getTraceIdentity(traceNo);
    const previousReturnsBase = traceNo || packageKey
      ? await getReturnSourcesWithDatabase(transaction, traceNo, undefined, packageKey) : [];
    let previousReturns = previousReturnsBase;
    if (packageKey && identity) {
      const legacyRows = await transaction.getAllAsync<SalesReturnStoredRow>(
        'SELECT * FROM sales_return_records WHERE UPPER(TRIM(traceNo)) = ?', [identity]);
      const toAdd = legacyRows.filter(row =>
        !row.package_key?.trim() &&
        row.inventory_code.trim().toUpperCase() === material.inventory_code!.trim().toUpperCase() &&
        !previousReturnsBase.some(r => r.id === row.id));
      if (toAdd.length) previousReturns = [...previousReturnsBase, ...toAdd];
    }
    const credits = await getReturnCreditsWithDatabase(transaction, traceNo, material.inventory_code!, undefined, undefined, previousReturns);
    if (credits.some(item => item.available > 0)) {
      throw new SalesReturnScanRejectionError(
        `${packageKey ? '此包装' : `追溯码 ${traceNo}`}已验收回库且尚未再次发出，本次未录入`
      );
    }
    const source = await checkSalesReturnSourceWithDatabase(transaction, {
      traceNo, packageKey, batch: material.batch, inventoryCode: material.inventory_code!,
      customerName: material.customer_name, accountKey: material.erp_account_key,
    });
    if (source.shippedQuantity !== undefined) {
      // Use a Set so that any of the tracked source IDs counts, not just the first one.
      // A multi-split shipment can produce sourceMaterialIds with more than one entry,
      // and older return receipts may reference a different entry in that set.
      const shipmentIds = new Set(source.sourceMaterialIds);
      // credits already includes legacy records (from the merged previousReturns above).
      const receipts = new Map(credits.map(({ record }) => [record.id, record]));
      let returnedForShipment = 0;
      for (const record of receipts.values()) {
        const sameLabel = packageKey && record.package_key?.trim() ? packageKeysMatch(record.package_key, packageKey) :
          !!identity && getTraceIdentity(record.traceNo) === identity;
        if (record.source_kind === 'trace_matched' && sameLabel
            && record.source_material_ids.some(id => shipmentIds.has(id))) {
          returnedForShipment += record.quantity;
        }
      }
      const remaining = Math.max(0, source.shippedQuantity - returnedForShipment);
      if (quantity > remaining) {
        throw new SalesReturnScanRejectionError(
          `退货数量超出原发货可退数量，原发货 ${source.shippedQuantity}、本次最多可退 ${remaining}，本次未录入`
        );
      }
    }
    const timestamp = material.scanned_at || getISODateTime();
    const userNotes = params.notes?.trim() || '';
    const notes = buildStoredSalesReturnNotes({ quantity,
      source_kind: source.kind, batch: material.batch, user_notes: userNotes, package_key: packageKey });
    const row: SalesReturnStoredRow = {
      ...material, id: material.id!, operation_type: 'sales_return', quantity,
      order_no: material.order_no.trim(), customer_name: material.customer_name.trim(),
      warehouse_id: material.warehouse_id!, warehouse_name: material.warehouse_name || '',
      inventory_code: material.inventory_code!, package: material.package || '', version: material.version || '',
      productionDate: material.productionDate || '', traceNo, sourceNo: material.sourceNo || '',
      raw_content: material.raw_content, scanned_at: timestamp, returned_at: timestamp,
      source_kind: source.kind, source_material_ids: JSON.stringify(source.sourceMaterialIds), notes, user_notes: userNotes,
      customFields: material.customFields ? JSON.stringify(material.customFields) : null,
    };
    const columns = ['id', 'order_no', 'customer_name', 'warehouse_id', 'warehouse_name', 'erp_account_key',
      'inventory_code', 'model', 'version', 'package', 'batch', 'quantity', 'productionDate', 'traceNo',
      'sourceNo', 'raw_content', 'separator', 'customFields', 'rule_id', 'rule_name', 'scanned_at', 'returned_at',
      'source_kind', 'source_material_ids', 'notes', 'user_notes', 'package_key'] as const;
    await transaction.runAsync(`INSERT INTO sales_return_records (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
      columns.map(column => row[column] ?? null));
    return mapSalesReturnRecord(row);
  });
};

export const getSalesReturnById = async (id: string): Promise<SalesReturnRecord | null> =>
  runDatabaseReadWithRetry('getSalesReturnById', async () => {
    const row = await getDb().getFirstAsync<SalesReturnStoredRow>('SELECT * FROM sales_return_records WHERE id = ?', [id.trim()]);
    return row ? mapSalesReturnRecord(row) : null;
  });

export const getSalesReturnsByOrder = async (orderNo: string, warehouseId?: string): Promise<SalesReturnRecord[]> =>
  runDatabaseReadWithRetry('getSalesReturnsByOrder', async () => {
    const params = [orderNo.trim()];
    const scope = warehouseId?.trim() ? ' AND warehouse_id = ?' : '';
    if (scope) params.push(warehouseId!.trim());
    const rows = await getDb().getAllAsync<SalesReturnStoredRow>(
      `SELECT * FROM sales_return_records WHERE order_no = ?${scope} ORDER BY returned_at DESC, id DESC`, params);
    return rows.map(mapSalesReturnRecord);
  });

export const findOutboundOrderWarehouseConflict = async (
  orderNo: string, warehouseId: string, accountKey: string
): Promise<{ warehouse_id: string | null; warehouse_name: string | null } | null> =>
  runDatabaseReadWithRetry('findOutboundOrderWarehouseConflict', async () => {
    const database = getDb();
    const params = [orderNo.trim(), warehouseId, accountKey];
    const conditions = `order_no = ? AND (warehouse_id IS NULL OR warehouse_id != ?)
      AND (erp_account_key = ? OR erp_account_key IS NULL OR erp_account_key = '')`;
    type WarehouseRow = { warehouse_id: string | null; warehouse_name: string | null };
    const [outbound, returned] = await Promise.all([
      database.getFirstAsync<WarehouseRow>(`SELECT warehouse_id, warehouse_name FROM materials
        WHERE ${conditions} AND (operation_type = 'outbound' OR operation_type IS NULL OR operation_type = '')
        LIMIT 1`, params),
      database.getFirstAsync<WarehouseRow>(`SELECT warehouse_id, warehouse_name FROM sales_return_records
        WHERE ${conditions} LIMIT 1`, params),
    ]);
    return outbound ?? returned;
  });

const deleteSalesReturnWithDatabase = async (database: SQLite.SQLiteDatabase, id: string): Promise<void> => {
  if (!await database.getFirstAsync('SELECT id FROM sales_return_records WHERE id = ?', [id])) {
    throw new Error('退货记录不存在，请重新加载');
  }
  if (await database.getFirstAsync('SELECT id FROM sales_return_allocations WHERE return_id = ? LIMIT 1', [id])) {
    throw new Error('该退货记录已有再次出库，请先撤销后续出库，再删除退货');
  }
  await database.runAsync('DELETE FROM sales_return_records WHERE id = ?', [id]);
};

export const deleteSalesReturn = async (id: string): Promise<void> => {
  if (!id?.trim()) throw new Error('退货记录 ID 为空');
  await runExclusiveWriteTransaction(getDb(), 'deleteSalesReturn', database =>
    deleteSalesReturnWithDatabase(database, id.trim()));
};

export const updateSalesReturnNotes = async (id: string, userNotes: string): Promise<void> => {
  if (!id?.trim() || typeof userNotes !== 'string') throw new Error('退货记录或备注无效');
  await runExclusiveWriteTransaction(getDb(), 'updateSalesReturnNotes', async database => {
    const row = await database.getFirstAsync<SalesReturnStoredRow>(
      'SELECT * FROM sales_return_records WHERE id = ?', [id.trim()]);
    if (!row) throw new Error('退货记录不存在，请重新加载');
    const supplemental = userNotes.trim();
    await database.runAsync('UPDATE sales_return_records SET user_notes = ?, notes = ? WHERE id = ?',
      [supplemental, buildStoredSalesReturnNotes({ ...mapSalesReturnRecord(row), user_notes: supplemental }), id.trim()]);
  });
};

const buildSalesReturnOrders = (records: SalesReturnRecord[]): Order[] => {
  const groups = new Map<string, Order>();
  for (const record of records) {
    const key = `${record.order_no}\u0000${record.warehouse_id || ''}`;
    const previous = groups.get(key);
    if (previous) {
      if (record.returned_at < previous.created_at) previous.created_at = record.returned_at;
      continue;
    }
    groups.set(key, { id: `sales_return:${record.warehouse_id || ''}:${record.order_no}`,
      order_no: record.order_no, customer_name: record.customer_name,
      warehouse_id: record.warehouse_id, warehouse_name: record.warehouse_name,
      created_at: record.returned_at, operation_type: 'sales_return' });
  }
  return [...groups.values()];
};

export const getQueryOrder = async (orderNo: string, warehouseId?: string): Promise<Order | null> => {
  const returned = buildSalesReturnOrders(await getSalesReturnsByOrder(orderNo, warehouseId))[0];
  return returned || getOrder(orderNo, warehouseId);
};

export const getQueryMaterialsByOrder = async (orderNo: string, warehouseId?: string): Promise<MaterialRecord[]> => {
  const [outbound, returned] = await Promise.all([
    getMaterialsByOrder(orderNo, warehouseId), getSalesReturnsByOrder(orderNo, warehouseId),
  ]);
  return [...outbound, ...returned].sort((a, b) => b.scanned_at.localeCompare(a.scanned_at) || b.id.localeCompare(a.id));
};

export const getQueryFilteredOrders = async (params: Parameters<typeof getFilteredOrders>[0]): Promise<Order[]> => {
  const [ordinary, returned] = await Promise.all([
    getFilteredOrders(params), runDatabaseReadWithRetry('getQueryFilteredOrders.returns', () =>
      getDb().getAllAsync<SalesReturnStoredRow>('SELECT * FROM sales_return_records')),
  ]);
  const rows = returned.map(mapSalesReturnRecord);
  const keyword = params.searchText?.trim().toLowerCase() || '';
  const isTraceSearch = params.searchType === 'trace' && !!keyword;
  const batchOrderKeys = params.searchType === 'batch' && keyword ? new Set(rows
    .filter(record => normalizeOrderBatch(record.batch) === keyword).map(getOrderBusinessKey)) : undefined;
  const allReturnOrders = buildSalesReturnOrders(rows);
  const scopedReturnOrders = filterOrdersInMemory(allReturnOrders, {
    ...params, searchText: isTraceSearch ? undefined : params.searchText, batchOrderKeys,
  });
  const returnOrders = isTraceSearch
    ? attachOrderTraceMatches(scopedReturnOrders, rows.flatMap(record => collectTraceMatches(record, keyword)))
    : scopedReturnOrders;
  const returnKeys = new Set(allReturnOrders.map(getOrderBusinessKey));
  return sortOrdersByOrderNo(deduplicateOrdersByBusinessKey([
    ...ordinary.filter(order => !returnKeys.has(getOrderBusinessKey(order))), ...returnOrders,
  ]));
};

// ========== 物料相关函数 ==========

// 创建批量任务时生成并保存 operationId。重提必须保留原 ID、明细和顺序。
export const addMaterialsBatch = async (
  materials: Array<{
    order_no: string;
    customer_name?: string;
    operation_type?: string;
    model: string;
    batch?: string;
    quantity?: number | string;
    package?: string;
    version?: string;
    productionDate?: string;
    traceNo?: string;
    sourceNo?: string;
    scanned_at?: string;
    raw_content: string;
    separator?: string;
    rule_id?: string;
    rule_name?: string;
    customFields?: Record<string, string>;
    warehouse_id?: string;
    warehouse_name?: string;
    inventory_code?: string;
  }>,
  operationId: string
): Promise<string[]> => {
  try {
    if (!operationId?.trim()) throw new Error('批量物料任务缺少 ID');
    const database = getDb();
    logger.log('[addMaterialsBatch] 开始批量添加，数量:', materials.length);

    const idBase = 'material-batch:' + encodeURIComponent(operationId);
    const preparedMaterials = materials.map((material, index) => {
      if (!material.order_no || typeof material.order_no !== 'string') {
        throw new Error('无效的 order_no');
      }
      if (!material.model || typeof material.model !== 'string') {
        throw new Error('无效的 model');
      }
      if (!material.raw_content || typeof material.raw_content !== 'string') {
        throw new Error('无效的 raw_content');
      }
      if (material.operation_type === 'sales_return') throw new Error('销售退货必须通过退货验收接口保存');
      const operationType = material.operation_type === 'inventory' ? 'inventory' : 'outbound';
      const quantity = parseQuantity(material.quantity, { min: operationType === 'outbound' ? 1 : 0 });
      if (quantity === null) throw new Error('物料数量无效，拒绝保存');
      return {
        ...material,
        id: idBase + ':' + index,
        customer_name: material.customer_name || '',
        operation_type: operationType,
        batch: material.batch || '',
        quantity,
      } satisfies MaterialWritePayload;
    });
    const ids = preparedMaterials.map(({ id }) => id);

    return await runExclusiveWriteTransaction(database, 'addMaterialsBatch', async (transactionDatabase) => {
      // ':' 和 ';' 在 SQLite 的二进制排序中相邻，按主键范围读取该任务的全部明细。
      const existing = await transactionDatabase.getAllAsync<MaterialRecordRow>(
        'SELECT * FROM materials WHERE id >= ? AND id < ?',
        [idBase + ':', idBase + ';']
      );
      if (existing.length > 0) {
        const existingById = new Map(existing.map(row => [row.id, row]));
        if (existing.length !== ids.length || ids.some(id => !existingById.has(id))) {
          throw new Error('批量物料任务已保存且明细不完整或不同，请重新加载核对');
        }
        for (const material of preparedMaterials) {
          const row = existingById.get(material.id)!;
          verifyExistingMaterialWrite(row, material, material.quantity, material.id);
          if ((row.customer_name || '') !== material.customer_name ||
              (row.warehouse_name || '') !== (material.warehouse_name || '') ||
              (row.rule_id || '') !== (material.rule_id || '') ||
              (row.rule_name || '') !== (material.rule_name || '') ||
              (material.scanned_at && row.scanned_at !== material.scanned_at)) {
            throw new Error('批量物料任务已保存且内容不同，请重新加载核对');
          }
        }
        return ids;
      }

      for (const material of preparedMaterials) {
        await insertMaterialWithDatabase(transactionDatabase, material);
      }
      return ids;
    });
  } catch (error) {
    logger.error('[addMaterialsBatch] 批量添加失败:', error);
    throw error;
  }
};

export type MaterialWritePayload = {
  id?: string;
  order_no: string;
  customer_name: string;
  operation_type?: 'inbound' | 'outbound' | 'inventory';
  model: string;
  batch: string;
  quantity: number;
  package?: string;
  version?: string;
  productionDate?: string;
  traceNo?: string;
  sourceNo?: string;
  package_key?: string;
  scanned_at?: string;
  raw_content: string;
  separator?: string; // 扫码时使用的分隔符
  rule_id?: string;
  rule_name?: string;
  customFields?: Record<string, string>;
  isUnpacked?: boolean;
  original_quantity?: string;
  remaining_quantity?: string;
  // 出库订单对应的仓库信息
  warehouse_id?: string;
  warehouse_name?: string;
  inventory_code?: string;
  erp_account_key?: string;
};

const prepareMaterialWritePayload = (material: MaterialWritePayload): MaterialWritePayload => ({
  ...material,
  id: material.id || generateId(),
  scanned_at: material.scanned_at || getISODateTime(),
});

const verifyMaterialWriteResult = (
  inserted: {
    id: string;
    order_no: string | null;
    operation_type: string | null;
    model: string | null;
    raw_content: string | null;
  } | null,
  material: MaterialWritePayload,
  materialId: string
): void => {
  if (!inserted) {
    throw new Error('物料写入后校验失败');
  }

  const expectedOperationType = material.operation_type || 'outbound';
  if (
    inserted.order_no !== (material.order_no || '') ||
    inserted.operation_type !== expectedOperationType ||
    inserted.model !== (material.model || '') ||
    inserted.raw_content !== material.raw_content
  ) {
    throw new Error(`物料写入幂等校验失败: ${materialId}`);
  }
};

const verifyExistingMaterialWrite = (
  existing: MaterialRecordRow,
  material: MaterialWritePayload,
  quantity: number,
  materialId: string
): void => {
  verifyMaterialWriteResult(existing, material, materialId);
  const sameValue = (left: unknown, right: unknown) => String(left ?? '') === String(right ?? '');
  const customFieldsKey = (fields?: Record<string, string> | null) =>
    JSON.stringify(Object.entries(fields || {}).sort(([left], [right]) => left.localeCompare(right)));
  if (!sameValue(existing.quantity, quantity) ||
    !sameValue(existing.warehouse_id, material.warehouse_id) ||
    !sameValue(existing.inventory_code, material.inventory_code) ||
    !sameValue(existing.batch, material.batch) ||
    !sameValue(existing.version, material.version) ||
    !sameValue(existing.traceNo, material.traceNo) ||
    !sameValue(existing.package, material.package) ||
    !sameValue(existing.productionDate, material.productionDate) ||
    !sameValue(existing.sourceNo, material.sourceNo) ||
    !sameValue(existing.package_key, material.package_key) ||
    customFieldsKey(safeJsonParseNullable<Record<string, string>>(existing.customFields ?? null,
      'materialIdempotency.customFields')) !== customFieldsKey(material.customFields)) {
    throw new Error(`扫码任务已保存且内容不同，请重新加载核对: ${materialId}`);
  }
};

const insertMaterialWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  material: MaterialWritePayload,
  deferReturnAllocation = false
): Promise<string> => {
  if (!material.order_no || typeof material.order_no !== 'string') {
    throw new Error('无效的 order_no');
  }
  if (typeof material.model !== 'string') {
    throw new Error('无效的 model');
  }
  if (!material.raw_content || typeof material.raw_content !== 'string') {
    throw new Error('无效的 raw_content');
  }

  const operationType = material.operation_type || 'outbound';
  if ((material.operation_type as string) === 'sales_return') throw new Error('销售退货必须通过退货验收接口保存');
  if (operationType === 'outbound') {
    if (material.model.trim() === '') {
      throw new Error('出库物料型号为空，拒绝保存');
    }
    if (!material.warehouse_id || material.warehouse_id.trim() === '') {
      throw new Error('出库物料缺少仓库ID，拒绝保存');
    }
  }

  const materialId = material.id || generateId();
  if (await database.getFirstAsync('SELECT id FROM sales_return_records WHERE id = ?', [materialId])) {
    throw new Error('出库扫码任务 ID 与退货记录冲突');
  }
  const scannedAt = material.scanned_at || getISODateTime();
  const quantity = parseQuantity(material.quantity, { min: operationType === 'outbound' ? 1 : 0 });
  if (quantity === null) {
    throw new Error(operationType === 'outbound' ? '出库数量必须为正整数，拒绝保存' : '物料数量无效，拒绝保存');
  }

  // A scan event owns its ID. Identical physical packs without trace numbers
  // still receive different IDs, while retrying one event cannot append it twice.
  const existing = await database.getFirstAsync<MaterialRecordRow>(
    'SELECT * FROM materials WHERE id = ?', [materialId]
  );
  if (existing) {
    verifyExistingMaterialWrite(existing, material, quantity, materialId);
    return materialId;
  }

  await validateInternalLabelMaterial(database, material);
  const trace = getTraceIdentity(material.traceNo);
  if (operationType === 'outbound' && trace && !material.package_key) {
    const remainder = await checkRemainingUnpackTrace(database, trace, material, await readOutboundTrace(database, trace));
    if (remainder?.warning) throw new UnpackTraceError(remainder.warning);
  }
  if (operationType === 'outbound' && material.package_key) {
    await assertPackageIsNotSplitWithDatabase(database, material.package_key);
    if (await findUsedOutboundPackage(database, material.package_key, material.warehouse_id) &&
        (await hasOutboundPackageInOrder(database, material.package_key, material.order_no, material.warehouse_id) ||
          !await hasPackageReturnAllowance(database, material.package_key, material.inventory_code, material.warehouse_id))) {
      throw new Error('此包装已出库，请核对标签');
    }
  }

  await database.runAsync(
    `INSERT OR IGNORE INTO materials (
      id, order_no, customer_name, operation_type, model, batch, quantity,
      package, version, productionDate, traceNo, sourceNo, scanned_at, raw_content,
      customFields, isUnpacked, original_quantity, remaining_quantity,
      warehouse_id, warehouse_name, inventory_code, rule_id, rule_name, package_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      materialId,
      material.order_no || '',
      material.customer_name || '',
      operationType,
      material.model || '',
      material.batch || '',
      quantity,
      material.package || '',
      material.version || '',
      material.productionDate || '',
      material.traceNo || '',
      material.sourceNo || '',
      scannedAt,
      material.raw_content,
      material.customFields ? JSON.stringify(material.customFields) : null,
      material.isUnpacked ? 1 : 0,
      material.original_quantity || null,
      material.remaining_quantity || null,
      material.warehouse_id || null,
      material.warehouse_name || null,
      material.inventory_code || null,
      material.rule_id || null,
      material.rule_name || null,
      material.package_key || null,
    ]
  );

  const inserted = await database.getFirstAsync<{
    id: string;
    order_no: string | null;
    operation_type: string | null;
    model: string | null;
    raw_content: string | null;
  }>(
    'SELECT id, order_no, operation_type, model, raw_content FROM materials WHERE id = ?',
    [materialId]
  );
  verifyMaterialWriteResult(inserted, material, materialId);

  const accountKey = material.erp_account_key || getErpAccountByOutboundOrderNo(material.order_no)?.key;
  if (accountKey) {
    await database.runAsync('UPDATE materials SET erp_account_key = ? WHERE id = ?', [accountKey, materialId]);
  }

  if (operationType === 'outbound' && !deferReturnAllocation) {
    await allocateSalesReturnWithDatabase(database, { ...material, id: materialId }, quantity);
  }

  return materialId;
};

const scheduleCheckpointAfterWrite = (): void => {
  if (isWebPlatform || ++committedWritesSinceCheckpoint < WRITE_CHECKPOINT_BATCH_SIZE) return;
  committedWritesSinceCheckpoint = 0;
  if (passiveCheckpointTimer !== null) return;
  passiveCheckpointTimer = setTimeout(() => {
    passiveCheckpointTimer = null;
    void checkpointDatabaseInBackground().catch(error => logger.warn('[SQLite] 日常 WAL 合并失败:', error));
  }, 500);
};

// 添加物料记录（完整版）
export const addMaterial = async (material: MaterialWritePayload): Promise<string> => {
  try {
    logger.log('[addMaterial] db状态', db ? '已初始化' : 'null');
    logger.log('[addMaterial] 全局isInitializing', isInitializing);

    const database = getDb();
    const preparedMaterial = prepareMaterialWritePayload(material);
    logger.log('[addMaterial] 获取数据库连接成功');
    return await runExclusiveWriteTransaction(database, 'addMaterial', async (transactionDatabase) => {
      return insertMaterialWithDatabase(transactionDatabase, preparedMaterial);
    });
  } catch (error) {
    logger.error('[addMaterial] 添加物料记录失败:', error);
    throw error;
  }
};

export const addMaterialWithOrder = async (
  material: MaterialWritePayload,
  customerName?: string,
  warehouse?: OrderWarehouseInfo
): Promise<string> => {
  try {
    const database = getDb();
    const preparedMaterial = prepareMaterialWritePayload(material);
    const materialId = await runExclusiveWriteTransaction(
      database,
      'addMaterialWithOrder',
      async (transactionDatabase) => {
        await upsertOrderWithDatabase(transactionDatabase, preparedMaterial.order_no, customerName, warehouse);
        return insertMaterialWithDatabase(transactionDatabase, preparedMaterial);
      }
    );
    return materialId;
  } catch (error) {
    logger.error('[addMaterialWithOrder] 保存出库物料失败:', error);
    throw error;
  }
};

// 获取物料记录
export const getMaterial = async (id: string): Promise<MaterialRecord | null> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[getMaterial] 无效的 id:', id);
      return null;
    }

    const result = await runDatabaseReadWithRetry('getMaterial', () =>
      getDb().getFirstAsync<MaterialRecordRow>('SELECT * FROM materials WHERE id = ?', [id.trim()])
    );

    if (!result) return getSalesReturnById(id.trim());

    // 转换 customFields
    return {
      ...result,
      customFields: safeJsonParseNullable<Record<string, string>>(result.customFields, 'database.safeJsonParseNullable') ?? undefined,
      isUnpacked: result.isUnpacked === 1,
    };
  } catch (error) {
    logger.error('[getMaterial] 获取物料记录失败:', error);
    throw error;
  }
};

export const getMaterialById = getMaterial;

// 获取订单下的所有物料记录
export const getMaterialsByOrder = async (
  orderNo: string,
  warehouseId?: string
): Promise<MaterialRecord[]> => {
  try {
    // 参数验证
    if (!orderNo || typeof orderNo !== 'string' || orderNo.trim() === '') {
      logger.warn('[getMaterialsByOrder] 无效的 orderNo:', orderNo);
      return [];
    }

    // Web's preview adapter projects matching bindings. On native SQLite,
    // already-coded scans need only the indexed order read, with no binding JOIN.
    let sql = isWebPlatform ? `SELECT
      m.*,
      COALESCE(NULLIF(TRIM(m.inventory_code), ''), ib.inventory_code) AS inventory_code
    FROM materials m
    LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
      ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(m.model) COLLATE NOCASE
      AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
        COALESCE(TRIM(m.version), '') COLLATE NOCASE
    WHERE m.order_no = ?` : `SELECT m.*, NULLIF(TRIM(m.inventory_code), '') AS inventory_code
    FROM materials m WHERE m.order_no = ?`;
    const params: SQLite.SQLiteBindValue[] = [orderNo.trim()];

    if (warehouseId && typeof warehouseId === 'string' && warehouseId.trim() !== '') {
      sql += ' AND m.warehouse_id = ?';
      params.push(warehouseId.trim());
    }

    sql += ' ORDER BY m.scanned_at DESC, m.id DESC';

    const results = await runDatabaseReadWithRetry('getMaterialsByOrder', async () => {
      const database = getDb();
      const rows = await database.getAllAsync<MaterialRecordRow>(sql, params);
      if (isWebPlatform) return rows;

      const missing = new Map<string, [string, string]>();
      for (const row of rows) {
        if (!row.inventory_code && typeof row.model === 'string') {
          missing.set(getHistoryBindingKey(row.model, row.version), [row.model, row.version ?? '']);
        }
      }
      if (missing.size === 0) return rows;

      const requested = [...missing.values()];
      const resolved = new Map<string, MaterialRecordRow['inventory_code']>();
      for (let offset = 0; offset < requested.length; offset += HISTORY_BINDING_LOOKUP_BATCH_SIZE) {
        const batch = requested.slice(offset, offset + HISTORY_BINDING_LOOKUP_BATCH_SIZE);
        const bindings = await database.getAllAsync<{
          scan_model: string; version: string; inventory_code: MaterialRecordRow['inventory_code'];
        }>(`SELECT TRIM(scan_model) AS scan_model, COALESCE(TRIM(version), '') AS version,
          CASE WHEN COUNT(DISTINCT NULLIF(UPPER(TRIM(inventory_code)), '')) = 1
            THEN MIN(NULLIF(TRIM(inventory_code), '')) ELSE NULL END AS inventory_code
          FROM ${INVENTORY_BINDING_LOOKUP_SOURCE}
          WHERE (TRIM(scan_model) COLLATE NOCASE, COALESCE(TRIM(version), '') COLLATE NOCASE)
            IN (VALUES ${batch.map(() => '(?, ?)').join(', ')})
          GROUP BY TRIM(scan_model) COLLATE NOCASE, COALESCE(TRIM(version), '') COLLATE NOCASE`,
        batch.flatMap(([model, version]) => [trimHistoryBindingText(model), trimHistoryBindingText(version)]));
        for (const binding of bindings) {
          resolved.set(getHistoryBindingKey(binding.scan_model, binding.version), binding.inventory_code);
        }
      }
      // Resolve each physical scan once. Conflicting or absent bindings stay NULL,
      // and the captured order/warehouse sort order is never changed by a JOIN.
      return rows.map(row => row.inventory_code || typeof row.model !== 'string' ? row : {
        ...row, inventory_code: resolved.get(getHistoryBindingKey(row.model, row.version)) ?? row.inventory_code,
      });
    });

    return results.map((r) => ({
      ...r,
      customFields: safeJsonParseNullable<Record<string, string>>(r.customFields, 'database.safeJsonParseNullable') ?? undefined,
      isUnpacked: r.isUnpacked === 1,
    }));
  } catch (error) {
    logger.error('[getMaterialsByOrder] 获取订单物料失败:', error);
    throw error;
  }
};

export const matchesLegacyPackage = (key: string, rule: QRCodeRule, content?: string): boolean => {
  if (!content) return false;
  try {
    return inspectQRCodeRule(content, rule).matched &&
      packageKeysMatch(buildPackageKey(rule, parseWithRule(content, rule).standardFields, FIELD_LABELS), key);
  } catch {
    return false; // 只使用仍能从原码完整还原的包装身份。
  }
};

const findLegacyPackage = async <T extends { raw_content?: string }>(
  database: SQLite.SQLiteDatabase,
  table: 'materials' | 'inbound_records',
  key: string,
  warehouseId?: string,
): Promise<T | undefined> => {
  const [ruleId, fields] = readPackageIdentity(key);
  const params: SQLite.SQLiteBindValue[] = [];
  let sql = `SELECT * FROM ${table} WHERE package_key IS NULL`;
  const box = fields.find(([field]) => field === 'sourceNo')?.[1];
  if (box) {
    sql += ' AND sourceNo = ?';
    params.push(box);
  } else {
    sql += ' AND rule_id = ?';
    params.push(ruleId);
  }
  if (table === 'materials') {
    sql += " AND operation_type = 'outbound'";
    if (warehouseId) {
      sql += " AND (warehouse_id = ? OR warehouse_id IS NULL OR warehouse_id = '')";
      params.push(warehouseId);
    }
  }
  const candidates = await database.getAllAsync<T>(`${sql} ORDER BY rowid DESC`, params);
  if (!candidates.length) return;
  const row = await database.getFirstAsync<RuleRecordRow>('SELECT * FROM qr_code_rules WHERE id = ?', [ruleId]);
  if (!row) return;
  const rule = { ...normalizeRuleRecord(row), packagingFields: fields.map(([field]) => field) };
  return candidates.find(candidate => matchesLegacyPackage(key, rule, candidate.raw_content));
};

class SplitPackageError extends Error {
  constructor(message = '此包装已拆包，请扫描拆包后的新标签') { super(message); }
}

const assertPackageIsNotSplitWithDatabase = async (database: SQLite.SQLiteDatabase, key: string): Promise<void> => {
  const split = await database.getFirstAsync<{ id: string }>(
    `SELECT id FROM unpack_records WHERE (${packageIdentitySql('parent_package_key')}) = ? LIMIT 1`,
    [getPackageMatchKey(key)]);
  if (split) throw new SplitPackageError();
};

type InternalLabelPackageRow = {
  label_json: string;
  state: 'active' | 'split';
  issued_revision: number;
  pending_job_id: string | null;
};

const readInternalLabelPackage = (database: SQLite.SQLiteDatabase, id: string) =>
  database.getFirstAsync<InternalLabelPackageRow>('SELECT * FROM internal_label_packages WHERE id = ?', [id]);

export const getInternalLabelSpecifications = async (
  packageKeys: readonly (string | null | undefined)[]
): Promise<Map<string, string>> => {
  const ids = new Set<string>();
  for (const key of packageKeys) {
    if (key && isInternalLabelPackageKey(key)) ids.add(key.slice(internalLabelPackageKey('').length));
  }
  if (ids.size === 0) return new Map();

  if (!db) await initDatabase();
  return runDatabaseReadWithRetry('getInternalLabelSpecifications', async () => {
    const packageIds = [...ids];
    const specifications = new Map<string, string>();
    const chunkSize = 400;
    for (let offset = 0; offset < packageIds.length; offset += chunkSize) {
      const batch = packageIds.slice(offset, offset + chunkSize);
      const rows = await getDb().getAllAsync<{ id: string; label_json: string }>(
        `SELECT id, label_json FROM internal_label_packages WHERE id IN (${batch.map(() => '?').join(', ')})`,
        batch
      );
      for (const row of rows) {
        const label = safeJsonParseNullable<Pick<InternalLabelPackage, 'specification'>>(
          row.label_json, 'internalLabel.specification'
        );
        if (typeof label?.specification === 'string' && label.specification.trim()) {
          specifications.set(internalLabelPackageKey(row.id), label.specification.trim());
        }
      }
    }
    return specifications;
  });
};

const requireInternalLabelWithDatabase = async (database: SQLite.SQLiteDatabase, content: string) => {
  const code = parseInternalLabel(content);
  const row = await readInternalLabelPackage(database, code.packageId);
  if (!row) throw new Error('这个内部包号尚未登记，请用新建内部标签生成二维码');
  if (row.state === 'split') throw new SplitPackageError();
  const label = JSON.parse(row.label_json) as InternalLabelPackage;
  if (code.revision !== label.revision) {
    if (row.pending_job_id && code.revision === row.issued_revision) {
      throw new Error('新版标签尚未启用，请在打印任务中确认换贴');
    }
    throw new Error('这张内部标签的版本已失效，请扫描当前有效标签');
  }
  if (code.inventoryCode !== label.inventoryCode || code.quantity !== label.quantity) {
    throw new Error('内部标签的存货编码或数量与登记记录不一致');
  }
  return { label, row };
};

const assertInternalLabelReprintAvailable = (row: InternalLabelPackageRow): void => {
  if (row.pending_job_id) throw new Error('该包已有待换贴的标签，请在打印任务中确认换贴或取消修改后再补打');
};

export const requireActiveInternalLabel = async (
  content: string,
  options: { forReprint?: boolean } = {},
): Promise<InternalLabelPackage> => {
  if (!db) await initDatabase();
  return runDatabaseReadWithRetry('requireActiveInternalLabel', async () => {
    const { label, row } = await requireInternalLabelWithDatabase(getDb(), content);
    // The physical old label stays active until replacement is confirmed, but
    // producing more copies during that handover would create stale labels.
    if (options.forReprint) assertInternalLabelReprintAvailable(row);
    return label;
  });
};

const validateInternalLabelMaterial = async (database: SQLite.SQLiteDatabase, material: MaterialWritePayload) => {
  if (!isInternalLabelInput(material.raw_content || '') && !isInternalLabelPackageKey(material.package_key)) return;
  const { label } = await requireInternalLabelWithDatabase(database, material.raw_content || '');
  if (material.package_key !== internalLabelPackageKey(label.packageId) ||
      material.inventory_code?.trim().toUpperCase() !== label.inventoryCode.toUpperCase() ||
      Number(material.quantity) !== label.quantity) {
    throw new Error('内部标签与本次登记的存货编码、数量或包号不一致');
  }
};

const insertInternalLabelPackage = (database: SQLite.SQLiteDatabase, label: InternalLabelPackage) =>
  database.runAsync(`INSERT INTO internal_label_packages
    (id, account_key, warehouse_code, inventory_code, label_json, state, issued_revision)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, [label.packageId, label.accountKey, label.warehouseCode,
    label.inventoryCode, JSON.stringify(label), 'active', label.revision]);

const insertInternalLabelJob = (database: SQLite.SQLiteDatabase, task: LabelReprintTask) =>
  database.runAsync('INSERT INTO internal_label_print_jobs (id, task_json, created_at) VALUES (?, ?, ?)',
    [task.id, JSON.stringify(task), task.createdAt]);

function decodeInternalLabelJob(id: string, json: string): LabelReprintTask | null {
  let task: unknown;
  try { task = JSON.parse(json); } catch { return null; }
  if (!isPlainObject(task) || task.id !== id || !isPlainObject(task.record)) return null;
  const record = task.record;
  if (typeof task.status !== 'string' || !['pending', 'submitting', 'submitted', 'failed'].includes(task.status) ||
      (task.internalAction !== 'create' && task.internalAction !== 'correction') ||
      typeof task.internalPackageId !== 'string' || !task.internalPackageId ||
      typeof task.sourceQr !== 'string' || !task.sourceQr || task.sourceQr !== record.source_qr ||
      typeof task.quantity !== 'number' || !Number.isSafeInteger(task.quantity) || task.quantity <= 0 || task.quantity !== record.quantity ||
      typeof task.createdAt !== 'string' || !Number.isFinite(Date.parse(task.createdAt)) ||
      !Number.isSafeInteger(task.attemptCount)) return null;
  if (!['model', 'version', 'batch', 'traceNo', 'boxNo', 'supplier', 'lastError', 'lastMessage', 'updatedAt']
    .every(key => typeof task[key] === 'string') ||
      !['model', 'version', 'batch', 'trace_no', 'source_no', 'supplier', 'package', 'production_date']
    .every(key => typeof record[key] === 'string') ||
      !['inventory_code', 'inventory_name', 'specification'].every(key => record[key] === undefined || typeof record[key] === 'string') ||
      (task.inventoryCode !== undefined && typeof task.inventoryCode !== 'string') ||
      !['retryAllowed', 'resultUnknown', 'internalActivated', 'internalCanceled']
    .every(key => task[key] === undefined || typeof task[key] === 'boolean')) return null;
  return task as unknown as LabelReprintTask;
}

const getInternalLabelJob = async (database: SQLite.SQLiteDatabase, id: string) => {
  const row = await database.getFirstAsync<{ task_json: string }>(
    'SELECT task_json FROM internal_label_print_jobs WHERE id = ?', [id]);
  if (!row) return null;
  const task = decodeInternalLabelJob(id, row.task_json);
  if (!task) throw new Error('内部标签任务记录异常，请核对原任务');
  return task;
};

// A returning page must see locally staged jobs and completed handovers, even
// while the originating page is gone. Printer/network requests are independent.
const pendingInternalLabelChanges = new Set<Promise<unknown>>();

async function writeInternalLabelChange<T>(context: string, change: (db: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  const operation = runExclusiveWriteTransaction(getDb(), context, change);
  pendingInternalLabelChanges.add(operation);
  try {
    return await operation;
  } finally {
    pendingInternalLabelChanges.delete(operation);
  }
}

export const registerInternalLabelPackages = async (
  entries: readonly { label: InternalLabelPackage; task: LabelReprintTask }[],
  options: { allowExistingStock?: boolean } = {},
): Promise<void> => {
  await writeInternalLabelChange('registerInternalLabelPackages', async database => {
    // Check once per stock before inserting the batch: multiple physical packs
    // in this batch are intentional. A concurrent second batch must confirm it.
    if (!options.allowExistingStock) {
      const checked = new Set<string>();
      for (const { label } of entries) {
        const key = JSON.stringify([label.accountKey, label.warehouseCode, label.inventoryCode.trim().toUpperCase()]);
        if (checked.has(key)) continue;
        checked.add(key);
        if (await hasInternalLabelStockWithDatabase(database, label)) {
          throw new Error('该存货已有内部包装，请核对已有标签；如需另建，请重新确认另建并打印');
        }
      }
    }
    for (const { label, task } of entries) {
      await insertInternalLabelPackage(database, label);
      await insertInternalLabelJob(database, task);
    }
  });
};

const hasInternalLabelStockWithDatabase = async (database: SQLite.SQLiteDatabase, stock: InternalLabelStock) =>
  !!await database.getFirstAsync(
    "SELECT id FROM internal_label_packages WHERE account_key = ? AND warehouse_code = ? AND UPPER(TRIM(inventory_code)) = UPPER(?) AND state = 'active' LIMIT 1",
    [stock.accountKey, stock.warehouseCode, stock.inventoryCode.trim()]);

export const hasInternalLabelPackageForStock = async (stock: InternalLabelStock): Promise<boolean> => {
  await initDatabase();
  return runDatabaseReadWithRetry('hasInternalLabelPackageForStock', () => hasInternalLabelStockWithDatabase(getDb(), stock));
};

const assertInternalLabelSourcePrintSubmitted = async (
  database: SQLite.SQLiteDatabase,
  label: InternalLabelPackage,
): Promise<void> => {
  if (!label.parentPackageId) return;
  const source = await database.getFirstAsync<{ pair_id: string }>(
    'SELECT pair_id FROM unpack_records WHERE package_key = ? LIMIT 1', [internalLabelPackageKey(label.packageId)]);
  const task = source && await database.getFirstAsync<Pick<UnpackPrintTask, 'status'>>(
    'SELECT status FROM unpack_print_tasks WHERE pair_id = ?', [source.pair_id]);
  if (task?.status !== 'submitted') {
    throw new Error('该标签的原拆包打印任务尚未提交成功，请先在原出库单处理该任务');
  }
};

export const stageInternalLabelCorrection = async (
  originalQr: string,
  quantity: number,
  createTask: (label: InternalLabelPackage) => LabelReprintTask,
): Promise<LabelReprintTask> => {
  return writeInternalLabelChange('stageInternalLabelCorrection', async database => {
    const { label, row } = await requireInternalLabelWithDatabase(database, originalQr);
    await assertInternalLabelSourcePrintSubmitted(database, label);
    if (row.pending_job_id) throw new Error('该包已有待换贴的标签，请在打印任务中处理');
    const revision = row.issued_revision + 1;
    const task = createTask({ ...label, quantity, revision });
    await insertInternalLabelJob(database, task);
    await database.runAsync('UPDATE internal_label_packages SET issued_revision = ?, pending_job_id = ? WHERE id = ?',
      [revision, task.id, label.packageId]);
    return task;
  });
};

export const readInternalLabelPrintTasks = async () => {
  // A rolled-back change still leaves a valid, readable history.
  await Promise.allSettled(pendingInternalLabelChanges);
  await initDatabase();
  return runDatabaseReadWithRetry('readInternalLabelPrintTasks', async () => {
    const rows = await getDb().getAllAsync<{ id: string; task_json: string }>(
      'SELECT id, task_json FROM internal_label_print_jobs ORDER BY created_at DESC, rowid DESC');
    const tasks: LabelReprintTask[] = [];
    const unreadableIds: string[] = [];
    for (const row of rows) {
      const task = decodeInternalLabelJob(row.id, row.task_json);
      if (task) tasks.push(task);
      else unreadableIds.push(row.id);
    }
    const isPending = (task: LabelReprintTask) => task.status === 'pending' || task.status === 'submitting' ||
      (task.status === 'failed' && task.retryAllowed !== false) ||
      (task.internalAction === 'correction' && !task.internalActivated && !task.internalCanceled);
    return { tasks: [...tasks.filter(isPending), ...tasks.filter(task => !isPending(task)).slice(0, 30)], unreadableIds };
  });
};

export const checkInternalLabelPrint = async (task: LabelReprintTask): Promise<void> => {
  await initDatabase();
  await runDatabaseReadWithRetry('checkInternalLabelPrint', async () => {
    const database = getDb();
    if (task.internalAction === 'correction') {
      const row = await readInternalLabelPackage(database, task.internalPackageId || '');
      const stored = await getInternalLabelJob(database, task.id);
      if (row?.state !== 'active' || row.pending_job_id !== task.id || stored?.sourceQr !== task.sourceQr) {
        throw new Error('这项修改任务已失效，请重新扫描当前标签');
      }
    } else {
      const { row } = await requireInternalLabelWithDatabase(database, task.sourceQr);
      assertInternalLabelReprintAvailable(row);
    }
  });
};

export const storeInternalLabelPrintTask = async (task: LabelReprintTask): Promise<LabelReprintTask | void> => {
  if (!task.internalAction) return;
  return runExclusiveWriteTransaction(getDb(), 'storeInternalLabelPrintTask', async database => {
    const existing = await getInternalLabelJob(database, task.id);
    if (!existing || existing.sourceQr !== task.sourceQr || existing.internalPackageId !== task.internalPackageId) {
      throw new Error('内部标签打印任务已失效，请重新加载任务');
    }
    if (existing.status === 'submitted' || existing.internalActivated || existing.internalCanceled) return existing;
    await database.runAsync('UPDATE internal_label_print_jobs SET task_json = ? WHERE id = ?', [JSON.stringify(task), task.id]);
  });
};

export const finishInternalLabelCorrection = async (taskId: string, activate: boolean): Promise<void> => {
  await writeInternalLabelChange('finishInternalLabelCorrection', async database => {
    const task = await getInternalLabelJob(database, taskId);
    if (!task?.internalPackageId || task.internalAction !== 'correction' || task.internalCanceled || task.internalActivated) {
      throw new Error('这项修改任务已结束');
    }
    const row = await readInternalLabelPackage(database, task.internalPackageId);
    if (row?.state !== 'active' || row.pending_job_id !== task.id) throw new Error('该包装状态已变化，请重新扫码');
    if (activate && task.status !== 'submitted') throw new Error('请先打印新版标签并确认出纸');
    const current = JSON.parse(row.label_json) as InternalLabelPackage;
    if (activate) await assertInternalLabelSourcePrintSubmitted(database, current);
    const label = activate ? { ...current, ...parseInternalLabel(task.sourceQr) } : current;
    await database.runAsync('UPDATE internal_label_packages SET label_json = ?, pending_job_id = NULL WHERE id = ?',
      [JSON.stringify(label), task.internalPackageId]);
    const finished = activate ? { ...task, internalActivated: true } : {
      ...task, status: 'failed', internalCanceled: true, retryAllowed: false, lastError: '已取消更正',
    };
    await database.runAsync('UPDATE internal_label_print_jobs SET task_json = ? WHERE id = ?', [JSON.stringify(finished), taskId]);
  });
};

export const assertPackageIsNotSplit = (key: string): Promise<void> =>
  runDatabaseReadWithRetry('assertPackageIsNotSplit', () =>
    assertPackageIsNotSplitWithDatabase(getDb(), key)
  );

const findUsedOutboundPackage = async (
  database: SQLite.SQLiteDatabase,
  key: string,
  warehouseId?: string,
): Promise<MaterialRecordRow | undefined> => {
  const internal = isInternalLabelPackageKey(key);
  const identity = getPackageMatchKey(key);
  if (internal) warehouseId = undefined;
  // 已拆包装的原码不能在其他仓库重新使用。普通出库记录沿用原有仓库范围。
  const split = await database.getFirstAsync<UnpackRecord>(
    `SELECT * FROM unpack_records WHERE (${packageIdentitySql('package_key')}) = ? AND label_type = 'shipped' LIMIT 1`, [identity]);
  if (split) {
    const material = await database.getFirstAsync<MaterialRecordRow>(
      'SELECT * FROM materials WHERE id = ?', [split.original_material_id]);
    if (material) return material;
    // 已发标签可被单独保留；就算原出库明细已不存在，仍须拦住原码。
    throw new SplitPackageError('此包装已出库，请核对标签');
  }
  const direct = await database.getFirstAsync<MaterialRecordRow>(
    `SELECT * FROM materials WHERE (${packageIdentitySql('package_key')}) = ?${warehouseId ? " AND (warehouse_id = ? OR warehouse_id IS NULL OR warehouse_id = '')" : ''} LIMIT 1`,
    warehouseId ? [identity, warehouseId] : [identity]);
  return direct || (internal ? undefined : await findLegacyPackage<MaterialRecordRow>(database, 'materials', key, warehouseId));
};

const hasOutboundPackageInOrder = async (
  database: SQLite.SQLiteDatabase, key: string, orderNo: string, warehouseId?: string,
): Promise<boolean> => !!await database.getFirstAsync(
  `SELECT id FROM materials WHERE (${packageIdentitySql('package_key')}) = ? AND order_no = ?${warehouseId ? ' AND warehouse_id = ?' : ''} LIMIT 1`,
  warehouseId ? [getPackageMatchKey(key), orderNo, warehouseId] : [getPackageMatchKey(key), orderNo]);

const hasPackageReturnAllowance = async (
  database: SQLite.SQLiteDatabase,
  key: string,
  inventoryCode?: string,
  warehouseId?: string,
): Promise<boolean> => {
  const sources = await getReturnSourcesWithDatabase(database, '', undefined, key);
  const scope = isInternalLabelPackageKey(key) ? undefined : warehouseId;
  const credits = await getReturnCreditsWithDatabase(database, '', inventoryCode || '', scope, undefined, sources);
  return credits.some(item => item.available > 0);
};

const findInboundPackage = async (database: SQLite.SQLiteDatabase, key: string): Promise<boolean> =>
  !!(await database.getFirstAsync(`SELECT id FROM inbound_records WHERE (${packageIdentitySql('package_key')}) = ? LIMIT 1`, [getPackageMatchKey(key)]) ||
    await findLegacyPackage(database, 'inbound_records', key));

export const checkInboundPackageExists = (key: string): Promise<boolean> =>
  runDatabaseReadWithRetry('checkInboundPackageExists', () =>
    findInboundPackage(getDb(), key)
  );

// 检查物料是否已存在
export const checkMaterialExists = async (
  orderNo: string,
  model: string,
  batch: string,
  sourceNo?: string,
  traceNo?: string,
  quantity?: string,
  warehouseId?: string,
  packageKey?: string,
): Promise<{ material: MaterialRecord | null; isUnpacked: boolean; canRescan: boolean; warning?: string }> => {
  const read = async (database: SQLite.SQLiteDatabase) => {

    // 参数验证
    if (!orderNo || typeof orderNo !== 'string' || orderNo.trim() === '') {
      logger.error('[checkMaterialExists] 无效的 orderNo:', orderNo);
      return { material: null, isUnpacked: false, canRescan: false };
    }

    const trimmedOrderNo = orderNo.trim();
    if (packageKey && !traceNo?.trim()) {
      await assertPackageIsNotSplitWithDatabase(database, packageKey);
      const existing = await findUsedOutboundPackage(database, packageKey, warehouseId);
      const canRescan = !!existing && existing.order_no !== trimmedOrderNo &&
        await hasPackageReturnAllowance(database, packageKey, existing.inventory_code, warehouseId) &&
        !await hasOutboundPackageInOrder(database, packageKey, trimmedOrderNo, warehouseId);
      return {
        material: existing ? { ...existing, isUnpacked: existing.isUnpacked === 1,
          customFields: safeJsonParseNullable<Record<string, string>>(existing.customFields, 'packaging.customFields') ?? undefined } : null,
        isUnpacked: existing?.isUnpacked === 1,
        canRescan,
      };
    }
    const trace = getTraceIdentity(traceNo);
    if (!trace) {
      return { material: null, isUnpacked: false, canRescan: false };
    }

    const mapMaterialRecord = (record: MaterialRecordRow): MaterialRecord => ({
      ...record,
      customFields: safeJsonParseNullable<Record<string, string>>(record.customFields, 'database.safeJsonParseNullable') ?? undefined,
      isUnpacked: record.isUnpacked === 1,
    });

    const trimmedWarehouseId =
      warehouseId && typeof warehouseId === 'string' && warehouseId.trim() !== ''
        ? warehouseId.trim()
        : null;

    const history = await readOutboundTrace(database, trace);
    const inScope = (row: { warehouse_id?: string }) =>
      !trimmedWarehouseId || !row.warehouse_id?.trim() || row.warehouse_id === trimmedWarehouseId;
    const existingInSameOrder = history.matches.find(row => inScope(row) && row.order_no === trimmedOrderNo);

    if (existingInSameOrder) {
      const material = mapMaterialRecord(existingInSameOrder);

      return { material, isUnpacked: !!material.isUnpacked, canRescan: false };
    }

    const remainder = await checkRemainingUnpackTrace(database, trace, {
      order_no: trimmedOrderNo, warehouse_id: trimmedWarehouseId || undefined, model, batch, quantity,
    }, history);
    if (remainder) {
      return { material: mapMaterialRecord(remainder.parent), isUnpacked: true,
        canRescan: !remainder.warning, warning: remainder.warning };
    }

    const existingInOtherOrder = history.matches.find(inScope);

    if (existingInOtherOrder) {
      const material = mapMaterialRecord(existingInOtherOrder);
      const returned = await getReturnCreditsWithDatabase(database, trace,
        material.inventory_code || '', trimmedWarehouseId);
      const canRescan = returned.some(item => item.available > 0);
      const warning = !material.warehouse_id?.trim()
        ? '历史出库记录缺少仓库，请核对'
        : undefined;
      return { material, isUnpacked: !!material.isUnpacked, canRescan, warning };
    }

    if (!history.labels.some(inScope)) {
      return { material: null, isUnpacked: false, canRescan: false };
    }
    let unpackTraceSql = `
      SELECT m.*
      FROM unpack_records u
      JOIN materials m ON m.id = u.original_material_id
      WHERE (UPPER(TRIM(u.traceNo)) = ? OR UPPER(TRIM(u.new_traceNo)) = ?)`;
    const unpackTraceParams: SQLite.SQLiteBindValue[] = [trace, trace];
    if (trimmedWarehouseId) {
      unpackTraceSql += " AND (u.warehouse_id = ? OR u.warehouse_id IS NULL OR u.warehouse_id = '')";
      unpackTraceParams.push(trimmedWarehouseId);
    }
    unpackTraceSql += `
      ORDER BY CASE WHEN u.label_type = 'shipped' THEN 0 ELSE 1 END,
               u.unpacked_at DESC,
               u.id DESC
      LIMIT 1`;

    const existingInUnpackRecord = await database.getFirstAsync<MaterialRecordRow>(
      unpackTraceSql,
      unpackTraceParams
    );
    if (existingInUnpackRecord) {
      const material = mapMaterialRecord(existingInUnpackRecord);
      const returned = await getReturnCreditsWithDatabase(database, trace,
        material.inventory_code || '', trimmedWarehouseId);
      return { material, isUnpacked: true, canRescan: returned.some(item => item.available > 0) };
    }

    return { material: null, isUnpacked: false, canRescan: false };
  };

  try {
    await waitForDatabaseConnectionReady();
    return await runDatabaseReadWithRetry('checkMaterialExists', () => useDatabaseOnQueue('checkMaterialExists', read));
  } catch (error) {
    logger.error('[checkMaterialExists] 检查物料重复失败:', error);
    if (error instanceof UnpackTraceError) throw error;
    if (packageKey && error instanceof SplitPackageError) throw error;
    throw new Error(packageKey ? '包装重复校验失败，请重试' : '追溯码重复校验失败，请重试');
  }
};

// 检查是否存在任意物料记录（用于轻量级业务数据判断）
export const hasAnyMaterials = async (): Promise<boolean> => {
  try {
    const result = await runDatabaseReadWithRetry('hasAnyMaterials', () =>
      getDb().getFirstAsync<{ has_materials: number }>(
        'SELECT 1 AS has_materials FROM materials LIMIT 1'
      )
    );
    return result?.has_materials === 1;
  } catch (error) {
    logger.error('[hasAnyMaterials] 检查物料数据是否存在失败:', error);
    throw error;
  }
};

export const hasAnyBusinessData = async (): Promise<boolean> => {
  try {
    if (isWebPlatform) return DATABASE_BACKUP_BUSINESS_TABLES.some(table => (mockTables[table]?.length || 0) > 0);
    const result = await runDatabaseReadWithRetry('hasAnyBusinessData', () =>
      getDb().getFirstAsync<{ exists: number }>(`
        SELECT CASE
          WHEN ${DATABASE_BACKUP_BUSINESS_TABLES.map(table => `EXISTS (SELECT 1 FROM ${table} LIMIT 1)`).join(' OR ')}
          THEN 1
          ELSE 0
        END AS [exists]
      `)
    );

    return result?.exists === 1;
  } catch (error) {
    logger.error('[hasAnyBusinessData] 检查业务数据是否存在失败:', error);
    throw error;
  }
};

// 获取所有物料记录
export const getAllMaterials = async (warehouseId?: string): Promise<MaterialRecord[]> => {
  try {
    let sql = `SELECT
      m.*,
      COALESCE(NULLIF(TRIM(m.inventory_code), ''), ib.inventory_code) AS inventory_code
    FROM materials m
    LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
      ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(m.model) COLLATE NOCASE
      AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
        COALESCE(TRIM(m.version), '') COLLATE NOCASE`;
    const params: SQLite.SQLiteBindValue[] = [];

    if (warehouseId) {
      sql += ' WHERE m.warehouse_id = ?';
      params.push(warehouseId);
    }

    sql += ' ORDER BY m.scanned_at DESC';

    const results = await runDatabaseReadWithRetry('getAllMaterials', () =>
      getDb().getAllAsync<MaterialRecordRow>(sql, params)
    );

    return results.map((r) => ({
      ...r,
      customFields: safeJsonParseNullable<Record<string, string>>(r.customFields, 'database.safeJsonParseNullable') ?? undefined,
      isUnpacked: r.isUnpacked === 1,
    }));
  } catch (error) {
    logger.error('获取物料列表失败:', error);
    throw error;
  }
};

export const getOutboundExportRows = async (warehouseId?: string): Promise<OutboundExportRow[]> => {
  try {
    const database = getDb();
    const conditions = ["m.operation_type = 'outbound'"];
    const params: SQLite.SQLiteBindValue[] = [];
    let sql = `SELECT
      COALESCE(m.order_no, '') AS order_no,
      COALESCE(m.customer_name, '') AS customer_name,
      COALESCE(m.warehouse_name, '') AS warehouse_name,
      COALESCE(NULLIF(TRIM(m.inventory_code), ''), ib.inventory_code, '') AS inventory_code,
      COALESCE(m.model, '') AS model,
      m.package_key AS package_key,
      COALESCE(m.batch, '') AS batch,
      COALESCE(m.quantity, 0) AS quantity,
      COALESCE(m.package, '') AS package,
      COALESCE(m.version, '') AS version,
      COALESCE(m.productionDate, '') AS productionDate,
      COALESCE(m.traceNo, '') AS traceNo,
      COALESCE(m.sourceNo, '') AS sourceNo,
      COALESCE(m.scanned_at, '') AS scanned_at
    FROM materials m
    LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
      ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(m.model) COLLATE NOCASE
      AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
        COALESCE(TRIM(m.version), '') COLLATE NOCASE`;

    if (warehouseId) {
      conditions.push('m.warehouse_id = ?');
      params.push(warehouseId);
    }

    sql += ` WHERE ${conditions.join(' AND ')}
      ORDER BY m.scanned_at DESC, m.id DESC`;

    const rows = await database.getAllAsync<OutboundExportRow & { package_key?: string | null }>(sql, params);
    const specifications = await getInternalLabelSpecifications(rows.map(row => row.package_key));
    return rows.map((row) => ({
      order_no: row.order_no || '',
      customer_name: row.customer_name || '',
      warehouse_name: row.warehouse_name || '',
      inventory_code: row.inventory_code || '',
      model: (row.package_key ? specifications.get(row.package_key) : undefined) ?? (row.model || ''),
      batch: row.batch || '',
      quantity: Number(row.quantity || 0),
      package: row.package || '',
      version: row.version || '',
      productionDate: row.productionDate || '',
      traceNo: row.traceNo || '',
      sourceNo: row.sourceNo || '',
      scanned_at: row.scanned_at || '',
    }));
  } catch (error) {
    logger.error('[getOutboundExportRows] 获取出库导出数据失败:', error);
    throw error;
  }
};

// 搜索物料记录
export const searchMaterials = async (params: {
  operation_type?: 'inbound' | 'outbound' | 'inventory';
  orderNo?: string;
  exactOrderNo?: string;
  customerName?: string;
  startDate?: string;
  endDate?: string;
  model?: string;
  batch?: string;
  warehouse_id?: string; // 添加 warehouse_id 参数
}): Promise<MaterialRecord[]> => {
  try {
    const conditions: string[] = [];
    const queryParams: SQLite.SQLiteBindValue[] = [];

    if (params.operation_type) {
      conditions.push('m.operation_type = ?');
      queryParams.push(params.operation_type);
    }

    if (params.exactOrderNo) {
      conditions.push('m.order_no = ?');
      queryParams.push(params.exactOrderNo);
    } else if (params.orderNo) {
      conditions.push('m.order_no LIKE ?');
      queryParams.push(`%${params.orderNo}%`);
    }

    if (params.customerName) {
      conditions.push('m.customer_name LIKE ?');
      queryParams.push(`%${params.customerName}%`);
    }

    if (params.warehouse_id) {
      conditions.push('m.warehouse_id = ?');
      queryParams.push(params.warehouse_id);
    }

    if (params.model) {
      conditions.push('m.model LIKE ?');
      queryParams.push(`%${params.model}%`);
    }

    if (params.batch) {
      conditions.push('m.batch LIKE ?');
      queryParams.push(`%${params.batch}%`);
    }

    if (params.startDate) {
      conditions.push('m.scanned_at >= ?');
      queryParams.push(params.startDate);
    }

    if (params.endDate) {
      const endDateTime = params.endDate + ' 23:59:59';
      conditions.push('m.scanned_at <= ?');
      queryParams.push(endDateTime);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT
      m.*,
      COALESCE(NULLIF(TRIM(m.inventory_code), ''), ib.inventory_code) AS inventory_code
    FROM materials m
    LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
      ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(m.model) COLLATE NOCASE
      AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
        COALESCE(TRIM(m.version), '') COLLATE NOCASE
    ${whereClause}
    ORDER BY m.scanned_at DESC, m.id DESC`;

    const results = await runDatabaseReadWithRetry('searchMaterials', () =>
      getDb().getAllAsync<MaterialRecordRow>(sql, queryParams)
    );

    return results.map((r) => ({
      ...r,
      customFields: safeJsonParseNullable<Record<string, string>>(r.customFields, 'database.safeJsonParseNullable') ?? undefined,
      isUnpacked: r.isUnpacked === 1,
    }));
  } catch (error) {
    logger.error('搜索物料记录失败:', error);
    throw error;
  }
};

// 删除任一拆包标签时撤销整次拆包，不能只留下成对标签中的一张。
const deleteMaterialsWithDatabase = async (
  transactionDatabase: SQLite.SQLiteDatabase,
  ids: string[],
  orderLabelIds?: ReadonlySet<string>
): Promise<void> => {
  const deleting = new Set(ids);
  // A fully shipped split stores a zero-quantity remainder for the pair, but never prints it.
  const physicalLabelSql = "(u.label_type != 'remaining' OR TRIM(u.new_quantity) != '0')";
  // When new_traceNo is NULL (legacy records before the field existed), the child label was
  // printed with the original traceNo. The fallback to u.traceNo is intentional: it correctly
  // matches subsequent outbounds that reference the child via the original trace.
  // A supplier label can move between warehouses. Avoid linking unrelated historical
  // products on trace alone, and prefer a package identity when both sides have one.
  const childTraceSql = "UPPER(COALESCE(NULLIF(TRIM(u.new_traceNo), ''), TRIM(u.traceNo), ''))";
  const returnedSources = await transactionDatabase.getAllAsync<{ source_material_ids: string }>(
    'SELECT source_material_ids FROM sales_return_records');
  for (const returned of returnedSources) {
    const sources = safeJsonParseNullable<string[]>(returned.source_material_ids, 'deleteMaterial.returnSources') || [];
    if (sources.some(id => deleting.has(id))) {
      throw new Error('该出库记录已关联销售退货，请先撤销后续出库及退货，保留原发货来源');
    }
  }
  for (const id of deleting) {
    const internalSplit = await transactionDatabase.getFirstAsync(
      `SELECT 1 FROM unpack_records WHERE original_material_id = ?
       AND (parent_package_key LIKE ? OR package_key LIKE ?) LIMIT 1`,
      [id, INTERNAL_LABEL_PACKAGE_LIKE, INTERNAL_LABEL_PACKAGE_LIKE]
    );
    if (internalSplit) throw new Error(INTERNAL_SPLIT_DELETE_MESSAGE);
    const dependents = await transactionDatabase.getAllAsync<{ id: string }>(
      `SELECT m.id FROM materials m
       WHERE m.id != ? AND EXISTS (
         SELECT 1 FROM unpack_records u
         WHERE u.original_material_id = ? AND ${physicalLabelSql} AND (
           (TRIM(COALESCE(u.package_key, '')) != '' AND
            (${packageIdentitySql('m.package_key')}) = (${packageIdentitySql('u.package_key')})) OR (
             ${childTraceSql} != ''
             AND (COALESCE(m.warehouse_id, '') = COALESCE(u.warehouse_id, '') OR (
               (TRIM(COALESCE(m.package_key, '')) = '' OR TRIM(COALESCE(u.package_key, '')) = '')
               AND (NULLIF(TRIM(m.inventory_code), '') IS NULL OR NULLIF(TRIM(u.inventory_code), '') IS NULL
                    OR TRIM(m.inventory_code) = TRIM(u.inventory_code) COLLATE NOCASE)
               AND (NULLIF(TRIM(m.batch), '') IS NULL OR NULLIF(TRIM(u.batch), '') IS NULL
                    OR TRIM(m.batch) = TRIM(u.batch) COLLATE NOCASE)
             ))
             AND (UPPER(TRIM(m.traceNo)) = ${childTraceSql} OR EXISTS (
               SELECT 1 FROM unpack_records next
               WHERE next.original_material_id = m.id AND UPPER(TRIM(next.traceNo)) = ${childTraceSql}
             ))
           )
         )
       )`, [id, id]
    );
    if (dependents.some(row => !deleting.has(row.id))) {
      throw new Error('拆包后的标签已有后续出库记录，请先撤销后续出库，再删除原拆包');
    }
    const labels = await transactionDatabase.getAllAsync<Pick<UnpackRecord, 'package_key' | 'traceNo' | 'new_traceNo'>>(
      `SELECT u.package_key, u.traceNo, u.new_traceNo FROM unpack_records u
       WHERE u.original_material_id = ? AND ${physicalLabelSql}`, [id]);
    for (const label of labels) {
      const packageIdentity = label.package_key?.trim() ? getPackageMatchKey(label.package_key) : '';
      // Legacy labels print traceNo when no separate child trace was assigned.
      const traceIdentity = getTraceIdentity(label.new_traceNo) || getTraceIdentity(label.traceNo);
      // Two known packages are compared by package identity. With a missing key, trace identifies the physical label across warehouses.
      const missingPackageCondition = packageIdentity ? " AND TRIM(COALESCE(package_key, '')) = ''" : '';
      for (const table of ['inbound_records', 'inventory_check_records'] as const) {
        if ((packageIdentity && await transactionDatabase.getFirstAsync(
          `SELECT id FROM ${table} WHERE (${packageIdentitySql('package_key')}) = ? LIMIT 1`, [packageIdentity]
        )) || (traceIdentity && await transactionDatabase.getFirstAsync(
          `SELECT id FROM ${table} WHERE UPPER(TRIM(traceNo)) = ?${missingPackageCondition} LIMIT 1`, [traceIdentity]
        ))) {
          throw new Error('拆包后的标签已有入库或盘点记录，请先撤销对应记录，再删除原拆包');
        }
      }
    }
  }
  for (const trimmedId of deleting) {
    const materialRow = await transactionDatabase.getFirstAsync<{
      order_no: string | null;
      warehouse_id: string | null;
    }>('SELECT order_no, warehouse_id FROM materials WHERE id = ?', [trimmedId]);
    const unpackPairs = await transactionDatabase.getAllAsync<{ id: string; pair_id: string }>(
      'SELECT id, pair_id FROM unpack_records WHERE original_material_id = ?', [trimmedId]);
    if (orderLabelIds && unpackPairs.some(label => !orderLabelIds.has(label.id))) {
      throw new Error('拆包记录与当前单据或仓库归属不一致，请核对后再删除');
    }
    for (const pair of unpackPairs) {
      await transactionDatabase.runAsync('DELETE FROM unpack_print_tasks WHERE pair_id = ?', [pair.pair_id]);
    }
    await transactionDatabase.runAsync('DELETE FROM sales_return_allocations WHERE material_id = ?', [trimmedId]);
    await transactionDatabase.runAsync('DELETE FROM unpack_records WHERE original_material_id = ?', [trimmedId]);
    await transactionDatabase.runAsync('DELETE FROM materials WHERE id = ?', [trimmedId]);

    if (materialRow?.order_no) {
      const remainingMaterial = await transactionDatabase.getFirstAsync<{ count: number }>(
        materialRow.warehouse_id
          ? 'SELECT COUNT(*) as count FROM materials WHERE order_no = ? AND warehouse_id = ?'
          : "SELECT COUNT(*) as count FROM materials WHERE order_no = ? AND (warehouse_id IS NULL OR warehouse_id = '')",
        materialRow.warehouse_id ? [materialRow.order_no, materialRow.warehouse_id] : [materialRow.order_no]
      );

      if ((remainingMaterial?.count || 0) === 0) {
        await transactionDatabase.runAsync(
          materialRow.warehouse_id
            ? 'DELETE FROM orders WHERE order_no = ? AND warehouse_id = ?'
            : "DELETE FROM orders WHERE order_no = ? AND (warehouse_id IS NULL OR warehouse_id = '')",
          materialRow.warehouse_id ? [materialRow.order_no, materialRow.warehouse_id] : [materialRow.order_no]
        );
      }
    }
  }
};

// 删除物料记录
export const deleteMaterial = async (id: string): Promise<void> => {
  try {
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[deleteMaterial] 无效的 id:', id);
      return;
    }
    await runExclusiveWriteTransaction(getDb(), 'deleteMaterial', async transactionDatabase => {
      const returned = await transactionDatabase.getFirstAsync('SELECT id FROM sales_return_records WHERE id = ?', [id.trim()]);
      if (returned) await deleteSalesReturnWithDatabase(transactionDatabase, id.trim());
      else await deleteMaterialsWithDatabase(transactionDatabase, [id.trim()]);
    });
  } catch (error) {
    logger.error('[deleteMaterial] 删除物料记录失败:', error);
    throw error;
  }
};

// 更新物料自定义字段
export const updateMaterialCustomFields = async (
  id: string,
  customFields: Record<string, string>
): Promise<void> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[updateMaterialCustomFields] 无效的 id:', id);
      return;
    }
    if (!customFields || typeof customFields !== 'object') {
      logger.warn('[updateMaterialCustomFields] 无效的 customFields:', customFields);
      return;
    }

    const database = getDb();
    await runExclusiveWriteTransaction(database, 'updateMaterialCustomFields', async (transactionDatabase) => {
      await transactionDatabase.runAsync('UPDATE materials SET customFields = ? WHERE id = ?', [
        JSON.stringify(customFields),
        id.trim(),
      ]);
    });
  } catch (error) {
    logger.error('[updateMaterialCustomFields] 更新物料自定义字段失败:', error);
    throw error;
  }
};

// 更新物料数量
export const updateMaterialQuantity = async (id: string, newQuantity: number): Promise<void> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[updateMaterialQuantity] 无效的 id:', id);
      return;
    }
    const parsedQuantity = parseQuantity(newQuantity, { min: 0 });
    if (parsedQuantity === null) {
      logger.warn('[updateMaterialQuantity] 无效的 newQuantity:', newQuantity);
      return;
    }

    const database = getDb();
    await runExclusiveWriteTransaction(database, 'updateMaterialQuantity', async (transactionDatabase) => {
      await assertSalesReturnLinkedMaterialEdit(transactionDatabase, id.trim(), { quantity: parsedQuantity });
      await updateMaterialWithDatabase(transactionDatabase, id.trim(), { quantity: parsedQuantity });
    });
  } catch (error) {
    logger.error('[updateMaterialQuantity] 更新物料数量失败:', error);
    throw error;
  }
};

type MaterialUpdatePayload = Partial<
  Pick<
    MaterialRecord,
    | 'model'
    | 'batch'
    | 'quantity'
    | 'package'
    | 'version'
    | 'productionDate'
    | 'traceNo'
    | 'sourceNo'
    | 'customer_name'
    | 'remaining_quantity'
    | 'original_quantity'
    | 'isUnpacked'
  >
>;

const assertSalesReturnLinkedMaterialEdit = async (
  database: SQLite.SQLiteDatabase, id: string, updates: MaterialUpdatePayload
): Promise<void> => {
  if (await database.getFirstAsync('SELECT id FROM sales_return_records WHERE id = ?', [id])) {
    throw new Error('退货数量及追溯信息不能直接修改，请撤销未再次出库的退货记录后重新验收');
  }
  const current = await database.getFirstAsync<MaterialRecord>('SELECT * FROM materials WHERE id = ?', [id]);
  if (!current) return;
  const sensitive = ['quantity', 'traceNo', 'model', 'batch', 'version', 'customer_name', 'original_quantity', 'remaining_quantity', 'isUnpacked'] as const;
  const changed = sensitive.some(key => updates[key] !== undefined &&
    (key === 'isUnpacked'
      ? Boolean(updates.isUnpacked) !== (current.isUnpacked === true || Number(current.isUnpacked) === 1)
      : normalizeComparableText(updates[key]) !== normalizeComparableText(current[key])));
  if (!changed) return;
  const allocated = await database.getFirstAsync('SELECT id FROM sales_return_allocations WHERE material_id = ? LIMIT 1', [id]);
  const sources = await database.getAllAsync<{ source_material_ids: string }>('SELECT source_material_ids FROM sales_return_records');
  if (allocated || sources.some(row =>
    (safeJsonParseNullable<string[]>(row.source_material_ids, 'materialEdit.returnSources') || []).includes(id))) {
    throw new Error('物料已关联销售退货或再次出库，不能直接修改数量和追溯信息，请先撤销后续记录');
  }
};

const MATERIAL_UPDATE_FIELDS = [
  'model',
  'batch',
  'quantity',
  'package',
  'version',
  'productionDate',
  'traceNo',
  'sourceNo',
  'customer_name',
  'remaining_quantity',
  'original_quantity',
  'isUnpacked',
] as const;

type MaterialUpdateField = (typeof MATERIAL_UPDATE_FIELDS)[number];

const isMaterialUpdateField = (key: string): key is MaterialUpdateField => {
  return (MATERIAL_UPDATE_FIELDS as readonly string[]).includes(key);
};

const DAILY_SEQUENCE_COLUMN_BY_TABLE = {
  inbound_records: 'inbound_no',
  inventory_check_documents: 'check_no',
} as const;

type DailySequenceTableName = keyof typeof DAILY_SEQUENCE_COLUMN_BY_TABLE;
type DailySequenceColumnName = (typeof DAILY_SEQUENCE_COLUMN_BY_TABLE)[DailySequenceTableName];

const isDailySequenceTableName = (value: string): value is DailySequenceTableName => {
  return value in DAILY_SEQUENCE_COLUMN_BY_TABLE;
};

const updateMaterialWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  id: string,
  updates: MaterialUpdatePayload
): Promise<void> => {
  if (updates.batch !== undefined || updates.productionDate !== undefined) {
    const current = await database.getFirstAsync<MaterialRecord>('SELECT * FROM materials WHERE id = ?', [id]);
    if (current && updates.batch !== undefined && (current.batch || '') !== updates.batch) throw new Error('批次只能由扫码解析，不允许手动修改');
    if (current && updates.productionDate !== undefined && (current.productionDate || '') !== updates.productionDate) {
      throw new Error('生产日期只能由扫码解析，不允许手动修改');
    }
  }
  const updateFields: string[] = [];
  const values: SQLite.SQLiteBindValue[] = [];

  Object.entries(updates as Record<string, unknown>).forEach(([key, value]) => {
    if (value !== undefined) {
      if (!isMaterialUpdateField(key)) {
        throw new Error(`非法的物料更新字段: ${key}`);
      }

      updateFields.push(`${key} = ?`);

      // 确保 INTEGER 类型的字段传入 number 类型
      if (key === 'quantity') {
        values.push(parseQuantity(value, { min: 0 }) ?? 0);
      } else if (key === 'isUnpacked') {
        values.push(value ? 1 : 0);
      } else if (value === null || typeof value === 'string' || typeof value === 'number') {
        values.push(value);
      } else {
        throw new Error(`非法的物料更新值类型: ${key}`);
      }
    }
  });

  if (updateFields.length === 0) {
    return;
  }

  values.push(id);
  await database.runAsync(`UPDATE materials SET ${updateFields.join(', ')} WHERE id = ?`, values);
};

// 更新物料信息
export const updateMaterial = async (id: string, updates: MaterialUpdatePayload): Promise<void> => {
  try {
    const database = getDb();
    await runExclusiveWriteTransaction(database, 'updateMaterial', async (transactionDatabase) => {
      await assertSalesReturnLinkedMaterialEdit(transactionDatabase, id, updates);
      await updateMaterialWithDatabase(transactionDatabase, id, updates);
    });
  } catch (error) {
    logger.error('更新物料信息失败:', error);
    throw error;
  }
};

// ========== 统计信息 ==========

// 获取本地日期字符串 (YYYY-MM-DD)
const getLocalDateString = (date: Date = new Date()): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// 获取统计信息
export const getStatistics = async (): Promise<{
  totalOrders: number;
  totalMaterials: number;
  totalQuantity: number;
  todayOrders: number;
  todayMaterials: number;
  todayQuantity: number;
}> => {
  try {
    const database = getDb();
    const todayPattern = `${getTodayLocal()}%`;
    const stats = await database.getFirstAsync<{
      totalOrders: number;
      totalMaterials: number;
      totalQuantity: number;
      todayOrders: number;
      todayMaterials: number;
      todayQuantity: number;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM orders) as totalOrders,
         (SELECT COUNT(*) FROM orders WHERE created_at LIKE ?) as todayOrders,
         (SELECT COUNT(*) FROM materials) as totalMaterials,
         (SELECT COALESCE(SUM(CAST(quantity AS INTEGER)), 0) FROM materials) as totalQuantity,
         (SELECT COUNT(*) FROM materials WHERE scanned_at LIKE ?) as todayMaterials,
         (SELECT COALESCE(SUM(CAST(quantity AS INTEGER)), 0) FROM materials WHERE scanned_at LIKE ?) as todayQuantity`,
      [todayPattern, todayPattern, todayPattern]
    );

    return {
      totalOrders: stats?.totalOrders || 0,
      totalMaterials: stats?.totalMaterials || 0,
      totalQuantity: stats?.totalQuantity || 0,
      todayOrders: stats?.todayOrders || 0,
      todayMaterials: stats?.todayMaterials || 0,
      todayQuantity: stats?.todayQuantity || 0,
    };
  } catch (error) {
    logger.error('获取统计信息失败:', error);
    return {
      totalOrders: 0,
      totalMaterials: 0,
      totalQuantity: 0,
      todayOrders: 0,
      todayMaterials: 0,
      todayQuantity: 0,
    };
  }
};

// ========== 拆包记录相关函数 ==========

// 获取所有拆包记录
export const getAllUnpackRecords = async (warehouseId?: string): Promise<UnpackRecord[]> => {
  try {
    let sql = `SELECT
      u.*,
      COALESCE(NULLIF(TRIM(u.inventory_code), ''), ib.inventory_code) AS inventory_code,
      NULLIF(TRIM(ib.supplier), '') AS supplier
    FROM unpack_records u
    LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
      ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(u.model) COLLATE NOCASE
      AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
        COALESCE(TRIM(u.version), '') COLLATE NOCASE`;
    const params: SQLite.SQLiteBindValue[] = [];

    if (warehouseId) {
      sql += ' WHERE u.warehouse_id = ?';
      params.push(warehouseId);
    }

    sql += ' ORDER BY u.unpacked_at DESC';

    const results = await runDatabaseReadWithRetry('getAllUnpackRecords', () =>
      getDb().getAllAsync<UnpackRecord>(sql, params)
    );
    return results;
  } catch (error) {
    logger.error('获取拆包记录失败:', error);
    throw error;
  }
};

// 获取待打印的拆包记录
export const getPendingUnpackRecords = async (warehouseId?: string): Promise<UnpackRecord[]> => {
  try {
    let sql = `SELECT
      u.*,
      COALESCE(NULLIF(TRIM(u.inventory_code), ''), ib.inventory_code) AS inventory_code,
      NULLIF(TRIM(ib.supplier), '') AS supplier
    FROM unpack_records u
    LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
      ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(u.model) COLLATE NOCASE
      AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
        COALESCE(TRIM(u.version), '') COLLATE NOCASE
    WHERE u.status = 'pending'`;
    const params: SQLite.SQLiteBindValue[] = [];

    if (warehouseId) {
      sql += ' AND u.warehouse_id = ?';
      params.push(warehouseId);
    }

    sql += ' ORDER BY u.unpacked_at DESC';

    const results = await runDatabaseReadWithRetry('getPendingUnpackRecords', () =>
      getDb().getAllAsync<UnpackRecord>(sql, params)
    );
    return results;
  } catch (error) {
    logger.error('获取待打印记录失败:', error);
    throw error;
  }
};

// 获取已打印的拆包记录
export const getPrintedUnpackRecords = async (): Promise<UnpackRecord[]> => {
  try {
    const results = await runDatabaseReadWithRetry('getPrintedUnpackRecords', () =>
      getDb().getAllAsync<UnpackRecord>(
        `SELECT
        u.*,
        COALESCE(NULLIF(TRIM(u.inventory_code), ''), ib.inventory_code) AS inventory_code,
        NULLIF(TRIM(ib.supplier), '') AS supplier
      FROM unpack_records u
      LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
        ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(u.model) COLLATE NOCASE
        AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
          COALESCE(TRIM(u.version), '') COLLATE NOCASE
      WHERE u.status = 'printed'
      ORDER BY u.unpacked_at DESC`
      )
    );
    return results;
  } catch (error) {
    logger.error('获取已打印记录失败:', error);
    throw error;
  }
};

type UnpackRecordInsert = {
  original_material_id: string;
  order_no: string;
  customer_name: string;
  model: string;
  batch: string;
  package: string;
  version: string;
  warehouse_id?: string;
  warehouse_name?: string;
  inventory_code?: string;
  original_quantity: string;
  new_quantity: string;
  productionDate: string;
  traceNo: string;
  new_traceNo: string;
  sourceNo: string;
  new_sourceNo?: string;
  package_key?: string;
  parent_package_key?: string;
  root_package_key?: string;
  package_supplier?: string;
  source_qr?: string;
  qr_field_count?: 6 | 7 | 8 | 10;
  inventory_name?: string;
  specification?: string;
  label_type: 'shipped' | 'remaining';
  pair_id: string;
  status: 'pending' | 'printed';
  notes: string;
  unpacked_at?: string;
};

const insertUnpackRecord = async (
  database: SQLite.SQLiteDatabase,
  record: UnpackRecordInsert,
  options?: {
    id?: string;
    createdAt?: string;
    updatedAt?: string;
    unpackedAt?: string;
  }
): Promise<UnpackRecord> => {
  const id = options?.id || generateId();
  const createdAt = options?.createdAt || getISODateTime();
  const updatedAt = options?.updatedAt || createdAt;
  const unpackedAt = options?.unpackedAt || record.unpacked_at || createdAt;

  await database.runAsync(
    `INSERT INTO unpack_records (
      id, original_material_id, order_no, customer_name, model, batch, package, version,
      warehouse_id, warehouse_name, inventory_code, original_quantity, new_quantity,
      productionDate, traceNo, new_traceNo, sourceNo, label_type, pair_id, status,
      notes, unpacked_at, printed_at, created_at, updated_at,
      new_sourceNo, package_key, parent_package_key, root_package_key, package_supplier, source_qr, inventory_name, specification, qr_field_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      record.original_material_id,
      record.order_no,
      record.customer_name,
      record.model,
      record.batch,
      record.package,
      record.version,
      record.warehouse_id || null,
      record.warehouse_name || null,
      record.inventory_code || null,
      record.original_quantity,
      record.new_quantity,
      record.productionDate,
      record.traceNo,
      record.new_traceNo,
      record.sourceNo,
      record.label_type,
      record.pair_id,
      record.status,
      record.notes,
      unpackedAt,
      null,
      createdAt,
      updatedAt,
      record.new_sourceNo ?? null,
      record.package_key ?? null,
      record.parent_package_key ?? null,
      record.root_package_key ?? null,
      record.package_supplier ?? null,
      record.source_qr ?? null,
      record.inventory_name ?? null,
      record.specification ?? null,
      record.qr_field_count ?? null,
    ]
  );

  return {
    id,
    original_material_id: record.original_material_id,
    order_no: record.order_no,
    customer_name: record.customer_name,
    model: record.model,
    batch: record.batch,
    package: record.package,
    version: record.version,
    warehouse_id: record.warehouse_id,
    warehouse_name: record.warehouse_name,
    inventory_code: record.inventory_code,
    original_quantity: record.original_quantity,
    new_quantity: record.new_quantity,
    productionDate: record.productionDate,
    traceNo: record.traceNo,
    new_traceNo: record.new_traceNo,
    sourceNo: record.sourceNo,
    new_sourceNo: record.new_sourceNo ?? null,
    package_key: record.package_key ?? null,
    parent_package_key: record.parent_package_key ?? null,
    root_package_key: record.root_package_key ?? null,
    package_supplier: record.package_supplier ?? null,
    ...(record.source_qr ? { source_qr: record.source_qr, inventory_name: record.inventory_name, specification: record.specification } : {}),
    ...(record.qr_field_count ? { qr_field_count: record.qr_field_count } : {}),
    label_type: record.label_type,
    pair_id: record.pair_id,
    status: record.status,
    notes: record.notes,
    unpacked_at: unpackedAt,
    printed_at: null,
    created_at: createdAt,
    updated_at: updatedAt,
  };
};

const normalizeSavedUnpackRecord = (record: UnpackRecord): UnpackRecord => {
  // Preserve frozen supplier/internal payloads; old rows have no variant metadata.
  const normalized = { ...record };
  if (normalized.qr_field_count == null) delete normalized.qr_field_count;
  if (record.source_qr) return { ...normalized,
    inventory_name: record.inventory_name ?? undefined,
    specification: record.specification ?? undefined,
  };
  delete normalized.source_qr;
  delete normalized.inventory_name;
  delete normalized.specification;
  return normalized;
};

// 添加拆包记录
export const addUnpackRecord = async (record: UnpackRecordInsert): Promise<string> => {
  try {
    const database = getDb();
    const insertedRecord = await insertUnpackRecord(database, record);
    return insertedRecord.id;
  } catch (error) {
    logger.error('添加拆包记录失败:', error);
    throw error;
  }
};

const allocateBoxSplitLabels = async (
  database: SQLite.SQLiteDatabase,
  material: MaterialRecordRow,
  supplier: string,
  shippedQuantity: number,
  remainingQuantity: number,
) => {
  const key = material.package_key!;
  const [, identityFields] = readPackageIdentity(key);
  if (!identityFields.some(([field]) => field === 'sourceNo')) {
    throw new Error('此包装的识别条件未勾选箱号，无法生成可区分的拆包标签');
  }
  const parent = await database.getFirstAsync<UnpackRecord>(
    `SELECT * FROM unpack_records WHERE (${packageIdentitySql('package_key')}) = ? LIMIT 1`, [getPackageMatchKey(key)]);
  const rootKey = parent?.root_package_key || getSplitPackageKey(key, material.sourceNo);
  const [, rootFields] = readPackageIdentity(rootKey);
  const rootBox = rootFields.find(([field]) => field === 'sourceNo')![1];
  const priorLabels = await database.getAllAsync<Pick<UnpackRecord, 'new_sourceNo'>>(
    `SELECT new_sourceNo FROM unpack_records WHERE (${packageIdentitySql('root_package_key')}) = ?`, [getPackageMatchKey(rootKey)]);
  const prefix = `${rootBox}-`;
  let index = priorLabels.reduce((max, label) => {
    const suffix = label.new_sourceNo?.slice(prefix.length);
    return suffix && /^\d+$/.test(suffix) ? Math.max(max, Number(suffix)) : max;
  }, 0);
  const rules = (await database.getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules')).map(normalizeRuleRecord)
    .filter(rule => rule.isActive);
  const makeChild = async (quantity: number) => {
    if (!quantity) return {};
    const sourceNo = `${prefix}${++index}`;
    const packageKey = getSplitPackageKey(key, sourceNo, quantity);
    const expectedFields = {
      model: material.model, version: material.version, package: material.package,
      batch: material.batch, productionDate: material.productionDate, quantity: String(quantity), sourceNo,
    };
    const qr = buildSplitBoxLabel(supplier, expectedFields);
    const rule = await detectRule(qr, rules, database);
    if (!rule) {
      throw new Error('拆包后的二维码无法匹配原规则，请检查分隔符、字段顺序或识别条件');
    }
    const parsed = parseWithRule(qr, rule).standardFields;
    if (Object.entries(expectedFields).some(([field, value]) => (parsed[field] || '') !== value) ||
      !packageKeysMatch(buildPackageKey(rule, parsed, FIELD_LABELS), packageKey)) {
      throw new Error('拆包标签与原规则字段不一致，请核对包装识别配置');
    }
    if (await findUsedOutboundPackage(database, packageKey, material.warehouse_id) ||
        await database.getFirstAsync(`SELECT id FROM unpack_records WHERE (${packageIdentitySql('package_key')}) = ? LIMIT 1`, [getPackageMatchKey(packageKey)])) {
      throw new Error(`拆包箱号 ${sourceNo} 已有记录，无法生成重复标签`);
    }
    return { new_sourceNo: sourceNo, package_key: packageKey };
  };
  return {
    shared: { parent_package_key: key, root_package_key: rootKey, package_supplier: supplier },
    shipped: await makeChild(shippedQuantity),
    remaining: await makeChild(remainingQuantity),
  };
};

const allocateInternalSplitLabels = async (
  database: SQLite.SQLiteDatabase,
  material: MaterialRecordRow,
  shippedQuantity: number,
  remainingQuantity: number,
) => {
  const { label, row } = await requireInternalLabelWithDatabase(database, material.raw_content);
  await assertInternalLabelSourcePrintSubmitted(database, label);
  if (row.pending_job_id) throw new Error('该包有待换贴的新版标签，请先处理打印任务再拆包');
  if (shippedQuantity + remainingQuantity !== label.quantity) {
    throw new Error('当前内部标签数量已变化，请重新扫描后拆包');
  }
  const makeChild = async (quantity: number) => {
    if (!quantity) return {};
    const child: InternalLabelPackage = {
      ...label, parentPackageId: label.packageId, packageId: generateInternalLabelPackageId(), quantity, revision: 1,
    };
    await insertInternalLabelPackage(database, child);
    return { package_key: internalLabelPackageKey(child.packageId), new_sourceNo: child.packageId,
      source_qr: buildInternalLabel(child), inventory_name: child.inventoryName, specification: child.specification };
  };
  const shipped = await makeChild(shippedQuantity);
  const remaining = await makeChild(remainingQuantity);
  await database.runAsync('UPDATE internal_label_packages SET state = ? WHERE id = ?', ['split', label.packageId]);
  return { shared: { parent_package_key: internalLabelPackageKey(label.packageId) }, shipped, remaining };
};

export const saveUnpackOperation = async (params: {
  material: MaterialRecord;
  createMaterial?: {
    material: MaterialWritePayload;
    customerName?: string;
    warehouse: OrderWarehouseInfo;
  };
  shippedQuantity: number;
  remainingQuantity: number;
  newTraceNo?: string;
  notes?: string;
  operationId?: string;
}): Promise<{
  pairId: string;
  shippedRecord: UnpackRecord;
  remainingRecord: UnpackRecord;
}> => {
  if (!params.material.id) {
    throw new Error('原物料缺少 ID，无法拆包');
  }

  const trimmedNewTraceNo = params.newTraceNo?.trim();

  const database = getDb();
  const pairId = params.operationId || generateId();
  const notes = params.notes || '';
  const timestamp = getISODateTime();
  try {
    const result = await runExclusiveWriteTransaction(
      database,
      'saveUnpackOperation',
      async (transactionDatabase) => {
        // 带稳定操作 ID，或新扫描事件已生成此标签对时，重试返回原作业。
        const priorRecords = await transactionDatabase.getAllAsync<UnpackRecord>(
          params.operationId
            ? 'SELECT * FROM unpack_records WHERE pair_id = ?'
            : 'SELECT * FROM unpack_records WHERE original_material_id = ?',
          [params.operationId || params.material.id]);
        const priorShipped = priorRecords.find(record => record.label_type === 'shipped' &&
          (params.operationId || (params.createMaterial &&
            (trimmedNewTraceNo === undefined || record.new_traceNo === trimmedNewTraceNo))));
        const priorRemaining = priorShipped && priorRecords.find(record =>
          record.pair_id === priorShipped.pair_id && record.label_type === 'remaining');
        if (priorShipped && priorRemaining) {
          if (priorShipped.original_material_id !== params.material.id ||
            Number(priorShipped.new_quantity) !== params.shippedQuantity ||
            Number(priorRemaining.new_quantity) !== params.remainingQuantity) {
            throw new Error('拆包任务已保存且数量不同，请重新加载核对');
          }
          return {
            pairId: priorShipped.pair_id,
            shippedRecord: normalizeSavedUnpackRecord(priorShipped),
            remainingRecord: normalizeSavedUnpackRecord(priorRemaining),
          };
        }
        if (params.createMaterial) {
          const materialToCreate = prepareMaterialWritePayload({
            ...params.createMaterial.material,
            id: params.material.id,
          });
          await upsertOrderWithDatabase(
            transactionDatabase,
            materialToCreate.order_no,
            params.createMaterial.customerName,
            params.createMaterial.warehouse
          );
          await insertMaterialWithDatabase(transactionDatabase, materialToCreate, true);
        }

        const currentMaterial = await transactionDatabase.getFirstAsync<MaterialRecordRow>(
          'SELECT * FROM materials WHERE id = ? LIMIT 1',
          [params.material.id]
        );
        if (!currentMaterial) {
          throw new Error('原物料不存在，无法拆包');
        }
        const internalPackage = isInternalLabelPackageKey(currentMaterial.package_key);
        // Resolve the template from the same locked snapshot as the material and
        // child labels. A binding edit queued before this write must take effect.
        const packageSupplier = !internalPackage
          ? await getSupplierForInventoryBindingWithDatabase(transactionDatabase, {
            scanModel: currentMaterial.model, version: currentMaterial.version,
            inventoryCode: currentMaterial.inventory_code,
          }) || '' : '';

        const currentAvailableValue =
          currentMaterial.remaining_quantity !== undefined &&
          currentMaterial.remaining_quantity !== null &&
          currentMaterial.remaining_quantity !== ''
            ? currentMaterial.remaining_quantity
            : currentMaterial.quantity ?? 0;
        const availableQuantity = parseQuantity(currentAvailableValue, { min: 1 });
        if (availableQuantity === null) {
          throw new Error('当前可拆数量无效，无法拆包');
        }
        const packageKey = currentMaterial.package_key;
        if (!packageKey && currentMaterial.isUnpacked && currentMaterial.traceNo?.trim()) {
          const trace = getTraceIdentity(currentMaterial.traceNo);
          const remainder = await checkRemainingUnpackTrace(transactionDatabase, trace,
            { ...currentMaterial, quantity: availableQuantity }, await readOutboundTrace(transactionDatabase, trace), currentMaterial.id);
          if (remainder?.warning) throw new UnpackTraceError(remainder.warning);
        }
        if (packageKey) await assertPackageIsNotSplitWithDatabase(transactionDatabase, packageKey);
        const packageReturnSources = packageKey
          ? await getReturnSourcesWithDatabase(transactionDatabase, '', undefined, packageKey) : undefined;
        const returnedPackage = await getReturnCreditsWithDatabase(transactionDatabase,
          currentMaterial.traceNo || '', currentMaterial.inventory_code || '',
          internalPackage ? undefined : currentMaterial.warehouse_id, undefined, packageReturnSources);
        if (returnedPackage.length && availableQuantity > returnedPackage.reduce((sum, item) => sum + item.available, 0)) {
          throw new Error('此标签整包数量超过尚可再次出库的退货数量，请使用当前剩余包装标签');
        }

        const shippedQuantity = parseQuantity(params.shippedQuantity, {
          min: 1,
          max: availableQuantity,
        });
        const remainingQuantity = parseQuantity(params.remainingQuantity, {
          min: 0,
          max: availableQuantity,
        });
        if (shippedQuantity === null || remainingQuantity === null) {
          throw new Error(`拆包数量无效，当前可拆数量为 ${availableQuantity}`);
        }
        if (shippedQuantity + remainingQuantity !== availableQuantity) {
          throw new Error('拆出数量与剩余数量之和必须等于当前可拆数量');
        }

        let dongwei: { rule: QRCodeRule; rules: QRCodeRule[]; fieldCount: 6 | 7; spans: QRCodeRuleValueSpan[] } | undefined;
        if (!internalPackage && packageSupplier === DONGWEI_SUPPLIER) {
          const raw = currentMaterial.raw_content || '';
          const rules = (await transactionDatabase.getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules'))
            .map(normalizeRuleRecord).filter(rule => rule.isActive);
          const storedRule = currentMaterial.rule_id
            ? rules.find(rule => rule.id === currentMaterial.rule_id) : undefined;
          if (currentMaterial.rule_id && !storedRule && currentMaterial.rule_id !== DONGWEI_SIX_RULE_ID) {
            throw new Error('东微原解析规则已停用或删除，请重新扫码后拆包');
          }
          const rule = storedRule || await detectRule(raw, rules, transactionDatabase);
          const fieldCount = rule && getDongweiRuleFieldCount(rule);
          if (!rule || !fieldCount || !inspectQRCodeRule(raw, rule).matched) {
            throw new Error('东微拆包须匹配原六段或七段解析规则，请核对原二维码');
          }
          const fields = parseWithRule(raw, rule).standardFields;
          const expected = { model: currentMaterial.model, version: currentMaterial.version,
            package: currentMaterial.package, batch: currentMaterial.batch, productionDate: currentMaterial.productionDate,
            sourceNo: currentMaterial.sourceNo };
          if (Object.entries(expected).some(([field, value]) => (fields[field] || '') !== (value || '')) ||
              parseQuantity(fields.quantity) === null || currentMaterial.traceNo || trimmedNewTraceNo) {
            throw new Error('东微原二维码与物料字段不一致，请重新扫码后拆包');
          }
          dongwei = { rule, rules, fieldCount, spans: getQRCodeRuleValueSpans(raw, rule) };
        }

        const splitLabels = internalPackage
          ? await allocateInternalSplitLabels(transactionDatabase, currentMaterial, shippedQuantity, remainingQuantity)
          : currentMaterial.package_key ? await allocateBoxSplitLabels(
            transactionDatabase, currentMaterial, packageSupplier, shippedQuantity, remainingQuantity,
          ) : undefined;
        const sourceTraceNo = currentMaterial.traceNo || '';
        const baseTraceNo = getBaseUnpackTraceNo(sourceTraceNo);
        let shippedTraceNo = trimmedNewTraceNo || '';
        let remainingTraceNo = remainingQuantity > 0 ? getNextUnpackTraceNoAfter(shippedTraceNo) : '';
        if (!shippedTraceNo && baseTraceNo && !internalPackage) {
          // Allocate from the locked history only after checking for a committed retry.
          const nextIndex = await readNextUnpackIndex(transactionDatabase, sourceTraceNo);
          if (remainingQuantity > 0 && !Number.isSafeInteger(nextIndex + 1)) {
            throw new Error('拆包追溯码序号超出范围，请核对原标签');
          }
          shippedTraceNo = `${baseTraceNo}-${nextIndex}`;
          remainingTraceNo = remainingQuantity > 0 ? `${baseTraceNo}-${nextIndex + 1}` : '';
        }

        if (shippedTraceNo) {
          await assertUnpackTraceNoAvailable(
            transactionDatabase,
            shippedTraceNo,
            params.material.id
          );
        }
        if (remainingTraceNo) {
          await assertUnpackTraceNoAvailable(
            transactionDatabase,
            remainingTraceNo,
            params.material.id
          );
        }

        const previouslyShippedQuantity =
          currentMaterial.isUnpacked === 1
            ? parseQuantity(currentMaterial.quantity, { min: 0 }) ?? 0
            : 0;
        const updatedShippedQuantity = previouslyShippedQuantity + shippedQuantity;
        const materialOriginalQuantity =
          currentMaterial.original_quantity !== undefined &&
          currentMaterial.original_quantity !== null &&
          currentMaterial.original_quantity !== ''
            ? currentMaterial.original_quantity.toString()
            : (currentMaterial.quantity ?? availableQuantity).toString();
        const splitOriginalQuantity = availableQuantity.toString();
        const nextMaterialTraceNo = remainingTraceNo || shippedTraceNo || sourceTraceNo;
        const remainingRecordTraceNo = remainingQuantity > 0 ? nextMaterialTraceNo : '';

        const dongweiChild = async (quantity: number, sourceNo?: string): Promise<Partial<UnpackRecordInsert>> => {
          if (!dongwei || quantity === 0) return {};
          const edits = dongwei.spans.filter(span => span.field === 'quantity' ||
            (span.field === 'sourceNo' && sourceNo !== undefined)).map(span => ({ ...span,
              replacement: span.field === 'quantity' ? String(quantity) : sourceNo!,
            })).sort((left, right) => right.start - left.start);
          let sourceQr = currentMaterial.raw_content;
          for (const edit of edits) sourceQr = sourceQr.slice(0, edit.start) + edit.replacement + sourceQr.slice(edit.end);
          const selected = await detectRule(sourceQr, dongwei.rules, transactionDatabase);
          if (!selected || selected.id !== dongwei.rule.id || !inspectQRCodeRule(sourceQr, dongwei.rule).matched) {
            throw new Error('东微拆包后的二维码无法匹配原规则，请核对识别条件');
          }
          const fields = parseWithRule(sourceQr, dongwei.rule).standardFields;
          if (parseQuantity(fields.quantity) !== quantity ||
              (fields.sourceNo || '') !== (sourceNo ?? currentMaterial.sourceNo ?? '')) {
            throw new Error('东微拆包标签的数量或箱号校验失败，本次未保存');
          }
          return { source_qr: sourceQr };
        };
        const shippedDongwei = await dongweiChild(shippedQuantity, splitLabels?.shipped.new_sourceNo);
        const remainingDongwei = await dongweiChild(remainingQuantity, splitLabels?.remaining.new_sourceNo);
        let rongpaiCount: 8 | 10 | undefined;
        let shippedRongpaiQr: string | undefined;
        let remainingRongpaiQr: string | undefined;
        if (!internalPackage && isRongpaiSupplier(packageSupplier)) {
          const rules = (await transactionDatabase.getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules'))
            .map(normalizeRuleRecord).filter(rule => rule.isActive);
          const raw = currentMaterial.raw_content;
          const rule = currentMaterial.rule_id ? rules.find(r => r.id === currentMaterial.rule_id) :
            await detectRule(raw, rules, transactionDatabase);
          if (!rule || rule.separator !== ';' || !inspectQRCodeRule(raw, rule).matched) {
            throw new Error('荣湃原解析规则已变化，请重新扫码后拆包');
          }
          rongpaiCount = getRongpaiFieldCount(getQRCodeRuleSegmentCount(rule), raw);
          const fields = raw.split(';').map(value => value.trim());
          const expected = [currentMaterial.model, currentMaterial.batch, currentMaterial.productionDate,
            currentMaterial.traceNo, currentMaterial.version, currentMaterial.sourceNo];
          if ([0, 1, 2, 4, 6, 7].some((index, i) => fields[index] !== (expected[i] || '').trim()) ||
              (rongpaiCount === 10 && fields[9] !== (currentMaterial.package || '').trim())) {
            throw new Error('荣湃二维码与拆包物料字段不一致，请核对原标签');
          }
          const childQr = async (quantity: number, trace: string, box?: string) => {
            const child = buildRongpaiChildQr(raw, quantity, trace, box);
            const selected = await detectRule(child, rules, transactionDatabase);
            const parsed = parseWithRule(child, rule).standardFields;
            if (selected?.id !== rule.id || parseQuantity(parsed.quantity) !== quantity ||
                parsed.traceNo !== trace || (parsed.sourceNo || '') !== (box ?? currentMaterial.sourceNo ?? '')) {
              throw new Error('荣湃拆包后的二维码无法按原规则识别，请核对识别条件');
            }
            return child;
          };
          shippedRongpaiQr = await childQr(shippedQuantity, shippedTraceNo, splitLabels?.shipped.new_sourceNo);
          if (remainingQuantity > 0) {
            remainingRongpaiQr = await childQr(remainingQuantity, remainingRecordTraceNo, splitLabels?.remaining.new_sourceNo);
          }
        }

        const baseRecord = {
          original_material_id: params.material.id,
          order_no: currentMaterial.order_no,
          customer_name: currentMaterial.customer_name || '',
          model: currentMaterial.model,
          batch: currentMaterial.batch || '',
          package: currentMaterial.package || '',
          version: currentMaterial.version || '',
          warehouse_id: currentMaterial.warehouse_id,
          warehouse_name: currentMaterial.warehouse_name,
          inventory_code: currentMaterial.inventory_code,
          original_quantity: splitOriginalQuantity,
          productionDate: currentMaterial.productionDate || '',
          sourceNo: currentMaterial.sourceNo || '',
          package_supplier: packageSupplier || undefined,
          ...splitLabels?.shared,
          ...(dongwei ? { qr_field_count: dongwei.fieldCount } : {}),
          ...(rongpaiCount ? { qr_field_count: rongpaiCount } : {}),
          pair_id: pairId,
          status: 'pending' as const,
          notes,
          unpacked_at: timestamp,
        };

        const shippedRecord = await insertUnpackRecord(
          transactionDatabase,
          {
            ...baseRecord,
            ...splitLabels?.shipped,
            ...shippedDongwei,
            ...(shippedRongpaiQr ? { source_qr: shippedRongpaiQr } : {}),
            traceNo: sourceTraceNo,
            new_traceNo: shippedTraceNo,
            new_quantity: shippedQuantity.toString(),
            label_type: 'shipped',
          },
          {
            createdAt: timestamp,
            updatedAt: timestamp,
            unpackedAt: timestamp,
          }
        );

        const remainingRecord = await insertUnpackRecord(
          transactionDatabase,
          {
            ...baseRecord,
            ...splitLabels?.remaining,
            ...remainingDongwei,
            ...(remainingRongpaiQr ? { source_qr: remainingRongpaiQr } : {}),
            traceNo: remainingRecordTraceNo,
            new_traceNo: remainingTraceNo,
            new_quantity: remainingQuantity.toString(),
            label_type: 'remaining',
          },
          {
            createdAt: timestamp,
            updatedAt: timestamp,
            unpackedAt: timestamp,
          }
        );

        await allocateSalesReturnWithDatabase(transactionDatabase, {
          id: params.material.id, traceNo: sourceTraceNo,
          inventory_code: currentMaterial.inventory_code, warehouse_id: currentMaterial.warehouse_id,
          batch: currentMaterial.batch, package_key: currentMaterial.package_key,
        }, shippedQuantity, pairId);

        await updateMaterialWithDatabase(transactionDatabase, params.material.id, {
          traceNo: nextMaterialTraceNo,
          quantity: updatedShippedQuantity,
          original_quantity: materialOriginalQuantity,
          remaining_quantity: remainingQuantity.toString(),
          isUnpacked: true,
        });

        await insertUnpackPrintTask(transactionDatabase, {
          pair_id: pairId,
          order_no: shippedRecord.order_no,
          warehouse_id: shippedRecord.warehouse_id || '',
          warehouse_name: shippedRecord.warehouse_name || '',
          shipment_record_id: shippedRecord.id,
          remainder_record_id: remainingRecord.id,
          status: 'pending',
          attempt_count: 0,
          created_at: timestamp,
          updated_at: timestamp,
        });

        return { pairId, shippedRecord, remainingRecord };
      }
    );
    return result;
  } catch (error) {
    logger.error('保存拆包操作失败:', error);
    throw error;
  }
};

const insertUnpackPrintTask = async (database: SQLite.SQLiteDatabase, task: UnpackPrintTask): Promise<void> => {
  await database.runAsync(
    `INSERT OR IGNORE INTO unpack_print_tasks (
      pair_id, order_no, warehouse_id, warehouse_name, shipment_record_id, remainder_record_id,
      status, attempt_count, last_error, last_message, submitted_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [task.pair_id, task.order_no, task.warehouse_id, task.warehouse_name,
      task.shipment_record_id, task.remainder_record_id, task.status, task.attempt_count,
      task.last_error || '', task.last_message || '', task.submitted_at || '', task.created_at, task.updated_at]
  );
};

const enrichUnpackPrintTask = (task: UnpackPrintTask, records: UnpackRecord[]): UnpackPrintTask => {
  const shipped = records.find(record => record.id === task.shipment_record_id &&
    record.pair_id === task.pair_id && record.order_no === task.order_no &&
    (record.warehouse_id || '') === task.warehouse_id);
  const remaining = records.find(record => record.id === task.remainder_record_id &&
    record.pair_id === task.pair_id && record.order_no === task.order_no &&
    (record.warehouse_id || '') === task.warehouse_id);
  return { ...task, model: shipped?.model || remaining?.model,
    shipped_traceNo: shipped?.new_traceNo || shipped?.traceNo,
    remainder_traceNo: remaining?.new_traceNo || remaining?.traceNo,
    shipped_sourceNo: shipped?.new_sourceNo || undefined,
    remainder_sourceNo: remaining?.new_sourceNo || undefined,
    shipped_quantity: shipped?.new_quantity, remaining_quantity: remaining?.new_quantity };
};

export const getUnpackPrintTask = async (pairId: string): Promise<UnpackPrintTask | null> => {
  const task = await runDatabaseReadWithRetry('getUnpackPrintTask', () =>
    getDb().getFirstAsync<UnpackPrintTask>('SELECT * FROM unpack_print_tasks WHERE pair_id = ?', [pairId]));
  if (!task) return null;
  const records = await runDatabaseReadWithRetry('getUnpackPrintTask.details', () =>
    getDb().getAllAsync<UnpackRecord>('SELECT * FROM unpack_records WHERE pair_id = ?', [pairId]));
  return enrichUnpackPrintTask(task, records);
};

export const getUnpackPrintTasks = async (orderNo: string, warehouseId: string): Promise<UnpackPrintTask[]> => {
  if (!orderNo.trim() || !warehouseId.trim()) return [];
  const read = async (database: SQLite.SQLiteDatabase) => {
    const tasks = await database.getAllAsync<UnpackPrintTask>(
      'SELECT * FROM unpack_print_tasks WHERE order_no = ? AND warehouse_id = ? ORDER BY created_at DESC', [orderNo, warehouseId]);
    const records = await database.getAllAsync<UnpackRecord>(
      'SELECT * FROM unpack_records WHERE order_no = ? AND warehouse_id = ?', [orderNo, warehouseId]);
    return { tasks, records };
  };
  const missingPairs = ({ tasks, records }: Awaited<ReturnType<typeof read>>) => {
    const known = new Set(tasks.map(task => task.pair_id));
    const pairs = new Map<string, UnpackRecord[]>();
    for (const record of records) {
      if (!record.pair_id || known.has(record.pair_id)) continue;
      const pair = pairs.get(record.pair_id);
      if (pair) pair.push(record);
      else pairs.set(record.pair_id, [record]);
    }
    const pending: { pairId: string; shipped: UnpackRecord; remaining: UnpackRecord }[] = [];
    for (const [pairId, pair] of pairs) {
      const shipped = pair.find(record => record.label_type === 'shipped');
      const remaining = pair.find(record => record.label_type === 'remaining');
      if (pair.length !== 2 || !shipped || !remaining) {
        logger.warn('[getUnpackPrintTasks] 历史成对标签不完整，保留原记录:', pairId);
        continue;
      }
      pending.push({ pairId, shipped, remaining });
    }
    return pending;
  };
  const readCurrent = () => runDatabaseReadWithRetry('getUnpackPrintTasks', () =>
    useDatabaseOnQueue('getUnpackPrintTasks', read));
  let snapshot = await readCurrent();
  // Legacy pairs have no print receipt. Queue a repair only when a complete pair
  // needs a task, then check again inside the transaction before inserting it.
  if (missingPairs(snapshot).length > 0) {
    await runExclusiveWriteTransaction(getDb(), 'backfillUnpackPrintTasks', async transaction => {
      for (const { pairId, shipped, remaining } of missingPairs(await read(transaction))) {
        await insertUnpackPrintTask(transaction, {
          pair_id: pairId, order_no: orderNo, warehouse_id: warehouseId,
          warehouse_name: shipped.warehouse_name || '', shipment_record_id: shipped.id,
          remainder_record_id: remaining.id, status: 'failed', attempt_count: 0,
          last_error: '历史拆包没有可核验的自动打印结果，请先核对标签，再决定是否重试',
          last_message: '历史记录待核对', created_at: shipped.created_at, updated_at: getISODateTime(),
        });
      }
    }, {
      skipWhen: async database => missingPairs(await read(database)).length === 0,
      skippedResult: undefined,
    });
    snapshot = await readCurrent();
  }
  return snapshot.tasks.map(task => enrichUnpackPrintTask(task, snapshot.records));
};

export const getUnpackPrintTaskRecords = async (pairId: string): Promise<UnpackRecord[]> => {
  const task = await getUnpackPrintTask(pairId);
  if (!task) throw new Error('拆包打印任务不存在，请重新加载');
  const records = await runDatabaseReadWithRetry('getUnpackPrintTaskRecords', () =>
    getDb().getAllAsync<UnpackRecord>(
      `SELECT u.*, NULLIF(TRIM(ib.supplier), '') AS supplier FROM unpack_records u
       LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(u.model) COLLATE NOCASE
       AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE = COALESCE(TRIM(u.version), '') COLLATE NOCASE
       WHERE u.pair_id = ?`, [pairId]));
  const shipped = records.find(record => record.id === task.shipment_record_id && record.label_type === 'shipped');
  const remaining = records.find(record => record.id === task.remainder_record_id && record.label_type === 'remaining');
  if (!shipped || !remaining || records.length !== 2 ||
    records.some(record => record.order_no !== task.order_no || (record.warehouse_id || '') !== task.warehouse_id)) {
    throw new Error('拆包标签记录缺失或归属已变化，请重新加载核对');
  }
  return [shipped, remaining];
};

export const updateUnpackPrintTask = async (
  pairId: string,
  patch: Partial<Pick<UnpackPrintTask, 'status' | 'last_error' | 'last_message' | 'submitted_at'>>,
  expectedStatus?: UnpackPrintTaskStatus
): Promise<boolean> => {
  return runExclusiveWriteTransaction(getDb(), 'updateUnpackPrintTask', async transaction => {
    const existing = await transaction.getFirstAsync<UnpackPrintTask>(
      'SELECT * FROM unpack_print_tasks WHERE pair_id = ?', [pairId]);
    if (!existing || (expectedStatus && existing.status !== expectedStatus)) return false;
    const next = { ...existing, ...patch };
    const result = await transaction.runAsync(
      `UPDATE unpack_print_tasks SET status = ?, last_error = ?, last_message = ?, submitted_at = ?, updated_at = ?
       WHERE pair_id = ?`,
      [next.status, next.last_error || '', next.last_message || '', next.submitted_at || '', getISODateTime(), pairId]);
    return result.changes > 0;
  });
};

export const claimUnpackPrintTask = async (pairId: string): Promise<boolean> => {
  return runExclusiveWriteTransaction(getDb(), 'claimUnpackPrintTask', async transaction => {
    const existing = await transaction.getFirstAsync<UnpackPrintTask>(
      'SELECT * FROM unpack_print_tasks WHERE pair_id = ?', [pairId]);
    if (!existing || !['pending', 'failed'].includes(existing.status)) return false;
    const result = await transaction.runAsync(
      'UPDATE unpack_print_tasks SET status = ?, attempt_count = ?, last_error = ?, updated_at = ? WHERE pair_id = ?',
      ['submitting', existing.attempt_count + 1, '', getISODateTime(), pairId]);
    return result.changes > 0;
  });
};

// 标记拆包记录为已打印
export const markUnpackRecordsAsPrinted = async (ids: string[]): Promise<void> => {
  try {
    if (ids.length === 0) {
      return;
    }

    const database = getDb();
    const placeholders = ids.map(() => '?').join(',');
    await runExclusiveWriteTransaction(database, 'markUnpackRecordsAsPrinted', async (transactionDatabase) => {
      await transactionDatabase.runAsync(
        `UPDATE unpack_records SET status = 'printed', printed_at = ? WHERE id IN (${placeholders})`,
        [getISODateTime(), ...ids]
      );
    });
  } catch (error) {
    logger.error('标记拆包记录失败:', error);
    throw error;
  }
};

// 删除拆包记录会撤销对应的整条出库物料及其全部成对标签。
export const deleteUnpackRecord = async (id: string): Promise<void> => {
  if (typeof id !== 'string' || !id.trim()) return;
  await deleteUnpackRecords([id]);
};

// 删除多个拆包记录
export const deleteUnpackRecords = async (ids: string[]): Promise<void> => {
  try {
    const database = getDb();
    const normalizedIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
    if (normalizedIds.length === 0) {
      return;
    }

    const placeholders = normalizedIds.map(() => '?').join(',');
    await runExclusiveWriteTransaction(database, 'deleteUnpackRecords', async (transactionDatabase) => {
      const parents = await transactionDatabase.getAllAsync<{ original_material_id: string }>(
        `SELECT DISTINCT original_material_id FROM unpack_records WHERE id IN (${placeholders})`, normalizedIds
      );
      await deleteMaterialsWithDatabase(transactionDatabase, parents.map(row => row.original_material_id).filter(Boolean));
      await transactionDatabase.runAsync(
        `DELETE FROM unpack_records WHERE id IN (${placeholders})`,
        normalizedIds
      );
    });
  } catch (error) {
    logger.error('删除拆包记录失败:', error);
    throw error;
  }
};

// 详情备注按物料、订单和仓库读取；读取失败需与“没有备注”区分。
export const getMaterialRemarks = async (
  materialId: string,
  orderNo: string,
  warehouseId?: string
): Promise<MaterialRemarkDTO[]> => {
  const normalizedMaterialId = materialId?.trim();
  const normalizedOrderNo = orderNo?.trim();
  if (!normalizedMaterialId || !normalizedOrderNo) {
    throw new Error('缺少物料或订单信息，无法读取备注');
  }

  const returned = await getSalesReturnById(normalizedMaterialId);
  if (returned) {
    if (returned.order_no !== normalizedOrderNo ||
      (warehouseId?.trim() && returned.warehouse_id !== warehouseId.trim())) return [];
    return returned.notes.trim() ? [{ id: returned.id, pair_id: returned.id,
      order_no: returned.order_no, notes: returned.notes, unpacked_at: returned.returned_at,
      new_quantity: String(returned.quantity), new_traceNo: returned.traceNo }] : [];
  }

  let sql = `SELECT * FROM unpack_records
    WHERE original_material_id = ? AND order_no = ? AND label_type = 'shipped'`;
  const params = [normalizedMaterialId, normalizedOrderNo];
  if (warehouseId?.trim()) {
    sql += " AND (warehouse_id = ? OR warehouse_id IS NULL OR warehouse_id = '')";
    params.push(warehouseId.trim());
  }
  sql += ' ORDER BY unpacked_at DESC, created_at DESC, id DESC';
  const records = await runDatabaseReadWithRetry('getMaterialRemarks', () =>
    getDb().getAllAsync<UnpackRecord>(sql, params));
  const seen = new Set<string>();
  return records.filter((record) => {
    if (!record.notes?.trim()) return false;
    const key = record.pair_id || record.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// 获取物料的拆包历史记录
export const getUnpackHistoryByMaterialId = async (materialId: string): Promise<UnpackRecord[]> => {
  try {
    const database = getDb();
    const results = await database.getAllAsync<UnpackRecord>(
      `SELECT
        u.*,
        COALESCE(NULLIF(TRIM(u.inventory_code), ''), ib.inventory_code) AS inventory_code,
        NULLIF(TRIM(ib.supplier), '') AS supplier
      FROM unpack_records u
      LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
        ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(u.model) COLLATE NOCASE
        AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
          COALESCE(TRIM(u.version), '') COLLATE NOCASE
      WHERE u.original_material_id = ? AND u.label_type = 'shipped'
      ORDER BY u.unpacked_at DESC`,
      [materialId]
    );
    return results;
  } catch (error) {
    logger.error('获取拆包历史失败:', error);
    return [];
  }
};

// 获取追踪码的拆包历史记录
export const getUnpackHistoryByTraceNo = async (traceNo: string): Promise<UnpackRecord[]> => {
  try {
    // 参数验证
    if (!traceNo || typeof traceNo !== 'string' || traceNo.trim() === '') {
      logger.warn('[getUnpackHistoryByTraceNo] 无效的 traceNo:', traceNo);
      return [];
    }

    const database = getDb();
    const results = await database.getAllAsync<UnpackRecord>(
      `SELECT
        u.*,
        COALESCE(NULLIF(TRIM(u.inventory_code), ''), ib.inventory_code) AS inventory_code,
        NULLIF(TRIM(ib.supplier), '') AS supplier
      FROM unpack_records u
      LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
        ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(u.model) COLLATE NOCASE
        AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
          COALESCE(TRIM(u.version), '') COLLATE NOCASE
      WHERE (UPPER(TRIM(u.traceNo)) = ? OR UPPER(TRIM(u.new_traceNo)) = ?) AND u.label_type = 'shipped'
      ORDER BY u.unpacked_at DESC`,
      [getTraceIdentity(traceNo), getTraceIdentity(traceNo)]
    );
    return results;
  } catch (error) {
    logger.error('[getUnpackHistoryByTraceNo] 获取拆包历史失败:', error);
    return [];
  }
};

const readNextUnpackIndex = async (database: SQLite.SQLiteDatabase, traceNo: string): Promise<number> => {
  try {
    const base = getBaseUnpackTraceNo(getTraceIdentity(traceNo));
    const prefix = `${base}-`;
    // '-' and '.' are adjacent. This bounded prefix range uses the trace identity
    // indexes and treats characters like %, _ and backslash literally.
    const range = [prefix, `${base}.`];
    const materials = await database.getAllAsync<{ traceNo: string }>(
      'SELECT traceNo FROM materials WHERE UPPER(TRIM(traceNo)) >= ? AND UPPER(TRIM(traceNo)) < ?', range
    );
    const children = await database.getAllAsync<{ traceNo: string }>(
      'SELECT new_traceNo AS traceNo FROM unpack_records WHERE UPPER(TRIM(new_traceNo)) >= ? AND UPPER(TRIM(new_traceNo)) < ?', range
    );
    const unpackSources = await database.getAllAsync<{ traceNo: string }>(
      'SELECT traceNo FROM unpack_records WHERE UPPER(TRIM(traceNo)) >= ? AND UPPER(TRIM(traceNo)) < ?', range
    );
    const returns = await database.getAllAsync<{ traceNo: string }>(
      'SELECT traceNo FROM sales_return_records WHERE UPPER(TRIM(traceNo)) >= ? AND UPPER(TRIM(traceNo)) < ?', range
    );
    const corrections = await database.getAllAsync<{ traceNo: string }>(
      'SELECT traceNo FROM label_trace_reservations WHERE trace_identity >= ? AND trace_identity < ?', range
    );
    const getIndex = (value: string) => {
      const identity = getTraceIdentity(value);
      const suffix = identity.startsWith(prefix) ? identity.slice(prefix.length) : '';
      return /^\d+$/.test(suffix) ? Number(suffix) : 0;
    };
    const nextIndex = [...materials, ...children, ...unpackSources, ...returns, ...corrections].reduce(
      (maxIndex, row) => Math.max(maxIndex, getIndex(row.traceNo)), getIndex(traceNo)
    ) + 1;
    if (!Number.isSafeInteger(nextIndex)) throw new Error('拆包追溯码序号超出范围');
    return nextIndex;
  } catch (error) {
    logger.error('[getNextUnpackIndex] 获取拆包序号失败:', error);
    // Preserve the SQLite error so the enclosing transaction can retry or reopen its connection.
    if (isTransientDatabaseOperationError(error)) throw error;
    throw new Error('无法确定拆包序号，请重试');
  }
};

export const getNextUnpackIndex = async (traceNo: string): Promise<number> => {
  if (!traceNo || typeof traceNo !== 'string' || !traceNo.trim()) return 1;
  try {
    return await runDatabaseReadWithRetry('getNextUnpackIndex', () => readNextUnpackIndex(getDb(), traceNo));
  } catch (error) {
    throw new Error('无法确定拆包序号，请重试', { cause: error });
  }
};

/** Validate the actual corrected label before committing its persistent trace registration. */
export const reserveLabelCorrectionTraceNo = async <T>(
  sourceTraceNo: string,
  preferredTraceNo: string,
  buildCorrectedLabel: (traceNo: string, detectCurrentRule: (content: string) => Promise<QRCodeRule | null>) => Promise<T>,
): Promise<T | null> => {
  const sourceIdentity = getTraceIdentity(sourceTraceNo);
  return runExclusiveWriteTransaction(getDb(), 'reserveLabelCorrectionTraceNo', async (database) => {
    const detectCurrentRule = (content: string) => detectRule(content, undefined, database);
    const existing = await database.getFirstAsync<{ traceNo: string }>(
      'SELECT traceNo FROM label_trace_reservations WHERE source_trace = ?', [sourceIdentity]
    );
    const splitSource = await database.getFirstAsync<{ id: string }>(
      `SELECT id FROM unpack_records WHERE label_type = 'shipped'
        AND UPPER(TRIM(traceNo)) IN (?, ?) LIMIT 1`,
      [sourceIdentity, getTraceIdentity(existing?.traceNo) || sourceIdentity]
    );
    if (splitSource) return null;
    if (existing) return buildCorrectedLabel(existing.traceNo, detectCurrentRule);

    let traceNo = preferredTraceNo;
    if (await findTraceNoConflict(database, traceNo)) {
      const nextIndex = await readNextUnpackIndex(database, sourceTraceNo);
      const previousWidth = /-(\d+)$/.exec(preferredTraceNo)?.[1].length ?? 1;
      traceNo = `${getBaseUnpackTraceNo(sourceTraceNo)}-${String(nextIndex).padStart(previousWidth, '0')}`;
      const conflict = await findTraceNoConflict(database, traceNo);
      if (conflict) throw new Error(conflict);
    }
    const corrected = await buildCorrectedLabel(traceNo, detectCurrentRule);
    await database.runAsync(
      'INSERT INTO label_trace_reservations (source_trace, traceNo, trace_identity) VALUES (?, ?, ?)',
      [sourceIdentity, traceNo, getTraceIdentity(traceNo)]
    );
    return corrected;
  });
};

// ========== 仓库相关函数 ==========

// 获取所有仓库
export const getAllWarehouses = async (): Promise<Warehouse[]> => {
  try {
    logger.log('[getAllWarehouses] 开始获取仓库列表');
    const results = await runDatabaseReadWithRetry('getAllWarehouses', () =>
      getDb().getAllAsync<WarehouseRow>(
        'SELECT * FROM warehouses ORDER BY sort_order ASC, created_at DESC, id DESC'
      )
    );

    logger.log(`[getAllWarehouses] 查询完成，返回 ${results.length} 条记录`);

    const mappedResults = results.map((r) => ({
      ...r,
      description: typeof r.description === 'string' ? r.description : undefined,
      is_default: r.is_default === 1,
      sort_order: typeof r.sort_order === 'number' ? r.sort_order : Number(r.sort_order) || 0,
      created_at: typeof r.created_at === 'string' ? r.created_at : undefined,
    }));

    logger.log(
      '[getAllWarehouses] 返回数据:',
      JSON.stringify(
        mappedResults.map((w) => ({ id: w.id, name: w.name, is_default: w.is_default }))
      )
    );

    return mappedResults;
  } catch (error) {
    logger.error('[getAllWarehouses] 获取仓库列表失败:', error);
    throw error;
  }
};

// 获取默认仓库
export const getDefaultWarehouse = async (): Promise<Warehouse | null> => {
  try {
    const result = await runDatabaseReadWithRetry('getDefaultWarehouse', () =>
      getDb().getFirstAsync<WarehouseRow>(
        'SELECT * FROM warehouses WHERE is_default = 1 ORDER BY created_at ASC, id ASC LIMIT 1'
      )
    );

    if (!result) return null;

    return {
      ...result,
      is_default: result.is_default === 1,
    };
  } catch (error) {
    logger.error('获取默认仓库失败:', error);
    throw error;
  }
};

// 添加仓库
export const addWarehouse = async (
  warehouse: Omit<Warehouse, 'id' | 'created_at'>
): Promise<string> => {
  try {
    const database = getDb();
    const id = generateId();
    const isoDateTime = getISODateTime();

    await runExclusiveWriteTransaction(database, 'addWarehouse', async (transactionDatabase) => {
      const warehouseCount = await transactionDatabase.getFirstAsync<{ count: number }>(
        'SELECT COUNT(*) AS count FROM warehouses'
      );
      const shouldBeDefault = warehouse.is_default || (warehouseCount?.count || 0) === 0;
      const sortOrderResult = await transactionDatabase.getFirstAsync<{ max_sort_order: number | null }>(
        'SELECT MAX(sort_order) as max_sort_order FROM warehouses'
      );
      const sortOrder =
        typeof sortOrderResult?.max_sort_order === 'number' ? sortOrderResult.max_sort_order + 1 : 0;

      // 如果设置为默认仓库，先取消其他仓库的默认状态
      if (shouldBeDefault) {
        await transactionDatabase.runAsync('UPDATE warehouses SET is_default = 0');
      }

      await transactionDatabase.runAsync(
        'INSERT INTO warehouses (id, name, description, is_default, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [
          id,
          warehouse.name,
          warehouse.description || null,
          shouldBeDefault ? 1 : 0,
          sortOrder,
          isoDateTime,
        ]
      );
    });

    return id;
  } catch (error) {
    logger.error('添加仓库失败:', error);
    throw error;
  }
};

export const reorderWarehouses = async (warehouseIds: string[]): Promise<void> => {
  try {
    const database = getDb();
    const orderedIds = warehouseIds.map((id) => id.trim()).filter(Boolean);

    await runExclusiveWriteTransaction(database, 'reorderWarehouses', async (transactionDatabase) => {
      for (let index = 0; index < orderedIds.length; index += 1) {
        await transactionDatabase.runAsync('UPDATE warehouses SET sort_order = ? WHERE id = ?', [
          index,
          orderedIds[index],
        ]);
      }
    });
  } catch (error) {
    logger.error('仓库排序失败:', error);
    throw error;
  }
};

// 更新仓库
export const updateWarehouse = async (id: string, updates: Partial<Warehouse>): Promise<void> => {
  try {
    const database = getDb();
    const updateFields: string[] = [];
    const values: SQLite.SQLiteBindValue[] = [];

    Object.entries(updates).forEach(([key, value]) => {
      if (key === 'is_default' && value !== undefined) {
        updateFields.push('is_default = ?');
        values.push(value ? 1 : 0);
      } else if (key !== 'id' && value !== undefined) {
        updateFields.push(`${key} = ?`);
        values.push(value);
      }
    });

    if (updateFields.length > 0) {
      await runExclusiveWriteTransaction(database, 'updateWarehouse', async (transactionDatabase) => {
        if (updates.is_default === false) {
          const otherDefault = await transactionDatabase.getFirstAsync<{ count: number }>(
            'SELECT COUNT(*) AS count FROM warehouses WHERE id != ? AND is_default = 1',
            [id]
          );
          if ((otherDefault?.count || 0) === 0) {
            throw new Error('至少需要保留一个默认仓库，请先将其他仓库设为默认');
          }
        }

        // 如果设置为默认仓库，先取消其他仓库的默认状态
        if (updates.is_default) {
          await transactionDatabase.runAsync('UPDATE warehouses SET is_default = 0 WHERE id != ?', [id]);
        }

        values.push(id);
        await transactionDatabase.runAsync(
          `UPDATE warehouses SET ${updateFields.join(', ')} WHERE id = ?`,
          values
        );
      });
    }
  } catch (error) {
    logger.error('更新仓库失败:', error);
    throw error;
  }
};

// 删除仓库
export const deleteWarehouse = async (id: string): Promise<void> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[deleteWarehouse] 无效的 id:', id);
      return;
    }

    const database = getDb();
    const trimmedId = id.trim();

    await runExclusiveWriteTransaction(database, 'deleteWarehouse', async (transactionDatabase) => {
      const warehouse = await transactionDatabase.getFirstAsync<Pick<WarehouseRow, 'name' | 'is_default'>>(
        'SELECT name, is_default FROM warehouses WHERE id = ?', [trimmedId],
      );
      if (!warehouse) return;
      if (isErpManagedWarehouse(warehouse.name)) throw new Error(ERP_WAREHOUSE_DELETE_MESSAGE);
      const countRows = [
        await transactionDatabase.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) as count FROM inbound_records WHERE warehouse_id = ?',
          [trimmedId]
        ),
        await transactionDatabase.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) as count FROM inventory_check_records WHERE warehouse_id = ?',
          [trimmedId]
        ),
        await transactionDatabase.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) as count FROM materials WHERE warehouse_id = ?',
          [trimmedId]
        ),
        await transactionDatabase.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) as count FROM orders WHERE warehouse_id = ?',
          [trimmedId]
        ),
        await transactionDatabase.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) as count FROM unpack_records WHERE warehouse_id = ?',
          [trimmedId]
        ),
        await transactionDatabase.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) as count FROM sales_return_records WHERE warehouse_id = ?',
          [trimmedId]
        ),
      ];
      const referencedCount = countRows.reduce((sum, row) => sum + (row?.count || 0), 0);

      if (referencedCount > 0) {
        throw new Error('该仓库已有业务数据，不能删除。请先备份数据库；如确需清理，请使用对应业务记录页面逐项删除。');
      }

      // 仅允许删除无业务数据引用的空仓库，避免误删整仓历史记录。
      if (warehouse.is_default) throw new Error('默认仓库不能删除');
      await transactionDatabase.runAsync('DELETE FROM warehouses WHERE id = ?', [trimmedId]);
    });
    logger.log(`[deleteWarehouse] 空仓库 ${trimmedId} 已删除`);
  } catch (error) {
    logger.error('删除仓库失败:', error);
    throw error;
  }
};

// ========== 物料管理（存货编码绑定）相关函数 ==========

const registerInventorySupplierWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  supplier?: string | null
): Promise<string | null> => {
  const name = typeof supplier === 'string' ? supplier.trim() : '';
  if (!name) return null;
  const existing = await database.getFirstAsync<{ id: string }>(
    'SELECT id FROM inventory_suppliers WHERE name = ? COLLATE NOCASE LIMIT 1',
    [name]
  );
  if (existing) return existing.id;
  const id = generateId();
  await database.runAsync(
    'INSERT INTO inventory_suppliers (id, name, created_at) VALUES (?, ?, ?)',
    [id, name, getISODateTime()]
  );
  return id;
};

const seedInventorySuppliersWithDatabase = async (database: SQLite.SQLiteDatabase): Promise<void> => {
  if (isWebPlatform) {
    const bindings = await database.getAllAsync<{ supplier?: string | null }>(
      'SELECT supplier FROM inventory_bindings WHERE supplier IS NOT NULL'
    );
    for (const binding of bindings) await registerInventorySupplierWithDatabase(database, binding.supplier);
    return;
  }
  // 在旧库和整库恢复后补齐名录；不改写任何既有绑定的供应商文本。
  await database.runAsync(
    `INSERT OR IGNORE INTO inventory_suppliers (id, name, created_at)
     SELECT 'legacy-supplier:' || MIN(TRIM(supplier)), MIN(TRIM(supplier)), ?
     FROM inventory_bindings
     WHERE supplier IS NOT NULL AND TRIM(supplier) != ''
     GROUP BY TRIM(supplier) COLLATE NOCASE`,
    [getISODateTime()]
  );
};

const hasUnregisteredInventorySuppliers = async (database: SQLite.SQLiteDatabase): Promise<boolean> => {
  if (isWebPlatform) {
    const suppliers = await database.getAllAsync<{ name: string }>('SELECT name FROM inventory_suppliers');
    const known = new Set(suppliers.map(supplier => supplier.name.toUpperCase()));
    const bindings = await database.getAllAsync<{ supplier?: string | null }>(
      'SELECT supplier FROM inventory_bindings WHERE supplier IS NOT NULL'
    );
    return bindings.some(({ supplier }) => {
      const name = supplier?.trim();
      return Boolean(name && !known.has(name.toUpperCase()));
    });
  }
  return Boolean(await database.getFirstAsync(
    `SELECT 1 FROM inventory_bindings AS b
      WHERE b.supplier IS NOT NULL AND TRIM(b.supplier) != ''
        AND NOT EXISTS (
          SELECT 1 FROM inventory_suppliers AS s WHERE s.name = TRIM(b.supplier) COLLATE NOCASE
        )
      LIMIT 1`
  ));
};

/** The catalogue belongs to material data, not configuration JSON backups. */
export const getInventorySuppliers = async (): Promise<InventorySupplier[]> => {
  const needsBackfill = await runDatabaseReadWithRetry('getInventorySuppliers.missingLegacyNames', () =>
    hasUnregisteredInventorySuppliers(getDb()));
  if (needsBackfill) {
    await runExclusiveWriteTransaction(getDb(), 'seedInventorySuppliers', seedInventorySuppliersWithDatabase, {
      skipWhen: async database => !(await hasUnregisteredInventorySuppliers(database)),
      skippedResult: undefined,
    });
  }
  return runDatabaseReadWithRetry('getInventorySuppliers', async () => {
    const database = getDb();
    if (isWebPlatform) {
      const suppliers = await database.getAllAsync<Omit<InventorySupplier, 'binding_count'>>(
        'SELECT * FROM inventory_suppliers ORDER BY name COLLATE NOCASE ASC'
      );
      const bindings = await database.getAllAsync<{ supplier?: string | null }>(
        'SELECT supplier FROM inventory_bindings WHERE supplier IS NOT NULL'
      );
      const rules = await database.getAllAsync<{ supplier_id?: string | null }>(
        'SELECT supplier_id FROM qr_code_rules WHERE supplier_id IS NOT NULL'
      );
      return suppliers.map((supplier) => ({
        ...supplier,
        binding_count: bindings.filter(binding =>
          binding.supplier?.trim().toUpperCase() === supplier.name.toUpperCase()).length,
        rule_count: rules.filter(rule => rule.supplier_id === supplier.id).length,
      }));
    }
    return database.getAllAsync<InventorySupplier>(
      `SELECT s.id, s.name, s.created_at,
        (SELECT COUNT(*) FROM inventory_bindings b
         WHERE TRIM(b.supplier) = s.name COLLATE NOCASE) AS binding_count,
        (SELECT COUNT(*) FROM qr_code_rules r WHERE r.supplier_id = s.id) AS rule_count
       FROM inventory_suppliers s
       ORDER BY s.name COLLATE NOCASE ASC, s.id ASC`
    );
  });
};

/** Read-only lookup for scan validation; never seeds or writes the catalogue. */
export const getInventorySupplierById = async (
  id: string
): Promise<Pick<InventorySupplier, 'id' | 'name' | 'created_at'> | null> => {
  const supplierId = typeof id === 'string' ? id.trim() : '';
  if (!supplierId) return null;
  return runDatabaseReadWithRetry('getInventorySupplierById', async () => {
    return getDb().getFirstAsync<Pick<InventorySupplier, 'id' | 'name' | 'created_at'>>(
      'SELECT * FROM inventory_suppliers WHERE id = ? LIMIT 1', [supplierId]
    );
  });
};

export const addInventorySupplier = async (name: string): Promise<string> => {
  const normalizedName = typeof name === 'string' ? name.trim() : '';
  if (!normalizedName) throw new Error('请输入供应商名称');
  return runExclusiveWriteTransaction(getDb(), 'addInventorySupplier', async (database) => {
    await seedInventorySuppliersWithDatabase(database);
    return (await registerInventorySupplierWithDatabase(database, normalizedName))!;
  });
};

export const deleteInventorySupplier = async (id: string): Promise<void> => {
  const normalizedId = typeof id === 'string' ? id.trim() : '';
  if (!normalizedId) throw new Error('未找到要删除的供应商，请刷新列表');
  await runExclusiveWriteTransaction(getDb(), 'deleteInventorySupplier', async (database) => {
    const supplier = await database.getFirstAsync<{ name: string }>(
      'SELECT name FROM inventory_suppliers WHERE id = ?', [normalizedId]
    );
    if (!supplier) throw new Error('未找到要删除的供应商，请刷新列表');
    const usage = await database.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM inventory_bindings WHERE TRIM(supplier) = ? COLLATE NOCASE',
      [supplier.name]
    );
    if (usage && usage.count > 0) {
      throw new Error(`供应商「${supplier.name}」正在被 ${usage.count} 条物料绑定使用，请先修改这些物料的供应商。`);
    }
    const ruleUsage = await database.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM qr_code_rules WHERE supplier_id = ?', [normalizedId]
    );
    if (ruleUsage && ruleUsage.count > 0) {
      throw new Error(`供应商「${supplier.name}」正在被 ${ruleUsage.count} 条解析规则使用，请先修改这些规则的供应商。`);
    }
    await database.runAsync('DELETE FROM inventory_suppliers WHERE id = ?', [normalizedId]);
  });
};

const normalizeInventoryBinding = (binding: InventoryBinding): InventoryBinding => ({
  ...binding,
  version: typeof binding.version === 'string' ? binding.version : '',
  versions: getBindingVersions(binding),
  supplier: typeof binding.supplier === 'string' ? binding.supplier : undefined,
  description: typeof binding.description === 'string' ? binding.description : undefined,
});

const hydrateInventoryBindingVersions = async (
  database: SQLite.SQLiteDatabase,
  bindings: InventoryBinding[],
): Promise<InventoryBinding[]> => {
  if (!bindings.length) return [];
  const versionsById = new Map<string, string[]>();
  for (let offset = 0; offset < bindings.length; offset += HISTORY_BINDING_LOOKUP_BATCH_SIZE) {
    const batch = bindings.slice(offset, offset + HISTORY_BINDING_LOOKUP_BATCH_SIZE);
    const rows = await database.getAllAsync<{ binding_id: string; version: string }>(
      `SELECT binding_id, version FROM inventory_binding_versions
       WHERE binding_id IN (${batch.map(() => '?').join(', ')}) ORDER BY rowid`,
      batch.map(binding => binding.id),
    );
    for (const row of rows) {
      const versions = versionsById.get(row.binding_id) ?? [];
      versions.push(row.version);
      versionsById.set(row.binding_id, versions);
    }
  }
  return bindings.map(binding => normalizeInventoryBinding({
    ...binding,
    versions: normalizeBindingVersions([binding.version ?? '', ...(versionsById.get(binding.id) ?? [])]),
  }));
};

/** Exact inventory-code lookup. An empty supplier remains empty without version fallback. */
export const getInventoryBindingByCode = async (inventoryCode: string): Promise<InventoryBinding | null> => {
  const code = typeof inventoryCode === 'string' ? inventoryCode.trim() : '';
  if (!code) return null;
  return runDatabaseReadWithRetry('getInventoryBindingByCode', async () => {
    const database = getDb();
    const binding = await database.getFirstAsync<InventoryBinding>(
      'SELECT * FROM inventory_bindings WHERE TRIM(inventory_code) = ? COLLATE NOCASE LIMIT 1', [code]
    );
    return binding ? (await hydrateInventoryBindingVersions(database, [binding]))[0] : null;
  });
};

const buildInventoryBindingSearchClause = (keyword?: string) => {
  const normalizedKeyword = keyword?.trim() || '';

  if (!normalizedKeyword) {
    return {
      whereClause: '',
      params: [] as (string | number)[],
    };
  }

  const likeKeyword = `%${normalizedKeyword.replace(/[!%_]/g, '!$&')}%`;
  return {
    whereClause: `WHERE scan_model LIKE ? ESCAPE '!' OR version LIKE ? ESCAPE '!'
      OR inventory_code LIKE ? ESCAPE '!' OR supplier LIKE ? ESCAPE '!'
      OR id IN (SELECT binding_id FROM inventory_binding_versions WHERE version LIKE ? ESCAPE '!')`,
    params: [likeKeyword, likeKeyword, likeKeyword, likeKeyword, likeKeyword] as (string | number)[],
  };
};

const getAllInventoryBindingsWithDatabase = async (database: SQLite.SQLiteDatabase): Promise<InventoryBinding[]> =>
  hydrateInventoryBindingVersions(database, await database.getAllAsync<InventoryBinding>(
    'SELECT * FROM inventory_bindings ORDER BY created_at DESC',
  ));

// 获取所有物料绑定
export const getAllInventoryBindings = async (): Promise<InventoryBinding[]> => {
  try {
    return await runDatabaseReadWithRetry('getAllInventoryBindings', () => getAllInventoryBindingsWithDatabase(getDb()));
  } catch (error) {
    logger.error('获取物料绑定列表失败:', error);
    throw error;
  }
};

const hydrateInboundRecordRows = async (database: SQLite.SQLiteDatabase, rows: InboundRecordRow[]): Promise<InboundRecord[]> => {
  const uniqueRows = deduplicateInboundRowsById(rows);
  const normalizedRows = uniqueRows.map((row) => ({
    ...row,
    scan_model: normalizeInboundModel(row.scan_model),
    version: normalizeInboundVersion(row.version),
    inventory_code: String(row.inventory_code || '').trim(),
    rawContent: row.rawContent ?? row.raw_content ?? '',
  }));
  const bindings = normalizedRows.some(row => !row.inventory_code && row.scan_model)
    ? await getAllInventoryBindingsWithDatabase(database)
    : [];

  return normalizedRows.map((row) => {
    const inventoryCode =
      row.inventory_code ||
      resolveInboundInventoryCodeFromBindings(bindings, row.scan_model, row.version);

    return {
      ...row,
      inventory_code: inventoryCode,
      customFields:
        typeof row.customFields === 'string'
          ? safeJsonParseNullable<Record<string, string>>(
              row.customFields,
              'database.inboundRecordCustomFields'
            ) ?? undefined
          : row.customFields || undefined,
    };
  });
};

// 分页获取物料绑定
// Match String.trim() for imported blank supplier cells, including tabs/newlines/full-width spaces.
const INVENTORY_SUPPLIER_WHITESPACE = ' \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
export const getInventoryBindingsPage = async ({
  page = 1,
  pageSize = 10,
  keyword = '',
  supplierStatus,
}: {
  page?: number;
  pageSize?: number;
  keyword?: string;
  supplierStatus?: 'unassigned';
}): Promise<InventoryBindingPageResult> => {
  try {
    const normalizedPageSize = Math.max(1, Math.floor(pageSize));
    if (isWebPlatform) {
      const key = keyword.trim().toUpperCase();
      const all = (await getAllInventoryBindings()).filter(binding =>
        (supplierStatus !== 'unassigned' || !binding.supplier?.trim()) && (!key || [
        binding.scan_model, binding.inventory_code, binding.supplier ?? '', ...getBindingVersions(binding),
      ].some(value => value.toUpperCase().includes(key))));
      const safePage = Math.min(Math.max(1, Math.floor(page)), Math.max(1, Math.ceil(all.length / normalizedPageSize)));
      return { items: all.slice((safePage - 1) * normalizedPageSize, safePage * normalizedPageSize),
        total: all.length, page: safePage, pageSize: normalizedPageSize };
    }
    const search = buildInventoryBindingSearchClause(keyword);
    const whereClause = supplierStatus === 'unassigned'
      ? `WHERE TRIM(COALESCE(supplier, ''), ?) = ''${search.whereClause
        ? ` AND (${search.whereClause.replace(/^WHERE\s+/i, '')})` : ''}`
      : search.whereClause;
    const params = supplierStatus === 'unassigned'
      ? [INVENTORY_SUPPLIER_WHITESPACE, ...search.params] : search.params;

    const totalResult = await runDatabaseReadWithRetry('getInventoryBindingsPage.total', () =>
      getDb().getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) as count FROM inventory_bindings ${whereClause}`,
        params
      )
    );
    const total = totalResult?.count || 0;
    const totalPages = total > 0 ? Math.ceil(total / normalizedPageSize) : 1;
    const safePage = Math.min(Math.max(1, Math.floor(page)), totalPages);
    const offset = (safePage - 1) * normalizedPageSize;

    const items = await runDatabaseReadWithRetry('getInventoryBindingsPage.items', () =>
      getDb().getAllAsync<InventoryBinding>(
        `SELECT * FROM inventory_bindings ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, normalizedPageSize, offset]
      )
    );

    return {
      items: await hydrateInventoryBindingVersions(getDb(), items),
      total,
      page: safePage,
      pageSize: normalizedPageSize,
    };
  } catch (error) {
    logger.error('分页获取物料绑定失败:', error);
    throw error;
  }
};

/** Assign just the missing supplier; never replay a stale editor snapshot over binding identity/versions. */
export const assignInventoryBindingSupplier = async (bindingId: string, supplierId: string): Promise<void> => {
  try {
    const normalizedBindingId = typeof bindingId === 'string' ? bindingId.trim() : '';
    const normalizedSupplierId = typeof supplierId === 'string' ? supplierId.trim() : '';
    if (!normalizedBindingId) throw new Error('未找到要分配供应商的物料绑定，请刷新列表');
    if (!normalizedSupplierId) throw new Error('请选择要分配的供应商');
    await runExclusiveWriteTransaction(getDb(), 'assignInventoryBindingSupplier', async database => {
      const binding = await database.getFirstAsync<Pick<InventoryBinding, 'id' | 'supplier'>>(
        'SELECT id, supplier FROM inventory_bindings WHERE id = ?', [normalizedBindingId],
      );
      if (!binding) throw new Error('该物料绑定已不存在，请刷新列表');
      if (binding.supplier?.trim()) throw new Error('该物料已分配供应商，请刷新列表后查看');
      const supplier = await database.getFirstAsync<Pick<InventorySupplier, 'id' | 'name'>>(
        'SELECT id, name FROM inventory_suppliers WHERE id = ?', [normalizedSupplierId],
      );
      if (!supplier?.name.trim()) throw new Error('所选供应商已不存在，请重新选择');
      const result = await database.runAsync(
        'UPDATE inventory_bindings SET supplier = ? WHERE id = ?', [supplier.name, normalizedBindingId],
      );
      if (result.changes !== 1) throw new Error('物料绑定已发生变化，请刷新列表后重试');
    });
  } catch (error) {
    logger.error('分配物料供应商失败:', error);
    throw error;
  }
};

// 根据扫描型号获取存货编码
export const getInventoryCodeByModel = async (
  scanModel: string,
  version?: string
): Promise<string | null> => (await getInventoryBindingMatchByModel(scanModel, version)).inventoryCode;

export interface InventoryBindingMatch {
  inventoryCode: string | null;
  matchKind: 'exact' | 'generic' | 'none';
}

export class InventoryBindingConflictError extends Error {
  constructor(version: string) {
    super(version
      ? '物料绑定冲突，同一型号和版本对应多个存货编码。请在物料绑定中核对后重扫。'
      : '物料绑定冲突，同一型号的通用绑定对应多个存货编码。请在物料绑定中核对后重扫。');
    this.name = 'InventoryBindingConflictError';
  }
}

export const getInventoryBindingMatchByModel = async (
  scanModel: string, version?: string
): Promise<InventoryBindingMatch> => {
  const normalizedModel = typeof scanModel === 'string' ? scanModel.trim() : '';
  if (!normalizedModel) return { inventoryCode: null, matchKind: 'none' };
  const normalizedVersion = typeof version === 'string' ? version.trim() : '';
  const exact = await getExactInventoryCodeByModelVersion(normalizedModel, normalizedVersion);
  if (exact) return { inventoryCode: exact, matchKind: 'exact' };
  if (normalizedVersion) {
    const generic = await getExactInventoryCodeByModelVersion(normalizedModel, '');
    if (generic) return { inventoryCode: generic, matchKind: 'generic' };
  }
  return { inventoryCode: null, matchKind: 'none' };
};

/**
 * 仅按“扫描型号 + 版本号”精确查询物料绑定。
 *
 * 共用主版本和额外版本的精确匹配；通用版本回退由业务调用方决定，
 * 避免诊断把“有版本但未精确匹配”的候选误判为已精确绑定。
 */
export const getExactInventoryCodeByModelVersion = async (
  scanModel: string,
  version?: string
): Promise<string | null> => {
  try {
    const normalizedModel = typeof scanModel === 'string' ? scanModel.trim() : '';
    if (!normalizedModel) return null;

    const normalizedVersion = typeof version === 'string' ? version.trim() : '';
    if (isWebPlatform) {
      // LOW-1 note: getHistoryBindingKey lowercases for deduplication, while the SQLite
      // path uses UPPER(TRIM(...)). Both fold ASCII letters, so the conflict detection is
      // equivalent for all valid inventory codes. The only theoretical divergence is an
      // inventory code with internal consecutive spaces, which is not a valid code format.
      const codes = (await getAllInventoryBindings())
        .filter(binding => binding.scan_model.trim().toUpperCase() === normalizedModel.toUpperCase() &&
          bindingMatchesVersion(binding, normalizedVersion))
        .map(binding => binding.inventory_code.trim()).filter(Boolean).sort();
      if (new Set(codes.map(code => getHistoryBindingKey(code))).size > 1) {
        throw new InventoryBindingConflictError(normalizedVersion);
      }
      return codes[0] ?? null;
    }

    const result = await runDatabaseReadWithRetry('getExactInventoryCodeByModelVersion', () => getDb()
      .getFirstAsync<{ inventory_code: string | null; code_count: number }>(
        `SELECT MIN(NULLIF(TRIM(inventory_code), '')) AS inventory_code,
                COUNT(DISTINCT NULLIF(UPPER(TRIM(inventory_code)), '')) AS code_count
         FROM ${INVENTORY_BINDING_LOOKUP_SOURCE}
         WHERE TRIM(scan_model) = ? COLLATE NOCASE AND COALESCE(TRIM(version), '') = ? COLLATE NOCASE`,
        [normalizedModel, normalizedVersion],
      ));
    if (result && result.code_count > 1) throw new InventoryBindingConflictError(normalizedVersion);
    return result?.inventory_code?.trim() || null;
  } catch (error) {
    if (error instanceof InventoryBindingConflictError) throw error;
    logger.error('[getExactInventoryCodeByModelVersion] 获取精确存货编码失败:', error);
    throw new Error('物料绑定读取失败，请重试');
  }
};

// 根据扫描型号获取供应商
export const getSupplierByModel = async (scanModel: string): Promise<string | null> => {
  try {
    const database = getDb();
    const result = await database.getFirstAsync<{ supplier: string }>(
      'SELECT supplier FROM inventory_bindings WHERE scan_model = ? COLLATE NOCASE',
      [scanModel]
    );
    return result?.supplier || null;
  } catch (error) {
    logger.error('获取供应商失败:', error);
    return null;
  }
};

const getSupplierForInventoryBindingWithDatabase = async (database: SQLite.SQLiteDatabase, {
  scanModel,
  version,
  inventoryCode,
}: {
  scanModel: string;
  version?: string | null;
  inventoryCode?: string | null;
}): Promise<string | null> => {
  const normalizedInventoryCode = inventoryCode?.trim() || '';
  if (normalizedInventoryCode) {
    const codeMatch = await database.getFirstAsync<{ supplier?: string | null }>(
      `SELECT supplier
         FROM inventory_bindings
         WHERE TRIM(inventory_code) = ? COLLATE NOCASE
         LIMIT 1`,
      [normalizedInventoryCode]
    );
    const supplier = codeMatch?.supplier?.trim();
    if (supplier) {
      return supplier;
    }
  }

  const normalizedModel = scanModel.trim();
  if (!normalizedModel) {
    return null;
  }

  const normalizedVersion = version?.trim() || '';
  if (isWebPlatform) {
    const rows = await database.getAllAsync<InventoryBinding>('SELECT * FROM inventory_bindings ORDER BY created_at DESC');
    const bindings = (await hydrateInventoryBindingVersions(database, rows)).filter(binding =>
      binding.scan_model.trim().toUpperCase() === normalizedModel.toUpperCase());
    const exact = bindings.find(binding => bindingMatchesVersion(binding, normalizedVersion));
    if (exact?.supplier?.trim()) return exact.supplier.trim();
    return normalizedVersion
      ? bindings.find(binding => getBindingVersions(binding).length === 0)?.supplier?.trim() || null
      : null;
  }
  const modelMatch = await database.getFirstAsync<{ supplier?: string | null }>(
    `SELECT supplier
       FROM ${INVENTORY_BINDING_LOOKUP_SOURCE}
       WHERE TRIM(scan_model) = ? COLLATE NOCASE
         AND COALESCE(TRIM(version), '') = ? COLLATE NOCASE
       LIMIT 1`,
    [normalizedModel, normalizedVersion]
  );
  const supplier = modelMatch?.supplier?.trim();
  if (supplier) {
    return supplier;
  }

  if (!normalizedVersion) {
    return null;
  }

  const defaultVersionMatch = await database.getFirstAsync<{ supplier?: string | null }>(
    `SELECT supplier
       FROM inventory_bindings
       WHERE TRIM(scan_model) = ? COLLATE NOCASE
         AND COALESCE(TRIM(version), '') = ''
       LIMIT 1`,
    [normalizedModel]
  );
  return defaultVersionMatch?.supplier?.trim() || null;
};

export const getSupplierForInventoryBinding = async (params: {
  scanModel: string;
  version?: string | null;
  inventoryCode?: string | null;
}): Promise<string | null> => {
  try {
    return await runDatabaseReadWithRetry('getSupplierForInventoryBinding', () =>
      useDatabaseOnQueue('getSupplierForInventoryBinding', database =>
        getSupplierForInventoryBindingWithDatabase(database, params)));
  } catch (error) {
    logger.error('[getSupplierForInventoryBinding] 获取物料绑定供应商失败:', error);
    throw new Error('未能读取物料绑定供应商，请稍后重新提交打印');
  }
};

// Internal labels already carry their ERP code and do not use model bindings.
const excludeInternalLabelHistory = (column: 'package_key' | 'm.package_key' = 'package_key') =>
  `COALESCE(${column}, '') NOT LIKE '${internalLabelPackageKey('')}%'`;

const assertInventoryBindingReturnLinks = async (
  database: SQLite.SQLiteDatabase,
  scanModel: string,
  version: string,
  inventoryCode: string | null
): Promise<void> => {
  const codeKey = normalizeComparableText(inventoryCode).toUpperCase();
  const returns = await database.getAllAsync<{
    id: string; model: string; version?: string; inventory_code: string; source_material_ids: string;
  }>(`SELECT id, model, version, inventory_code, source_material_ids FROM sales_return_records
      WHERE ${excludeInternalLabelHistory()}`);
  const incompatible = returns.filter(record =>
    normalizeComparableText(record.inventory_code).toUpperCase() !== codeKey);
  if (!incompatible.length) return;

  const sameModelVersion = (record: { model: string; version?: string }) =>
    normalizeComparableText(record.model).toUpperCase() === scanModel.toUpperCase() &&
    normalizeComparableText(record.version).toUpperCase() === version.toUpperCase();
  const failure = () => new Error('该型号及版本已关联销售退货或再次出库，不能更改存货编码。请先核对并撤销相关后续记录，再修改绑定。');
  if (incompatible.some(sameModelVersion)) throw failure();

  const materials = await database.getAllAsync<{ id: string }>(
    `SELECT id FROM materials WHERE TRIM(model) = ? COLLATE NOCASE AND COALESCE(TRIM(version), '') = ? COLLATE NOCASE
     AND ${excludeInternalLabelHistory()}`,
    [scanModel, version]);
  const materialIds = new Set(materials.map(record => record.id));
  if (!materialIds.size) return;
  if (incompatible.some(record =>
    (safeJsonParseNullable<string[]>(record.source_material_ids, 'binding.returnSources') || [])
      .some(id => materialIds.has(id)))) throw failure();

  const allocations = await database.getAllAsync<{ return_id: string }>(
    `SELECT a.return_id FROM sales_return_allocations a
     JOIN materials m ON m.id = a.material_id
     WHERE TRIM(m.model) = ? COLLATE NOCASE AND COALESCE(TRIM(m.version), '') = ? COLLATE NOCASE
       AND ${excludeInternalLabelHistory('m.package_key')}`,
    [scanModel, version]);
  const protectedReturnIds = new Set(incompatible.map(record => record.id));
  if (allocations.some(record => protectedReturnIds.has(record.return_id))) throw failure();
};

const inboundArchiveKey = (scope: InboundSyncScope) =>
  [scope.inbound_no, scope.warehouse_id, scope.erp_account_key?.trim() || ''];

const distinctInboundScopes = (rows: InboundSyncScope[]) =>
  new Map(rows.map(scope => [JSON.stringify(inboundArchiveKey(scope)), scope])).values();

const readInboundArchive = async (database: SQLite.SQLiteDatabase, scope: InboundSyncScope) =>
  database.getFirstAsync<{ archive_id: string; archive_revision: number }>(
    'SELECT archive_id, archive_revision FROM inbound_documents WHERE inbound_no = ? AND warehouse_id = ? AND erp_account_key = ?',
    inboundArchiveKey(scope),
  );

// Only called inside the transaction changing the exported rows. Keep the identity even
// after the last deletion so recreating the same receipt supersedes older uploads.
const advanceInboundArchive = async (database: SQLite.SQLiteDatabase, scope: InboundSyncScope) => {
  const current = await readInboundArchive(database, scope);
  const key = inboundArchiveKey(scope);
  if (current) {
    await database.runAsync(
      'UPDATE inbound_documents SET archive_revision = ? WHERE inbound_no = ? AND warehouse_id = ? AND erp_account_key = ?',
      [current.archive_revision + 1, ...key],
    );
  } else {
    await database.runAsync(
      'INSERT INTO inbound_documents (inbound_no, warehouse_id, erp_account_key, archive_id, archive_revision) VALUES (?, ?, ?, ?, ?)',
      [...key, generateId(), 1],
    );
  }
};

const markInboundDocumentsForResync = async (database: SQLite.SQLiteDatabase, rows: InboundSyncScope[]) => {
  for (const scope of distinctInboundScopes(rows)) {
    await advanceInboundArchive(database, scope);
    await writeDocumentSyncStatus(database, scope, 'details-changed');
  }
};

const syncInventoryCodeToHistoricalRecordsWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  scanModel: string,
  inventoryCode: string | null | undefined,
  version?: string | null
): Promise<void> => {
  const normalizedModel = typeof scanModel === 'string' ? scanModel.trim() : '';
  if (!normalizedModel) {
    return;
  }
  const normalizedVersion = typeof version === 'string' ? version.trim() : '';

  const normalizedInventoryCode =
    typeof inventoryCode === 'string' && inventoryCode.trim() ? inventoryCode.trim() : null;

  // 发货、退货实收及再次出库额度必须保留同一个存货身份；不能只改写旧明细。
  await assertInventoryBindingReturnLinks(database, normalizedModel, normalizedVersion, normalizedInventoryCode);

  await database.runAsync(
    `UPDATE materials SET inventory_code = ? WHERE TRIM(model) = ? COLLATE NOCASE AND COALESCE(TRIM(version), '') = ? COLLATE NOCASE
     AND ${excludeInternalLabelHistory()}`,
    [normalizedInventoryCode, normalizedModel, normalizedVersion]
  );
  await database.runAsync(
    `UPDATE unpack_records SET inventory_code = ? WHERE TRIM(model) = ? COLLATE NOCASE AND COALESCE(TRIM(version), '') = ? COLLATE NOCASE
     AND ${excludeInternalLabelHistory()}`,
    [normalizedInventoryCode, normalizedModel, normalizedVersion]
  );
  const changedInboundRows = `TRIM(scan_model) = ? COLLATE NOCASE AND COALESCE(TRIM(version), '') = ? COLLATE NOCASE
    AND ${excludeInternalLabelHistory()} AND COALESCE(TRIM(inventory_code), '') <> ?`;
  const changedInboundParams = [normalizedModel, normalizedVersion, normalizedInventoryCode || ''];
  const affectedRows = await database.getAllAsync<InboundSyncScope>(
    `SELECT inbound_no, warehouse_id, erp_account_key FROM inbound_records WHERE ${changedInboundRows}`,
    changedInboundParams,
  );
  await markInboundDocumentsForResync(database, affectedRows);
  await database.runAsync(
    `UPDATE inbound_records SET inventory_code = ? WHERE ${changedInboundRows}`,
    [normalizedInventoryCode, ...changedInboundParams],
  );
  // Completed inventory counts keep the code captured alongside their ERP stock snapshot.
};

const getInventoryBindingsForModel = async (
  database: SQLite.SQLiteDatabase,
  model: string,
): Promise<InventoryBinding[]> => hydrateInventoryBindingVersions(database,
  await database.getAllAsync<InventoryBinding>(
    'SELECT * FROM inventory_bindings WHERE TRIM(scan_model) = ? COLLATE NOCASE ORDER BY created_at DESC', [model.trim()],
  ));

const invalidateChangedLegacyInboundBindings = async (
  database: SQLite.SQLiteDatabase,
  model: string,
  previous: InventoryBinding[],
) => {
  // Older rows without a stored code derive it when read, including a generic binding fallback.
  const rows = await database.getAllAsync<InboundSyncScope & Pick<InboundRecord, 'scan_model' | 'version'>>(
    `SELECT inbound_no, warehouse_id, erp_account_key, scan_model, version FROM inbound_records
     WHERE TRIM(scan_model) = ? COLLATE NOCASE AND COALESCE(TRIM(inventory_code), '') = ''`,
    [model],
  );
  if (!rows.length) return;
  const current = await getInventoryBindingsForModel(database, model);
  await markInboundDocumentsForResync(database, rows.filter(row =>
    resolveInboundInventoryCodeFromBindings(previous, row.scan_model, row.version) !==
    resolveInboundInventoryCodeFromBindings(current, row.scan_model, row.version),
  ));
};

export const getInventoryBindingsByModel = async (model: string): Promise<InventoryBinding[]> => {
  if (!model.trim()) return [];
  return runDatabaseReadWithRetry('getInventoryBindingsByModel', () => getInventoryBindingsForModel(getDb(), model));
};

const findBindingVersionConflict = (
  bindings: InventoryBinding[],
  versions: string[],
  excludedId?: string,
): string | undefined => {
  for (const version of versions.length ? versions : ['']) {
    if (bindings.some(binding => binding.id !== excludedId && bindingMatchesVersion(binding, version))) {
      return version || '未设置版本号（通用绑定）';
    }
  }
  return undefined;
};

const assertInventoryBindingAvailable = async (
  database: SQLite.SQLiteDatabase,
  binding: Pick<InventoryBinding, 'scan_model' | 'inventory_code' | 'versions'>,
  excludedId?: string,
): Promise<InventoryBinding[]> => {
  const codeMatch = await database.getFirstAsync<{ id: string }>(
    'SELECT id FROM inventory_bindings WHERE TRIM(inventory_code) = ? COLLATE NOCASE',
    [binding.inventory_code],
  );
  if (codeMatch && codeMatch.id !== excludedId) {
    throw new Error(`存货编码「${binding.inventory_code}」已存在，请编辑已有绑定`);
  }
  const previousBindings = await getInventoryBindingsForModel(database, binding.scan_model);
  const conflict = findBindingVersionConflict(previousBindings, binding.versions ?? [], excludedId);
  if (conflict !== undefined) {
    throw new Error(`型号「${binding.scan_model}」的版本号「${conflict}」已存在绑定，请核对已有记录`);
  }
  return previousBindings;
};

const replaceInventoryBindingAdditionalVersions = async (
  database: SQLite.SQLiteDatabase,
  id: string,
  versions: string[],
): Promise<void> => {
  await database.runAsync('DELETE FROM inventory_binding_versions WHERE binding_id = ?', [id]);
  for (const version of versions.slice(1)) {
    await database.runAsync(
      'INSERT INTO inventory_binding_versions (binding_id, version) VALUES (?, ?)', [id, version],
    );
  }
};

const syncInventoryBindingVersionsToHistory = async (
  database: SQLite.SQLiteDatabase,
  binding: Pick<InventoryBinding, 'scan_model' | 'inventory_code' | 'versions'>,
): Promise<void> => {
  for (const version of binding.versions?.length ? binding.versions : ['']) {
    await syncInventoryCodeToHistoricalRecordsWithDatabase(
      database, binding.scan_model, binding.inventory_code, version,
    );
  }
};

// Add/update the parent, aliases and historical identities in one transaction.
export const addInventoryBinding = async (
  binding: Omit<InventoryBinding, 'id' | 'created_at'>
): Promise<string> => {
  const id = generateId();
  const versions = getBindingVersions(binding);
  const normalized = {
    scan_model: binding.scan_model.trim(), inventory_code: binding.inventory_code.trim(), versions,
  };
  if (!normalized.scan_model || !normalized.inventory_code) {
    throw new Error('物料绑定的型号和存货编码不能为空');
  }
  await runExclusiveWriteTransaction(getDb(), 'addInventoryBinding', async database => {
    const previousBindings = await assertInventoryBindingAvailable(database, normalized);
    await database.runAsync(
      'INSERT INTO inventory_bindings (id, scan_model, version, inventory_code, supplier, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, normalized.scan_model, versions[0] ?? '', normalized.inventory_code,
        binding.supplier?.trim() || null, binding.description?.trim() || null, getISODateTime()],
    );
    await replaceInventoryBindingAdditionalVersions(database, id, versions);
    await syncInventoryBindingVersionsToHistory(database, normalized);
    await invalidateChangedLegacyInboundBindings(database, normalized.scan_model, previousBindings);
    await registerInventorySupplierWithDatabase(database, binding.supplier);
  });
  return id;
};

export const updateInventoryBinding = async (
  id: string,
  updates: Partial<InventoryBinding>
): Promise<void> => {
  await runExclusiveWriteTransaction(getDb(), 'updateInventoryBinding', async database => {
    const stored = await database.getFirstAsync<InventoryBinding>(
      'SELECT * FROM inventory_bindings WHERE id = ?', [id],
    );
    if (!stored) throw new Error('未找到要更新的物料绑定');
    const existing = (await hydrateInventoryBindingVersions(database, [stored]))[0];
    const existingVersions = getBindingVersions(existing);
    const versions = updates.versions !== undefined ? getBindingVersions(updates)
      : updates.version !== undefined ? getBindingVersions({ version: updates.version })
        : existingVersions;
    const next = {
      scan_model: (updates.scan_model ?? existing.scan_model).trim(),
      inventory_code: (updates.inventory_code ?? existing.inventory_code).trim(),
      supplier: updates.supplier === undefined ? existing.supplier?.trim() || '' : updates.supplier?.trim() || '',
      description: updates.description === undefined ? existing.description?.trim() || '' : updates.description?.trim() || '',
      versions,
    };
    if (!next.scan_model || !next.inventory_code) {
      throw new Error('物料绑定的型号和存货编码不能为空');
    }
    const versionsChanged = JSON.stringify(existingVersions) !== JSON.stringify(versions);
    const previousModel = existing.scan_model.trim();
    const modelChanged = next.scan_model.toUpperCase() !== previousModel.toUpperCase();
    const previousBindings = await assertInventoryBindingAvailable(database, next, id);
    const previousModelBindings = modelChanged ? await getInventoryBindingsForModel(database, previousModel) : [];
    // Removing an alias at the same time must not bypass the return identity protection.
    if (next.inventory_code.toUpperCase() !== existing.inventory_code.trim().toUpperCase()) {
      for (const version of existingVersions.length ? existingVersions : ['']) {
        await assertInventoryBindingReturnLinks(database, existing.scan_model.trim(), version, next.inventory_code);
      }
    }
    await database.runAsync(
      'UPDATE inventory_bindings SET scan_model = ?, version = ?, inventory_code = ?, supplier = ?, description = ? WHERE id = ?',
      [next.scan_model, versions[0] ?? '', next.inventory_code, next.supplier || null, next.description || null, id],
    );
    if (versionsChanged) await replaceInventoryBindingAdditionalVersions(database, id, versions);
    if (versionsChanged || next.scan_model !== previousModel || next.inventory_code !== existing.inventory_code.trim()) {
      await syncInventoryBindingVersionsToHistory(database, next);
      await invalidateChangedLegacyInboundBindings(database, next.scan_model, previousBindings);
      if (modelChanged) await invalidateChangedLegacyInboundBindings(database, previousModel, previousModelBindings);
    }
    await registerInventorySupplierWithDatabase(database, next.supplier);
  });
};

export const deleteInventoryBinding = async (id: string): Promise<void> => {
  if (typeof id !== 'string' || !id.trim()) return;
  await runExclusiveWriteTransaction(getDb(), 'deleteInventoryBinding', async database => {
    const binding = await database.getFirstAsync<InventoryBinding>('SELECT * FROM inventory_bindings WHERE id = ?', [id.trim()]);
    if (!binding) return;
    const model = binding.scan_model.trim();
    const previousBindings = await getInventoryBindingsForModel(database, model);
    // Explicit deletion also keeps the Web preview adapter consistent with SQLite's FK cascade.
    await database.runAsync('DELETE FROM inventory_binding_versions WHERE binding_id = ?', [id.trim()]);
    await database.runAsync('DELETE FROM inventory_bindings WHERE id = ?', [id.trim()]);
    await invalidateChangedLegacyInboundBindings(database, model, previousBindings);
  });
};

// Import adds explicit versions to the same identity; conflicts skip the complete row.
export const importInventoryBindings = async (
  bindings: Array<{
    excelRow?: number;
    scan_model: string;
    version?: string;
    versions?: string[];
    inventory_code: string;
    supplier?: string;
    description?: string;
  }>
): Promise<InventoryBindingImportResult> => {
  return runExclusiveWriteTransaction(getDb(), 'importInventoryBindings', async database => {
    const result: InventoryBindingImportResult = { inserted: 0, updated: 0, unchanged: 0, conflicts: [] };
    for (const [index, binding] of bindings.entries()) {
      const model = binding.scan_model.trim();
      const code = binding.inventory_code.trim();
      const incomingVersions = getBindingVersions(binding);
      if (!model || !code) {
        throw new Error(`物料绑定第 ${index + 1} 行缺少型号或存货编码，已取消整批导入`);
      }
      const stored = await database.getFirstAsync<InventoryBinding>(
        'SELECT * FROM inventory_bindings WHERE TRIM(inventory_code) = ? COLLATE NOCASE', [code],
      );
      const existing = stored ? (await hydrateInventoryBindingVersions(database, [stored]))[0] : null;
      const existingVersions = existing ? getBindingVersions(existing) : [];
      const versions = existing ? normalizeBindingVersions([...existingVersions, ...incomingVersions]) : incomingVersions;
      const sameIdentity = !existing || existing.scan_model.trim().toUpperCase() === model.toUpperCase();
      const sameMode = !existing || Boolean(existingVersions.length) === Boolean(incomingVersions.length);
      const previousBindings = await getInventoryBindingsForModel(database, model);
      const conflict = findBindingVersionConflict(previousBindings, versions, existing?.id);
      if (!sameIdentity || !sameMode || conflict !== undefined) {
        const location = binding.excelRow ? `第 ${binding.excelRow} 行：` : '';
        result.conflicts.push(`${location}${model}${incomingVersions.length ? '/' + incomingVersions.join('、') : ''}（${code}）` +
          (conflict !== undefined ? `：版本「${conflict}」已被其他绑定使用` : '：与已有绑定的型号或版本设置不同'));
        continue;
      }
      const supplier = binding.supplier?.trim() || existing?.supplier?.trim() || '';
      const description = binding.description?.trim() || existing?.description?.trim() || '';
      if (existing) {
        const versionsChanged = JSON.stringify(existingVersions) !== JSON.stringify(versions);
        const changed = versionsChanged || supplier !== (existing.supplier || '') || description !== (existing.description || '');
        if (changed) {
          await database.runAsync(
            'UPDATE inventory_bindings SET version = ?, supplier = ?, description = ? WHERE id = ?',
            [versions[0] ?? '', supplier || null, description || null, existing.id],
          );
          if (versionsChanged) {
            await replaceInventoryBindingAdditionalVersions(database, existing.id, versions);
            await syncInventoryBindingVersionsToHistory(database, {
              scan_model: existing.scan_model.trim(), inventory_code: existing.inventory_code.trim(), versions,
            });
            await invalidateChangedLegacyInboundBindings(database, model, previousBindings);
          }
          result.updated++;
        } else result.unchanged++;
      } else {
        const id = generateId();
        await database.runAsync(
          'INSERT INTO inventory_bindings (id, scan_model, version, inventory_code, supplier, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [id, model, versions[0] ?? '', code, supplier || null, description || null, getISODateTime()],
        );
        await replaceInventoryBindingAdditionalVersions(database, id, versions);
        await syncInventoryBindingVersionsToHistory(database, { scan_model: model, inventory_code: code, versions });
        await invalidateChangedLegacyInboundBindings(database, model, previousBindings);
        result.inserted++;
      }
      await registerInventorySupplierWithDatabase(database, supplier);
    }
    return result;
  });
};

// ========== 入库记录相关函数 ==========

const getNextDailySequence = async (
  database: SQLite.SQLiteDatabase,
  tableName: DailySequenceTableName,
  columnName: DailySequenceColumnName,
  prefix: string
): Promise<number> => {
  if (!isDailySequenceTableName(tableName)) {
    throw new Error(`非法的序列表名: ${tableName}`);
  }

  if (DAILY_SEQUENCE_COLUMN_BY_TABLE[tableName] !== columnName) {
    throw new Error(`非法的序列列名组合: ${tableName}.${columnName}`);
  }

  const rows = await database.getAllAsync<{ document_no: string }>(
    `SELECT ${columnName} as document_no
     FROM ${tableName}
     WHERE ${columnName} LIKE ?
     GROUP BY ${columnName}`,
    [`${prefix}-%`]
  );

  let maxSequence = 0;

  rows.forEach((row) => {
    const documentNo = row.document_no || '';
    const suffix = documentNo.startsWith(`${prefix}-`) ? documentNo.slice(prefix.length + 1) : '';
    const sequence = parseInt(suffix, 10);

    if (!Number.isNaN(sequence)) {
      maxSequence = Math.max(maxSequence, sequence);
    }
  });

  return maxSequence + 1;
};

// 生成入库单号
export const generateInboundNo = async (): Promise<string> => {
  try {
    if (!db) {
      logger.warn('[generateInboundNo] 数据库未初始化，等待初始化...');
      await initDatabase();
    }

    const database = getDb();
    const today = getLocalDateString();
    const todayPrefix = `RK-${today}`;

    const sequence = String(
      await getNextDailySequence(database, 'inbound_records', 'inbound_no', todayPrefix)
    ).padStart(3, '0');

    return `${todayPrefix}-${sequence}`;
  } catch (error) {
    logger.error('生成入库单号失败:', error);
    return `RK-${getLocalDateString()}-001`;
  }
};

export const getInboundExportSummaryRows = async (
  warehouseId?: string
): Promise<InboundExportSummaryRow[]> => {
  try {
    const params: SQLite.SQLiteBindValue[] = [];
    const conditions: string[] = [];

    if (warehouseId) {
      conditions.push('i.warehouse_id = ?');
      params.push(warehouseId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await runDatabaseReadWithRetry('getInboundExportSummaryRows', () =>
      getDb().getAllAsync<InboundExportSummaryRow>(
        `SELECT
        COALESCE(i.warehouse_name, '') AS warehouse_name,
        COALESCE(NULLIF(TRIM(i.inventory_code), ''), ib.inventory_code, '') AS inventory_code,
        COALESCE(i.scan_model, '') AS scan_model,
        COALESCE(i.version, '') AS version,
        COALESCE(i.package, '') AS package,
        SUM(COALESCE(i.quantity, 0)) AS total_quantity,
        COALESCE(i.in_date, '') AS in_date
      FROM inbound_records i
      LEFT JOIN ${INVENTORY_BINDING_HISTORY_SOURCE} ib
        ON TRIM(ib.scan_model) COLLATE NOCASE = TRIM(i.scan_model) COLLATE NOCASE
        AND COALESCE(TRIM(ib.version), '') COLLATE NOCASE =
          COALESCE(TRIM(i.version), '') COLLATE NOCASE
      ${whereClause}
      GROUP BY
        COALESCE(i.warehouse_name, ''),
        COALESCE(NULLIF(TRIM(i.inventory_code), ''), ib.inventory_code, ''),
        COALESCE(i.scan_model, ''),
        COALESCE(i.version, ''),
        COALESCE(i.package, ''),
        COALESCE(i.in_date, '')
      ORDER BY warehouse_name, in_date, scan_model, version, package`,
        params
      )
    );

    return rows.map((row) => ({
      warehouse_name: row.warehouse_name || '',
      inventory_code: row.inventory_code || '',
      scan_model: row.scan_model || '',
      version: row.version || '',
      package: row.package || '',
      total_quantity: Number(row.total_quantity || 0),
      in_date: row.in_date || '',
    }));
  } catch (error) {
    logger.error('[getInboundExportSummaryRows] 获取入库汇总失败:', error);
    throw error;
  }
};

export const getInboundDocumentSummaries = async (
  warehouseId?: string
): Promise<InboundDocumentSummary[]> => {
  try {
    let sql = `
      SELECT
        inbound_no,
        GROUP_CONCAT(DISTINCT NULLIF(TRIM(erp_account_key), '')) AS erp_account_keys,
        warehouse_id,
        MAX(warehouse_name) AS warehouse_name,
        MAX(in_date) AS in_date,
        MAX(created_at) AS created_at,
        CASE WHEN SUM(CASE WHEN completion_status = 'partial' THEN 1 ELSE 0 END) > 0 THEN 'partial' ELSE 'complete' END AS completion_status,
        COUNT(*) AS record_count,
        COUNT(DISTINCT CASE
          WHEN TRIM(COALESCE(inventory_code, '')) != '' THEN json_array('code', LOWER(TRIM(inventory_code)))
          WHEN TRIM(COALESCE(scan_model, '')) != '' THEN json_array('model', UPPER(TRIM(scan_model)), UPPER(TRIM(COALESCE(version, ''))))
        END) AS model_count,
        SUM(CAST(quantity AS INTEGER)) AS total_quantity,
        CASE
          WHEN SUM(CASE WHEN sync_status = 'success' THEN 1 ELSE 0 END) = COUNT(*) THEN 'success'
          WHEN SUM(CASE WHEN sync_status = 'failed' THEN 1 ELSE 0 END) > 0 THEN 'failed'
          ELSE 'pending'
        END AS sync_status,
        MAX(sync_file_name) AS sync_file_name,
        MAX(synced_at) AS synced_at,
        MAX(sync_message) AS sync_message
      FROM inbound_records`;
    const params: SQLite.SQLiteBindValue[] = [];

    if (warehouseId) {
      sql += ' WHERE warehouse_id = ?';
      params.push(warehouseId);
    }

    sql += `
      GROUP BY inbound_no, warehouse_id, COALESCE(TRIM(erp_account_key), '')
      ORDER BY MAX(created_at) DESC, inbound_no DESC`;

    const rows = await runDatabaseReadWithRetry('getInboundDocumentSummaries', () =>
      getDb().getAllAsync<InboundDocumentSummary>(sql, params)
    );

    return rows.map((row) => ({
      inbound_no: row.inbound_no,
      erp_account_key: row.erp_account_keys || undefined,
      erp_account_keys: row.erp_account_keys || undefined,
      warehouse_id: row.warehouse_id,
      warehouse_name: row.warehouse_name,
      in_date: row.in_date,
      created_at: row.created_at,
      completion_status: row.completion_status === 'partial' ? 'partial' : 'complete',
      record_count: Number(row.record_count || 0),
      model_count: Number(row.model_count || 0),
      total_quantity: Number(row.total_quantity || 0),
      sync_status: normalizeDocumentSyncStatus(row.sync_status),
      sync_file_name: row.sync_file_name || undefined,
      synced_at: row.synced_at || undefined,
      sync_message: row.sync_message || undefined,
    }));
  } catch (error) {
    logger.error('[getInboundDocumentSummaries] 获取入库单列表失败:', error);
    throw error;
  }
};

const getInboundDocumentRows = async (
  database: SQLite.SQLiteDatabase,
  inboundNo: string,
  warehouseId?: string,
  accountKey?: string
): Promise<InboundRecord[]> => {
  const trimmedInboundNo = inboundNo.trim();
  if (!trimmedInboundNo) {
    return [];
  }

  let sql = `SELECT
      i.id,
      i.inbound_no,
      i.warehouse_id,
      i.warehouse_name,
      i.inventory_code,
      i.scan_model,
      i.batch,
      i.quantity,
      i.in_date,
      i.notes,
      i.raw_content AS rawContent,
      i.created_at,
      i.scanned_at,
      i.package,
      i.version,
      i.productionDate,
      i.traceNo,
      i.sourceNo,
      i.package_key,
      i.customFields,
      i.completion_status,
      i.erp_account_key,
      i.rule_id,
      i.rule_name,
      i.sync_status,
      i.sync_file_name,
      i.synced_at,
      i.sync_message
    FROM inbound_records i
    WHERE i.inbound_no = ?`;
  const params: SQLite.SQLiteBindValue[] = [trimmedInboundNo];

  if (warehouseId) {
    sql += ' AND i.warehouse_id = ?';
    params.push(warehouseId);
  }

  if (accountKey !== undefined) {
    sql += " AND COALESCE(TRIM(i.erp_account_key), '') = ?";
    params.push(accountKey.trim());
  }
  sql += ' ORDER BY i.created_at DESC, i.id DESC';

  return hydrateInboundRecordRows(database, await database.getAllAsync<InboundRecordRow>(sql, params));
};

export const getInboundRecordsByNo = async (
  inboundNo: string,
  warehouseId?: string,
  accountKey?: string
): Promise<InboundRecord[]> => {
  try {
    return await runDatabaseReadWithRetry('getInboundRecordsByNo', () =>
      getInboundDocumentRows(getDb(), inboundNo, warehouseId, accountKey),
    );
  } catch (error) {
    logger.error('[getInboundRecordsByNo] 获取入库单明细失败:', error);
    throw error;
  }
};

/**
 * 检查入库记录中是否已存在指定的 traceNo（追踪码）
 * @param traceNo 追踪码
 * @returns 存在返回 true，否则 false
 */
const inboundTraceNoExists = async (
  database: SQLite.SQLiteDatabase,
  traceNo: string,
  excludedRecordIds: string[] = []
): Promise<boolean> => {
  const identity = getTraceIdentity(traceNo);
  if (!identity) return false;
  const excluded = excludedRecordIds.map(id => id.trim()).filter(Boolean);
  const exclusion = excluded.length ? ` AND id NOT IN (${excluded.map(() => '?').join(', ')})` : '';
  const row = await database.getFirstAsync<{ id: string }>(
    `SELECT id FROM inbound_records WHERE UPPER(TRIM(traceNo)) = ?${exclusion} LIMIT 1`, [identity, ...excluded]
  );
  return !!row;
};

export const checkInboundTraceNoExists = async (
  traceNo: string, _warehouseId?: string, excludedRecordIds: string[] = []
): Promise<boolean> => {
  if (!traceNo.trim()) return false;
  try {
    return await runDatabaseReadWithRetry('checkInboundTraceNoExists', () =>
      inboundTraceNoExists(getDb(), traceNo, excludedRecordIds)
    );
  } catch (error) {
    logger.error('[checkInboundTraceNoExists] 查询追踪码失败:', error);
    throw new Error('历史入库追溯码核对失败，请重试', { cause: error });
  }
};

type InboundRecordInsert = Omit<InboundRecord, 'id' | 'created_at'> & {
  id?: string;
};

const insertInboundRecord = async (
  database: SQLite.SQLiteDatabase,
  record: InboundRecordInsert,
  options?: {
    id?: string;
    createdAt?: string;
  }
): Promise<string> => {
  const id = options?.id || record.id || generateId();
  const createdAt = options?.createdAt || getISODateTime();
  const quantity = parseQuantity(record.quantity, { min: 1 });
  const normalizedModel = normalizeInboundModel(record.scan_model);
  const normalizedVersion = normalizeInboundVersion(record.version);
  const normalizedInventoryCode = String(record.inventory_code || '').trim();

  if (quantity === null) {
    throw new Error('入库数量无效，必须为大于 0 的整数');
  }
  if (!normalizedModel) {
    throw new Error('入库型号不能为空');
  }

  if (record.traceNo && await inboundTraceNoExists(database, record.traceNo)) {
    throw new Error(`追踪码已入库，不能重复保存：${record.traceNo}`);
  }
  if (record.package_key) {
    await assertPackageIsNotSplitWithDatabase(database, record.package_key);
    if (await findInboundPackage(database, record.package_key)) throw new Error('此包装已入库，不能重复保存');
  }
  await database.runAsync(
    `INSERT INTO inbound_records (
      id, inbound_no, warehouse_id, warehouse_name, inventory_code, scan_model, batch,
      quantity, in_date, notes, raw_content, created_at, package, version,
      productionDate, traceNo, sourceNo, package_key, customFields, rule_id, rule_name, sync_status,
      sync_file_name, synced_at, sync_message, scanned_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      record.inbound_no,
      record.warehouse_id,
      record.warehouse_name,
      normalizedInventoryCode || null,
      normalizedModel,
      record.batch || null,
      quantity,
      record.in_date,
      record.notes || null,
      record.rawContent || null,
      createdAt,
      record.package || null,
      normalizedVersion || null,
      record.productionDate || null,
      record.traceNo || null,
      record.sourceNo || null,
      record.package_key || null,
      record.customFields ? JSON.stringify(record.customFields) : null,
      record.rule_id || null,
      record.rule_name || null,
      record.sync_status || 'pending',
      record.sync_file_name || null,
      record.synced_at || null,
      record.sync_message || null,
      record.scanned_at || null,
    ]
  );

  if (record.erp_account_key) {
    await database.runAsync('UPDATE inbound_records SET erp_account_key = ? WHERE id = ?', [record.erp_account_key, id]);
  }
  return id;
};

// 添加入库记录
export const addInboundRecord = async (record: InboundRecordInsert): Promise<string> => {
  try {
    const database = getDb();
    let id = '';
    await runExclusiveWriteTransaction(database, 'addInboundRecord', async (transactionDatabase) => {
      id = await insertInboundRecord(transactionDatabase, record);
      await advanceInboundArchive(transactionDatabase, record);
    });
    return id;
  } catch (error) {
    logger.error('添加入库记录失败:', error);
    throw error;
  }
};

export const addInboundRecordsBatch = async (
  records: InboundRecordInsert[],
  options?: { completionStatus: InboundCompletionStatus; expectedSavedIds: string[] },
): Promise<string[]> => {
  if (records.length === 0) {
    return [];
  }

  try {
    const database = getDb();
    return await runExclusiveWriteTransaction(database, 'addInboundRecordsBatch', async (transactionDatabase) => {
      const ids: string[] = [];
      assertUniqueTraceNosInBatch(records, '入库记录');
      const existingRecords: ExistingInboundRecordIdentity[] = [];
      const recordsToInsert: InboundRecordInsert[] = [];

      for (const record of records) {
        const stableId = record.id?.trim();
        const existing = stableId
          ? await transactionDatabase.getFirstAsync<ExistingInboundRecordIdentity>(
              `SELECT id, inbound_no, warehouse_id, inventory_code, scan_model, version, quantity, traceNo, package_key, batch, productionDate, erp_account_key
               FROM inbound_records
               WHERE id = ?
               LIMIT 1`,
              [stableId]
            )
          : null;

        if (!existing) {
          recordsToInsert.push(record);
          continue;
        }
        if (!isEquivalentInboundRecord(existing, record)) {
          throw new Error('检测到相同记录标识对应不同入库内容，请清空草稿后重新扫描');
        }
        existingRecords.push(existing);
        ids.push(existing.id);
      }

      if (existingRecords.length > 0 && recordsToInsert.length > 0) {
        throw new Error('检测到入库草稿仅有部分记录已保存，请勿继续提交并检查入库记录');
      }
      if (existingRecords.length === records.length) {
        return ids;
      }

      const scope = records[0];
      if (options) {
        if (records.some(record => record.inbound_no !== scope.inbound_no || record.warehouse_id !== scope.warehouse_id ||
          record.erp_account_key !== scope.erp_account_key)) throw new Error('入库批次不能混合不同单据或账套');
        const saved = await transactionDatabase.getAllAsync<{ id: string; completion_status?: string }>(
          "SELECT id, completion_status FROM inbound_records WHERE inbound_no = ? AND warehouse_id = ? AND COALESCE(TRIM(erp_account_key), '') = ?",
          [scope.inbound_no, scope.warehouse_id, scope.erp_account_key?.trim() || ''],
        );
        if (saved.some(record => record.completion_status !== 'partial')) throw new Error('本单已入库完成，不能继续扫码');
        if (JSON.stringify(saved.map(record => record.id).sort()) !== JSON.stringify([...options.expectedSavedIds].sort())) {
          throw new Error('本单已保存记录发生变化，请返回后重新进入再确认');
        }
      }
      for (const record of recordsToInsert) {
        ids.push(await insertInboundRecord(transactionDatabase, record));
      }
      for (const document of distinctInboundScopes(recordsToInsert)) {
        await advanceInboundArchive(transactionDatabase, document);
      }
      if (options) {
        await transactionDatabase.runAsync(
          `UPDATE inbound_records SET completion_status = ?, sync_status = 'pending',
            sync_file_name = NULL, synced_at = NULL, sync_message = NULL
            WHERE inbound_no = ? AND warehouse_id = ? AND COALESCE(TRIM(erp_account_key), '') = ?`,
          [options.completionStatus, scope.inbound_no, scope.warehouse_id, scope.erp_account_key?.trim() || ''],
        );
      }
      return ids;
    });
  } catch (error) {
    logger.error('批量添加入库记录失败:', error);
    throw error;
  }
};

function assertSyncReceiptMatches(rows: { id: string }[], expectedIds: readonly string[]) {
  const ids = new Set(expectedIds);
  if (!rows.length || rows.length !== ids.size || rows.some(row => !ids.has(row.id))) {
    throw new DocumentSyncSnapshotChangedError();
  }
}

type InboundSyncScope = Pick<InboundRecord, 'inbound_no' | 'warehouse_id' | 'erp_account_key'>;
type InventorySyncScope = Pick<InventoryCheckRecord, 'check_no' | 'warehouse_id'>;

const requireInboundArchive = async (database: SQLite.SQLiteDatabase, scope: InboundSyncScope) => {
  const row = await readInboundArchive(database, scope);
  if (!row?.archive_id || !Number.isSafeInteger(row.archive_revision) || row.archive_revision < 1) {
    throw new Error('无法确定入库单归档版本，请重新打开记录后再同步');
  }
  return { inboundArchiveId: row.archive_id, inboundArchiveRevision: row.archive_revision };
};

// Hold the same queue slot while resolving legacy bindings and reading the revision.
// Otherwise an edit between the two reads could give an older workbook a newer revision.
export const getInboundArchiveSnapshot = (inboundNo: string, warehouseId: string, accountKey: string) =>
  runDatabaseReadWithRetry('getInboundArchiveSnapshot', () =>
    useDatabaseOnQueue('getInboundArchiveSnapshot', async database => {
      const sameNumber = await getInboundDocumentRows(database, inboundNo, warehouseId);
      const records = sameNumber.filter(row => (row.erp_account_key?.trim() || '') === accountKey.trim());
      if (!records.length) return null;
      const archive = await requireInboundArchive(database, records[0]);
      return { records, archive, sharedFileName: records.length !== sameNumber.length };
    }));

async function writeDocumentSyncStatus(
  transaction: SQLite.SQLiteDatabase,
  scope: InboundSyncScope | InventorySyncScope,
  change: DocumentSyncStatus | 'details-changed',
  fileName?: string,
  message?: string,
  expectedIds?: readonly string[],
  expectedContentVersion?: string,
): Promise<void> {
  const inbound = 'inbound_no' in scope;
  const table = inbound ? 'inbound_records' : 'inventory_check_records';
  const where = inbound
    ? "inbound_no = ? AND warehouse_id = ? AND COALESCE(TRIM(erp_account_key), '') = ?"
    : 'check_no = ? AND warehouse_id = ?';
  const accountKey = inbound ? scope.erp_account_key?.trim() || '' : '';
  const params = inbound
    ? [scope.inbound_no, scope.warehouse_id, accountKey]
    : [scope.check_no, scope.warehouse_id];
  if (expectedIds) {
    if (inbound && expectedContentVersion !== undefined) {
      const rows = await getInboundDocumentRows(transaction, scope.inbound_no, scope.warehouse_id, accountKey);
      assertSyncReceiptMatches(rows, expectedIds);
      const archive = expectedContentVersion.startsWith('palm-inbound:')
        ? await requireInboundArchive(transaction, scope) : undefined;
      if (inboundSyncContentVersion(rows, archive) !== expectedContentVersion) throw new DocumentSyncSnapshotChangedError();
    } else {
      const rows = await transaction.getAllAsync<{ id: string }>(
        `SELECT id FROM ${table} WHERE ${where}`, params,
      );
      assertSyncReceiptMatches(rows, expectedIds);
    }
  }
  // Only a local change to the exported rows invalidates a successful upload.
  // A failed request is never evidence of a change, even without a snapshot.
  const status = change === 'details-changed' ? 'pending' : change;
  const protectAccepted = change !== 'details-changed' && status !== 'success'
    ? " AND COALESCE(sync_status, 'pending') <> 'success'"
    : '';
  await transaction.runAsync(
    `UPDATE ${table} SET sync_status = ?, sync_file_name = ?, synced_at = ?, sync_message = ? WHERE ${where}${protectAccepted}`,
    [status, status === 'success' ? fileName || null : null, status === 'success' ? getISODateTime() : null,
      status === 'failed' ? message || null : null, ...params],
  );
}

export const updateInboundDocumentSyncStatus = async (
  inboundNo: string,
  warehouseId: string,
  status: DocumentSyncStatus,
  fileName?: string,
  message?: string,
  accountKey = '',
  expectedIds?: readonly string[],
  expectedContentVersion?: string,
): Promise<void> => {
  const trimmedInboundNo = inboundNo.trim();
  const trimmedWarehouseId = warehouseId.trim();
  if (!trimmedInboundNo || !trimmedWarehouseId) {
    return;
  }

  try {
    const database = getDb();
    await runExclusiveWriteTransaction(database, 'updateInboundDocumentSyncStatus', async (transactionDatabase) => {
      await writeDocumentSyncStatus(transactionDatabase,
        { inbound_no: trimmedInboundNo, warehouse_id: trimmedWarehouseId, erp_account_key: accountKey },
        status, fileName, message, expectedIds, expectedContentVersion,
      );
    });
  } catch (error) {
    logger.error('[updateInboundDocumentSyncStatus] 更新入库单同步状态失败:', error);
    throw error;
  }
};

// 删除入库记录
export const deleteInboundRecord = async (id: string): Promise<void> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[deleteInboundRecord] 无效的 id:', id);
      return;
    }

    const database = getDb();
    const trimmedId = id.trim();

    await runExclusiveWriteTransaction(database, 'deleteInboundRecord', async (transactionDatabase) => {
      const scope = await transactionDatabase.getFirstAsync<InboundSyncScope>(
        'SELECT inbound_no, warehouse_id, erp_account_key FROM inbound_records WHERE id = ?', [trimmedId],
      );
      if (!scope) return;
      await transactionDatabase.runAsync('DELETE FROM inbound_records WHERE id = ?', [trimmedId]);
      await advanceInboundArchive(transactionDatabase, scope);
      if (scope.erp_account_key?.trim()) {
        await transactionDatabase.runAsync(
          "UPDATE inbound_records SET completion_status = 'partial' WHERE inbound_no = ? AND warehouse_id = ? AND COALESCE(TRIM(erp_account_key), '') = ?",
          [scope.inbound_no, scope.warehouse_id, scope.erp_account_key.trim()],
        );
      }
      await writeDocumentSyncStatus(transactionDatabase, scope, 'details-changed');
    });
  } catch (error) {
    logger.error('[deleteInboundRecord] 删除入库记录失败:', error);
    throw error;
  }
};

export const deleteInboundDocument = async (
  inboundNo: string,
  warehouseId: string,
  accountKey = ''
): Promise<void> => {
  try {
    const trimmedInboundNo = inboundNo.trim();
    const trimmedWarehouseId = warehouseId.trim();

    if (!trimmedInboundNo || !trimmedWarehouseId) {
      logger.warn('[deleteInboundDocument] 无效的入库单参数:', { inboundNo, warehouseId });
      return;
    }

    const database = getDb();

    await runExclusiveWriteTransaction(database, 'deleteInboundDocument', async (transactionDatabase) => {
      await transactionDatabase.runAsync(
        "DELETE FROM inbound_records WHERE inbound_no = ? AND warehouse_id = ? AND COALESCE(TRIM(erp_account_key), '') = ?",
        [trimmedInboundNo, trimmedWarehouseId, accountKey.trim()]
      );
    });
  } catch (error) {
    logger.error('[deleteInboundDocument] 删除入库单失败:', error);
    throw error;
  }
};

// ========== 盘点记录相关函数 ==========

// 生成盘点单号
export const generateCheckNo = async (warehouseId: string): Promise<string> => {
  try {
    const database = getDb();
    const today = getLocalDateString();
    const todayPrefix = `PD-${today}`;

    return await runExclusiveWriteTransaction(database, 'generateCheckNo', async transaction => {
      const next = await getNextDailySequence(transaction, 'inventory_check_documents', 'check_no', todayPrefix);
      const no = `${todayPrefix}-${String(next).padStart(3, '0')}`;
      await transaction.runAsync(
        'INSERT INTO inventory_check_documents (check_no, warehouse_id, archive_id) VALUES (?, ?, ?)',
        [no, warehouseId, generateId()],
      );
      return no;
    });
  } catch (error) {
    logger.error('生成盘点单号失败:', error);
    throw new Error('无法生成盘点单号，请稍后重试');
  }
};

export async function getInventoryCheckArchiveId(checkNo: string, warehouseId: string): Promise<string> {
  const row = await runDatabaseReadWithRetry('getInventoryCheckArchiveId', () =>
    getDb().getFirstAsync<{ archive_id: string }>(
      'SELECT archive_id FROM inventory_check_documents WHERE check_no = ? AND warehouse_id = ?', [checkNo, warehouseId]));
  if (!row?.archive_id) throw new Error('无法确定盘点单归档标识，请重新打开记录后再同步');
  return row.archive_id;
}

export async function getInventoryCheckArchiveSnapshot(checkNo: string, warehouseId: string, expectedIds: readonly string[]) {
  const rows = await runDatabaseReadWithRetry('getInventoryCheckArchiveSnapshot', () =>
    getDb().getAllAsync<{ id: string; archive_id: string; archive_revision: number }>(
      `SELECT r.id, d.archive_id, d.archive_revision
       FROM inventory_check_records r
       JOIN inventory_check_documents d ON d.check_no = r.check_no AND d.warehouse_id = r.warehouse_id
       WHERE r.check_no = ? AND r.warehouse_id = ?`, [checkNo, warehouseId]));
  assertSyncReceiptMatches(rows, expectedIds);
  const { archive_id, archive_revision } = rows[0];
  if (!archive_id) throw new Error('无法确定盘点单归档标识，请重新打开记录后再同步');
  return { inventoryArchiveId: archive_id, inventoryArchiveRevision: archive_revision };
}

// 获取所有盘点记录
export const getAllInventoryCheckRecords = async (
  warehouseId?: string,
  checkType?: 'whole' | 'partial'
): Promise<InventoryCheckRecord[]> => {
  try {
    let sql = 'SELECT * FROM inventory_check_records c';
    const params: SQLite.SQLiteBindValue[] = [];

    if (warehouseId) {
      sql += ' WHERE c.warehouse_id = ?';
      params.push(warehouseId);
    }

    if (checkType) {
      sql += warehouseId ? ' AND c.check_type = ?' : ' WHERE c.check_type = ?';
      params.push(checkType);
    }

    sql += ' ORDER BY c.created_at DESC';

    const results = await runDatabaseReadWithRetry('getAllInventoryCheckRecords', () =>
      getDb().getAllAsync<InventoryCheckRecordRow>(sql, params)
    );

    return results.map((r) => ({
      ...r,
      customFields: safeJsonParseNullable<Record<string, string>>(r.customFields, 'database.safeJsonParseNullable') ?? undefined,
    }));
  } catch (error) {
    logger.error('获取盘点记录失败:', error);
    throw error;
  }
};

export const getInventoryCheckExportSummaryRows = async (
  warehouseId?: string,
  checkType?: 'whole' | 'partial'
): Promise<InventoryCheckExportSummaryRow[]> => {
  try {
    const params: SQLite.SQLiteBindValue[] = [];
    const conditions: string[] = [];

    if (warehouseId) {
      conditions.push('c.warehouse_id = ?');
      params.push(warehouseId);
    }

    if (checkType) {
      conditions.push('c.check_type = ?');
      params.push(checkType);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await runDatabaseReadWithRetry('getInventoryCheckExportSummaryRows', () =>
      getDb().getAllAsync<InventoryCheckExportSummaryRow>(
        `SELECT
        COALESCE(c.warehouse_name, '') AS warehouse_name,
        COALESCE(c.inventory_code, '') AS inventory_code,
        COALESCE(c.scan_model, '') AS scan_model,
        COALESCE(c.version, '') AS version,
        COALESCE(c.package, '') AS package,
        SUM(COALESCE(c.actual_quantity, c.quantity, 0)) AS total_quantity,
        COALESCE(c.check_date, '') AS check_date
      FROM inventory_check_records c
      ${whereClause}
      GROUP BY
        COALESCE(c.warehouse_name, ''),
        COALESCE(c.inventory_code, ''),
        COALESCE(c.scan_model, ''),
        COALESCE(c.version, ''),
        COALESCE(c.package, ''),
        COALESCE(c.check_date, '')
      ORDER BY warehouse_name, check_date, inventory_code, scan_model, version`,
        params
      )
    );

    return rows.map((row) => ({
      warehouse_name: row.warehouse_name || '',
      inventory_code: row.inventory_code || '',
      scan_model: row.scan_model || '',
      version: row.version || '',
      package: row.package || '',
      total_quantity: Number(row.total_quantity || 0),
      check_date: row.check_date || '',
    }));
  } catch (error) {
    logger.error('[getInventoryCheckExportSummaryRows] 获取盘点汇总失败:', error);
    throw error;
  }
};

export const getInventoryCheckDocumentSummaries = async (
  warehouseId?: string,
  erpAccountKey?: string
): Promise<InventoryCheckDocumentSummary[]> => {
  try {
    let sql = `
      SELECT
        check_no,
        warehouse_id,
        MAX(warehouse_name) AS warehouse_name,
        MAX(check_date) AS check_date,
        MAX(created_at) AS created_at,
        COUNT(*) AS record_count,
        COUNT(DISTINCT CASE
          WHEN TRIM(COALESCE(inventory_code, '')) != '' THEN json_array('code', LOWER(TRIM(inventory_code)))
          WHEN TRIM(COALESCE(scan_model, '')) != '' THEN json_array('model', UPPER(TRIM(scan_model)), UPPER(TRIM(COALESCE(version, ''))))
        END) AS model_count,
        SUM(COALESCE(actual_quantity, quantity, 0)) AS total_quantity,
        SUM(CASE WHEN check_type = 'whole' THEN 1 ELSE 0 END) AS whole_count,
        SUM(CASE WHEN check_type = 'partial' THEN 1 ELSE 0 END) AS partial_count,
        CASE
          WHEN SUM(CASE WHEN sync_status = 'success' THEN 1 ELSE 0 END) = COUNT(*) THEN 'success'
          WHEN SUM(CASE WHEN sync_status = 'failed' THEN 1 ELSE 0 END) > 0 THEN 'failed'
          ELSE 'pending'
        END AS sync_status,
        MAX(sync_file_name) AS sync_file_name,
        MAX(synced_at) AS synced_at,
        MAX(sync_message) AS sync_message,
        MAX(erp_account_key) AS erp_account_key,
        MAX(erp_account_name) AS erp_account_name
      FROM inventory_check_records`;
    const params: SQLite.SQLiteBindValue[] = [];

    const conditions: string[] = [];
    if (warehouseId) {
      conditions.push('warehouse_id = ?');
      params.push(warehouseId);
    }
    if (erpAccountKey) {
      conditions.push('erp_account_key = ?');
      params.push(erpAccountKey);
    }
    if (conditions.length > 0) {
      sql += ` WHERE ${conditions.join(' AND ')}`;
    }

    sql += `
      GROUP BY check_no, warehouse_id
      ORDER BY MAX(created_at) DESC, check_no DESC`;

    const rows = await runDatabaseReadWithRetry('getInventoryCheckDocumentSummaries', () =>
      getDb().getAllAsync<InventoryCheckDocumentSummary>(sql, params)
    );

    return rows.map((row) => ({
      check_no: row.check_no,
      warehouse_id: row.warehouse_id,
      warehouse_name: row.warehouse_name,
      check_date: row.check_date,
      created_at: row.created_at,
      record_count: Number(row.record_count || 0),
      model_count: Number(row.model_count || 0),
      total_quantity: Number(row.total_quantity || 0),
      whole_count: Number(row.whole_count || 0),
      partial_count: Number(row.partial_count || 0),
      sync_status: normalizeDocumentSyncStatus(row.sync_status),
      sync_file_name: row.sync_file_name || undefined,
      synced_at: row.synced_at || undefined,
      sync_message: row.sync_message || undefined,
      erp_account_key: row.erp_account_key || undefined,
      erp_account_name: row.erp_account_name || undefined,
    }));
  } catch (error) {
    logger.error('[getInventoryCheckDocumentSummaries] 获取盘点单列表失败:', error);
    throw error;
  }
};

export const getInventoryCheckRecordsByNo = async (
  checkNo: string,
  warehouseId?: string
): Promise<InventoryCheckRecord[]> => {
  try {
    const trimmedCheckNo = checkNo.trim();
    if (!trimmedCheckNo) {
      return [];
    }

    let sql = `SELECT
      c.id,
      c.check_no,
      c.warehouse_id,
      c.warehouse_name,
      c.inventory_code,
      c.scan_model,
      c.batch,
      c.quantity,
      c.check_type,
      c.actual_quantity,
      c.check_date,
      c.notes,
      c.created_at,
      c.scanned_at,
      c.package,
      c.version,
      c.productionDate,
      c.traceNo,
      c.sourceNo,
      c.package_key,
      c.customFields,
      c.rule_id,
      c.rule_name,
      c.sync_status,
      c.sync_file_name,
      c.synced_at,
      c.sync_message,
      c.erp_account_key,
      c.erp_account_name,
      c.erp_quantity
    FROM inventory_check_records c
    WHERE c.check_no = ?`;
    const params: SQLite.SQLiteBindValue[] = [trimmedCheckNo];

    if (warehouseId) {
      sql += ' AND c.warehouse_id = ?';
      params.push(warehouseId);
    }

    sql += ' ORDER BY c.created_at DESC, c.id DESC';

    const rows = await runDatabaseReadWithRetry('getInventoryCheckRecordsByNo', () =>
      getDb().getAllAsync<InventoryCheckRecordRow>(sql, params)
    );

    return rows.map((row) => ({
      ...row,
      customFields: safeJsonParseNullable<Record<string, string>>(row.customFields, 'database.safeJsonParseNullable') ?? undefined,
    }));
  } catch (error) {
    logger.error('[getInventoryCheckRecordsByNo] 获取盘点单明细失败:', error);
    throw error;
  }
};

/**
 * 返回已经写入正式盘点表的草稿记录 ID。
 *
 * 盘点保存成功但 AsyncStorage 草稿清理失败时，首页不能继续把这些记录
 * 显示成“盘点暂存”。按 ID 批量核对也能保持保存操作的幂等性。
 */
export const getExistingInventoryCheckRecordIds = async (
  recordIds: string[]
): Promise<Set<string>> => {
  const normalizedIds = Array.from(
    new Set(recordIds.map((id) => id.trim()).filter(Boolean))
  );
  if (normalizedIds.length === 0) {
    return new Set();
  }

  if (!db) {
    await initDatabase();
  }

  const database = getDb();
  const existingIds = new Set<string>();
  const chunkSize = 400;
  for (let offset = 0; offset < normalizedIds.length; offset += chunkSize) {
    const chunk = normalizedIds.slice(offset, offset + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = await runDatabaseReadWithRetry(
      'getExistingInventoryCheckRecordIds',
      () =>
        database.getAllAsync<{ id: string }>(
          `SELECT id FROM inventory_check_records WHERE id IN (${placeholders})`,
          chunk
        )
    );
    rows.forEach((row) => {
      const id = String(row.id || '').trim();
      if (id) {
        existingIds.add(id);
      }
    });
  }

  return existingIds;
};

type InventoryCheckRecordInsert = Omit<InventoryCheckRecord, 'id' | 'created_at'> & {
  id?: string;
  internalLabelQr?: string;
};

type ExistingInventoryCheckRecordIdentity = {
  id: string;
  check_no: string;
  warehouse_id: string;
  inventory_code?: string | null;
  scan_model: string;
  version?: string | null;
  quantity?: number | null;
  check_type: string;
  actual_quantity?: number | null;
  traceNo?: string | null;
  package_key?: string | null;
  erp_account_key?: string | null;
  erp_quantity?: number | null;
  batch?: string | null;
  productionDate?: string | null;
};

const isEquivalentInventoryCheckRecord = (
  existing: ExistingInventoryCheckRecordIdentity,
  record: InventoryCheckRecordInsert
): boolean =>
  normalizeComparableText(existing.warehouse_id) === normalizeComparableText(record.warehouse_id) &&
  normalizeComparableText(existing.batch) === normalizeComparableText(record.batch) &&
  normalizeComparableText(existing.productionDate) === normalizeComparableText(record.productionDate) &&
  normalizeComparableText(existing.inventory_code).toLocaleLowerCase() ===
    normalizeComparableText(record.inventory_code).toLocaleLowerCase() &&
  normalizeComparableText(existing.scan_model).toLocaleLowerCase() ===
    normalizeComparableText(record.scan_model).toLocaleLowerCase() &&
  normalizeComparableText(existing.version).toLocaleLowerCase() ===
    normalizeComparableText(record.version).toLocaleLowerCase() &&
  Number(existing.quantity) === Number(record.quantity) &&
  normalizeComparableText(existing.check_type) === normalizeComparableText(record.check_type) &&
  Number(existing.actual_quantity ?? existing.quantity) === Number(record.actual_quantity ?? record.quantity) &&
  normalizeComparableText(existing.package_key) === normalizeComparableText(record.package_key) &&
  normalizeComparableText(existing.traceNo) === normalizeComparableText(record.traceNo) &&
  normalizeComparableText(existing.erp_account_key) ===
    normalizeComparableText(record.erp_account_key) &&
  (existing.erp_quantity ?? null) === (record.erp_quantity ?? null);

export type InventoryCheckBatchSaveResult = {
  ids: string[];
  checkNo: string;
  reusedExisting: boolean;
};

const insertInventoryCheckRecord = async (
  database: SQLite.SQLiteDatabase,
  record: InventoryCheckRecordInsert,
  options?: {
    id?: string;
    createdAt?: string;
  }
): Promise<string> => {
  const id = options?.id || record.id || generateId();
  const createdAt = options?.createdAt || getISODateTime();
  const quantity = parseQuantity(record.quantity, { min: 1 });
  const actualQuantity =
    record.actual_quantity !== null && record.actual_quantity !== undefined
      ? parseQuantity(record.actual_quantity, { min: 0 })
      : null;

  if (quantity === null) {
    throw new Error('盘点数量无效，必须为大于 0 的整数');
  }

  if (
    record.actual_quantity !== null &&
    record.actual_quantity !== undefined &&
    actualQuantity === null
  ) {
    throw new Error('实际盘点数量无效，必须为不小于 0 的整数');
  }

  if (record.package_key) {
    if (isInternalLabelPackageKey(record.package_key)) {
      const { label } = await requireInternalLabelWithDatabase(database, record.internalLabelQr || '');
      if (record.package_key !== internalLabelPackageKey(label.packageId) ||
          record.inventory_code?.trim().toUpperCase() !== label.inventoryCode.toUpperCase() || quantity !== label.quantity) {
        throw new Error('盘点记录和当前内部标签不一致，请重新扫描');
      }
    }
    await assertPackageIsNotSplitWithDatabase(database, record.package_key);
    const duplicate = await database.getFirstAsync(
      `SELECT id FROM inventory_check_records WHERE (${packageIdentitySql('package_key')}) = ? AND check_no = ? AND warehouse_id = ? LIMIT 1`,
      [getPackageMatchKey(record.package_key), record.check_no, record.warehouse_id]);
    if (duplicate) throw new Error('本盘点单已扫过此包装');
  }
  await database.runAsync(
    `INSERT INTO inventory_check_records (
      id, check_no, warehouse_id, warehouse_name, inventory_code, scan_model, batch,
      quantity, check_type, actual_quantity, check_date, notes, created_at, package,
      version, productionDate, traceNo, sourceNo, package_key, customFields, rule_id, rule_name, sync_status,
      sync_file_name, synced_at, sync_message, erp_account_key, erp_account_name, erp_quantity, scanned_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      record.check_no,
      record.warehouse_id,
      record.warehouse_name,
      record.inventory_code,
      record.scan_model,
      record.batch,
      quantity,
      record.check_type,
      actualQuantity,
      record.check_date,
      record.notes || null,
      createdAt,
      record.package || null,
      record.version || null,
      record.productionDate || null,
      record.traceNo || null,
      record.sourceNo || null,
      record.package_key || null,
      record.customFields ? JSON.stringify(record.customFields) : null,
      record.rule_id || null,
      record.rule_name || null,
      record.sync_status || 'pending',
      record.sync_file_name || null,
      record.synced_at || null,
      record.sync_message || null,
      record.erp_account_key || null,
      record.erp_account_name || null,
      record.erp_quantity ?? null,
      record.scanned_at || null,
    ]
  );

  await database.runAsync(
    `INSERT INTO inventory_check_documents (check_no, warehouse_id, archive_id) VALUES (?, ?, ?)
     ON CONFLICT(check_no, warehouse_id) DO UPDATE SET archive_revision = archive_revision + 1`,
    [record.check_no, record.warehouse_id, generateId()],
  );
  return id;
};

// 添加盘点记录
export const addInventoryCheckRecord = async (
  record: InventoryCheckRecordInsert
): Promise<string> => {
  try {
    const database = getDb();
    let id = '';
    await runExclusiveWriteTransaction(database, 'addInventoryCheckRecord', async (transactionDatabase) => {
      id = await insertInventoryCheckRecord(transactionDatabase, record);
    });
    return id;
  } catch (error) {
    logger.error('添加盘点记录失败:', error);
    throw error;
  }
};

export const addInventoryCheckRecordsBatch = async (
  records: InventoryCheckRecordInsert[]
): Promise<InventoryCheckBatchSaveResult> => {
  if (records.length === 0) {
    return { ids: [], checkNo: '', reusedExisting: false };
  }

  try {
    const database = getDb();
    return await runExclusiveWriteTransaction(database, 'addInventoryCheckRecordsBatch', async (transactionDatabase) => {
      const ids: string[] = [];
      assertUniqueTraceNosInBatch(records, '盘点记录');

      const existingRecords: ExistingInventoryCheckRecordIdentity[] = [];
      const recordsToInsert: InventoryCheckRecordInsert[] = [];
      for (const record of records) {
        const stableId = record.id?.trim();
        const existing = stableId
          ? await transactionDatabase.getFirstAsync<ExistingInventoryCheckRecordIdentity>(
              `SELECT id, check_no, warehouse_id, inventory_code, scan_model, version, quantity,
                      check_type, actual_quantity, traceNo, package_key, erp_account_key, erp_quantity, batch, productionDate
               FROM inventory_check_records
               WHERE id = ?
               LIMIT 1`,
              [stableId]
            )
          : null;

        if (!existing) {
          recordsToInsert.push(record);
          continue;
        }
        if (!isEquivalentInventoryCheckRecord(existing, record)) {
          throw new Error('检测到相同记录标识对应不同盘点内容，请清空草稿后重新扫描');
        }
        existingRecords.push(existing);
        ids.push(existing.id);
      }

      if (existingRecords.length > 0 && recordsToInsert.length > 0) {
        throw new Error('检测到盘点草稿仅有部分记录已保存，请勿继续提交并检查盘点记录');
      }
      if (existingRecords.length === records.length) {
        const existingCheckNos = new Set(
          existingRecords.map((record) => record.check_no.trim()).filter(Boolean)
        );
        if (existingCheckNos.size !== 1) {
          throw new Error('盘点草稿记录已分散到多个盘点单，请清空草稿并检查盘点记录');
        }
        return { ids, checkNo: Array.from(existingCheckNos)[0], reusedExisting: true };
      }

      for (const record of recordsToInsert) {
        ids.push(await insertInventoryCheckRecord(transactionDatabase, record));
      }
      return { ids, checkNo: records[0].check_no.trim(), reusedExisting: false };
    });
  } catch (error) {
    logger.error('批量添加盘点记录失败:', error);
    throw error;
  }
};

export const updateInventoryCheckDocumentSyncStatus = async (
  checkNo: string,
  warehouseId: string,
  status: DocumentSyncStatus,
  fileName?: string,
  message?: string,
  expectedIds?: readonly string[],
): Promise<void> => {
  const trimmedCheckNo = checkNo.trim();
  const trimmedWarehouseId = warehouseId.trim();
  if (!trimmedCheckNo || !trimmedWarehouseId) {
    return;
  }

  try {
    const database = getDb();
    await runExclusiveWriteTransaction(database, 'updateInventoryCheckDocumentSyncStatus', async (transactionDatabase) => {
      await writeDocumentSyncStatus(transactionDatabase,
        { check_no: trimmedCheckNo, warehouse_id: trimmedWarehouseId },
        status, fileName, message, expectedIds,
      );
    });
  } catch (error) {
    logger.error('[updateInventoryCheckDocumentSyncStatus] 更新盘点单同步状态失败:', error);
    throw error;
  }
};

// 删除盘点记录
export const deleteInventoryCheckRecord = async (id: string): Promise<void> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[deleteInventoryCheckRecord] 无效的 id:', id);
      return;
    }

    const database = getDb();
    await runExclusiveWriteTransaction(database, 'deleteInventoryCheckRecord', async (transactionDatabase) => {
      const scope = await transactionDatabase.getFirstAsync<InventorySyncScope>(
        'SELECT check_no, warehouse_id FROM inventory_check_records WHERE id = ?', [id.trim()],
      );
      if (!scope) return;
      await transactionDatabase.runAsync('DELETE FROM inventory_check_records WHERE id = ?', [id.trim()]);
      await transactionDatabase.runAsync(
        'UPDATE inventory_check_documents SET archive_revision = archive_revision + 1 WHERE check_no = ? AND warehouse_id = ?',
        [scope.check_no, scope.warehouse_id],
      );
      await writeDocumentSyncStatus(transactionDatabase, scope, 'details-changed');
    });
  } catch (error) {
    logger.error('[deleteInventoryCheckRecord] 删除盘点记录失败:', error);
    throw error;
  }
};

export const deleteInventoryCheckDocument = async (
  checkNo: string,
  warehouseId: string
): Promise<void> => {
  try {
    const trimmedCheckNo = checkNo.trim();
    const trimmedWarehouseId = warehouseId.trim();

    if (!trimmedCheckNo || !trimmedWarehouseId) {
      logger.warn('[deleteInventoryCheckDocument] 无效的盘点单参数:', { checkNo, warehouseId });
      return;
    }

    const database = getDb();
    await runExclusiveWriteTransaction(database, 'deleteInventoryCheckDocument', async (transactionDatabase) => {
      const result = await transactionDatabase.runAsync(
        'DELETE FROM inventory_check_records WHERE check_no = ? AND warehouse_id = ?',
        [trimmedCheckNo, trimmedWarehouseId]
      );
      if (result.changes) {
        await transactionDatabase.runAsync(
          'UPDATE inventory_check_documents SET archive_revision = archive_revision + 1 WHERE check_no = ? AND warehouse_id = ?',
          [trimmedCheckNo, trimmedWarehouseId],
        );
      }
    });
  } catch (error) {
    logger.error('[deleteInventoryCheckDocument] 删除盘点单失败:', error);
    throw error;
  }
};

// ========== 二维码规则相关函数 ==========

type QRCodeRuleConfiguration = Pick<
  QRCodeRule,
  'name' | 'separator' | 'terminator' | 'fieldOrder' | 'matchConditions' | 'conditionMode' | 'fieldPrefixes' |
  'supplierId' | 'supplierName' | 'packagingFields'
>;

export const normalizeQRCodeRuleName = (name: string): string =>
  name.normalize('NFKC').trim().toLowerCase();

const assertUniqueQRCodeRuleName = async (
  database: SQLite.SQLiteDatabase,
  name: string,
  excludedRuleId?: string,
): Promise<void> => {
  const normalizedName = normalizeQRCodeRuleName(name);
  const rules = await database.getAllAsync<Pick<QRCodeRule, 'id' | 'name'>>(
    'SELECT id, name FROM qr_code_rules',
  );
  const duplicate = rules.find(rule =>
    rule.id !== excludedRuleId && normalizeQRCodeRuleName(rule.name) === normalizedName,
  );
  if (duplicate) {
    throw new Error(`解析规则名称“${name.trim()}”已存在，请使用不同名称`);
  }
};

const makeQRCodeRuleNamesUnique = (rules: QRCodeRule[]): {
  rules: QRCodeRule[];
  renamed: Array<{ from: string; to: string }>;
} => {
  const usedNames = new Set<string>();
  const renamed: Array<{ from: string; to: string }> = [];
  const normalizedRules = rules.map((rule) => {
    const baseName = rule.name.trim();
    let name = baseName;
    let suffix = 2;
    while (usedNames.has(normalizeQRCodeRuleName(name))) {
      name = `${baseName} (${suffix})`;
      suffix += 1;
    }
    usedNames.add(normalizeQRCodeRuleName(name));
    if (name !== rule.name) renamed.push({ from: rule.name, to: name });
    return { ...rule, name };
  });
  return { rules: normalizedRules, renamed };
};

const assertValidQRCodeRuleConfiguration = (
  rule: QRCodeRuleConfiguration,
): void => {
  if (!rule.name.trim()) {
    throw new Error('解析规则名称不能为空');
  }
  if (!rule.separator) {
    throw new Error(`解析规则“${rule.name}”的分隔符不能为空`);
  }
  assertValidRuleTerminator(rule.terminator);
  if (rule.supplierId !== undefined && typeof rule.supplierId !== 'string') {
    throw new Error(`解析规则“${rule.name}”的供应商关联无效`);
  }
  if (rule.supplierName !== undefined && typeof rule.supplierName !== 'string') {
    throw new Error(`解析规则“${rule.name}”的供应商名称必须为文本`);
  }
  if (rule.conditionMode !== undefined && !isRuleConditionMode(rule.conditionMode)) {
    throw new Error(`解析规则“${rule.name}”的识别条件逻辑无效`);
  }
  if (rule.matchConditions !== undefined && !Array.isArray(rule.matchConditions)) {
    throw new Error(`解析规则“${rule.name}”的识别条件配置无效`);
  }
  if (!Array.isArray(rule.fieldOrder) || rule.fieldOrder.length < 2) {
    throw new Error(`解析规则“${rule.name}”至少需要配置 2 个字段`);
  }

  const seenFields = new Set<string>();
  rule.fieldOrder.forEach((fieldName, index) => {
    const normalizedFieldName = String(fieldName || '').trim();
    const isStandardField = AVAILABLE_FIELDS.includes(normalizedFieldName);
    if (!isStandardField && !isIgnoredRuleField(normalizedFieldName)) {
      throw new Error(`解析规则“${rule.name}”第 ${index + 1} 段字段无效`);
    }
    if (seenFields.has(normalizedFieldName)) {
      throw new Error(`解析规则“${rule.name}”重复使用了字段：${normalizedFieldName}`);
    }
    seenFields.add(normalizedFieldName);
  });

  if (rule.packagingFields !== undefined && (!Array.isArray(rule.packagingFields) ||
      new Set(rule.packagingFields).size !== rule.packagingFields.length ||
      rule.packagingFields.some(field => !seenFields.has(field) || !AVAILABLE_FIELDS.includes(field) || field === 'traceNo'))) {
    throw new Error(`解析规则“${rule.name}”的包装识别字段无效，请重新选择`);
  }

  (rule.matchConditions || []).forEach((condition, index) => {
    if (!condition || typeof condition.keyword !== 'string') {
      throw new Error(`解析规则“${rule.name}”第 ${index + 1} 个识别条件配置无效`);
    }
    if (
      !Number.isInteger(condition.fieldIndex) ||
      condition.fieldIndex < 0 ||
      condition.fieldIndex >= rule.fieldOrder.length
    ) {
      throw new Error(`解析规则“${rule.name}”第 ${index + 1} 个识别条件位置无效`);
    }
    if (!condition.keyword.trim()) {
      throw new Error(`解析规则“${rule.name}”第 ${index + 1} 个识别条件不能为空`);
    }
    if (condition.operator !== undefined && !isConditionOperator(condition.operator)) {
      throw new Error(`解析规则“${rule.name}”第 ${index + 1} 个识别条件类型无效`);
    }
    if (condition.group !== undefined && !isRuleConditionGroup(condition.group)) {
      throw new Error(`解析规则“${rule.name}”第 ${index + 1} 个识别条件分组无效`);
    }
  });

  Object.keys(rule.fieldPrefixes || {}).forEach((fieldName) => {
    if (!seenFields.has(fieldName)) {
      throw new Error(`解析规则“${rule.name}”包含未选字段的前缀配置`);
    }
  });
};

type RuleFolderRow = {
  id: string; name: string; display_order?: number | null; created_at: string; updated_at: string;
};

const normalizeRuleFolderRecord = (row: RuleFolderRow): QRCodeRuleFolder => ({
  id: row.id, name: row.name, displayOrder: getRuleDisplayOrder(row.display_order),
  created_at: row.created_at, updated_at: row.updated_at,
});

const sortRuleFoldersForDisplay = (folders: QRCodeRuleFolder[]): QRCodeRuleFolder[] => folders.slice().sort((a, b) =>
  (getRuleDisplayOrder(a.displayOrder) ?? Number.MAX_SAFE_INTEGER) -
    (getRuleDisplayOrder(b.displayOrder) ?? Number.MAX_SAFE_INTEGER) ||
  a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

const normalizeRuleFolderName = (name: string): string => {
  if (typeof name !== 'string' || !name.trim()) throw new Error('请输入文件夹名称');
  const trimmed = name.trim();
  if (normalizeQRCodeRuleName(trimmed) === '未分组') throw new Error('“未分组”是保留名称，请选择其他文件夹名称');
  if (Array.from(trimmed).length > 60) throw new Error('文件夹名称不能超过60个字符');
  if (Array.from(trimmed).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw new Error('文件夹名称不能包含控制字符');
  }
  return trimmed;
};

const assertUniqueRuleFolderName = (folders: readonly QRCodeRuleFolder[], name: string, excludedId?: string): void => {
  if (folders.some(folder => folder.id !== excludedId && normalizeQRCodeRuleName(folder.name) === normalizeQRCodeRuleName(name))) {
    throw new Error(`文件夹“${name}”已存在，请使用不同名称`);
  }
};

const resolveRuleFolderWithDatabase = async (
  database: SQLite.SQLiteDatabase, folderId: string | null | undefined,
): Promise<string | null> => {
  if (folderId != null && typeof folderId !== 'string') throw new Error('文件夹归属无效，请重新选择');
  const id = folderId?.trim() || null;
  if (id && !await database.getFirstAsync('SELECT id FROM qr_rule_folders WHERE id = ? LIMIT 1', [id])) {
    throw new Error('文件夹不存在或已被删除，请重新选择');
  }
  return id;
};

const writeRuleFolders = async <T,>(context: string, task: (database: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> => {
  try {
    return await runExclusiveWriteTransaction(getDb(), context, task);
  } catch (error) {
    logger.error(`[${context}] 规则文件夹操作失败:`, error);
    throw error;
  }
};

export const getAllRuleFolders = async (): Promise<QRCodeRuleFolder[]> => {
  try {
    const rows = await runDatabaseReadWithRetry('getAllRuleFolders', () =>
      getDb().getAllAsync<RuleFolderRow>('SELECT * FROM qr_rule_folders'));
    return sortRuleFoldersForDisplay(rows.map(normalizeRuleFolderRecord));
  } catch (error) {
    logger.error('读取规则文件夹失败:', error);
    throw error;
  }
};

export const addRuleFolder = async (name: string): Promise<string> => {
  const normalizedName = normalizeRuleFolderName(name);
  return writeRuleFolders('addRuleFolder', async database => {
    const rows = await database.getAllAsync<RuleFolderRow>('SELECT * FROM qr_rule_folders');
    const folders = sortRuleFoldersForDisplay(rows.map(normalizeRuleFolderRecord));
    assertUniqueRuleFolderName(folders, normalizedName);
    const id = generateId();
    const now = getISODateTime();
    await database.runAsync(
      'INSERT INTO qr_rule_folders (id, name, display_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [id, normalizedName, (Math.max(0, ...folders.map(folder => folder.displayOrder ?? 0))) + 1, now, now]);
    return id;
  });
};

export const renameRuleFolder = async (id: string, name: string): Promise<void> => {
  const normalizedName = normalizeRuleFolderName(name);
  return writeRuleFolders('renameRuleFolder', async database => {
    const rows = await database.getAllAsync<RuleFolderRow>('SELECT * FROM qr_rule_folders');
    const folders = rows.map(normalizeRuleFolderRecord);
    if (!folders.some(folder => folder.id === id)) throw new Error('文件夹不存在或已被删除');
    assertUniqueRuleFolderName(folders, normalizedName, id);
    await database.runAsync('UPDATE qr_rule_folders SET name = ?, updated_at = ? WHERE id = ?', [normalizedName, getISODateTime(), id]);
  });
};

export const deleteRuleFolder = async (id: string): Promise<void> => writeRuleFolders('deleteRuleFolder', async database => {
  await resolveRuleFolderWithDatabase(database, id);
  if (!id.trim()) throw new Error('请选择要解散的文件夹');
  // Unfile rules atomically; never delete or modify their parsing/supplier configuration.
  await database.runAsync('UPDATE qr_code_rules SET folder_id = ? WHERE folder_id = ?', [null, id.trim()]);
  await database.runAsync('DELETE FROM qr_rule_folders WHERE id = ?', [id.trim()]);
});

export const moveRulesToFolder = async (ids: string[], folderId: string | null): Promise<void> => {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim()) ||
      new Set(ids).size !== ids.length) throw new Error('请选择有效且不重复的解析规则');
  return writeRuleFolders('moveRulesToFolder', async database => {
    const targetId = await resolveRuleFolderWithDatabase(database, folderId);
    const rows = await database.getAllAsync<{ id: string }>('SELECT id FROM qr_code_rules');
    const currentIds = new Set(rows.map(row => row.id));
    if (ids.some(id => !currentIds.has(id))) throw new Error('规则列表已变化，请重新选择');
    for (const id of ids) await database.runAsync('UPDATE qr_code_rules SET folder_id = ? WHERE id = ?', [targetId, id]);
  });
};

export const setRuleFoldersDisplayOrder = async (orderedIds: string[]): Promise<void> => {
  const ids = orderedIds.slice();
  return writeRuleFolders('setRuleFoldersDisplayOrder', async database => {
    const rows = await database.getAllAsync<{ id: string }>('SELECT id FROM qr_rule_folders');
    const currentIds = new Set(rows.map(row => row.id));
    if (new Set(ids).size !== ids.length || ids.length !== currentIds.size || ids.some(id => !currentIds.has(id))) {
      throw new Error('文件夹列表已变化，请取消排序后重新调整');
    }
    for (let index = 0; index < ids.length; index++) {
      await database.runAsync('UPDATE qr_rule_folders SET display_order = ? WHERE id = ?', [index + 1, ids[index]]);
    }
  });
};

// 获取所有规则
export const getAllRules = async (): Promise<QRCodeRule[]> => {
  try {
    const results = await runDatabaseReadWithRetry('getAllRules', () =>
      getDb().getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules')
    );

    return sortRulesForDisplay(results.map(normalizeRuleRecord));
  } catch (error) {
    logger.error('获取规则列表失败:', error);
    throw error;
  }
};

// 获取启用的规则
export const getActiveRules = async (): Promise<QRCodeRule[]> => {
  try {
    const rules = await getAllRules();
    return rules.filter((r) => r.isActive);
  } catch (error) {
    logger.error('获取启用规则失败:', error);
    throw error;
  }
};

// 保存规则列表的手工展示顺序（只影响列表展示，不参与扫码匹配与冲突判断）。
export const setRulesDisplayOrder = async (orderedIds: string[]): Promise<void> => {
  const ids = orderedIds.slice();
  try {
    const database = getDb();
    await runExclusiveWriteTransaction(database, 'setRulesDisplayOrder', async (transactionDatabase) => {
      const currentRules = await transactionDatabase.getAllAsync<{ id: string }>('SELECT id FROM qr_code_rules');
      const currentIds = new Set(currentRules.map(rule => rule.id));
      if (new Set(ids).size !== ids.length || ids.length !== currentIds.size ||
          ids.some(id => !currentIds.has(id))) {
        throw new Error('规则列表已变化，请取消排序后重新调整');
      }
      for (let index = 0; index < ids.length; index++) {
        await transactionDatabase.runAsync(
          'UPDATE qr_code_rules SET display_order = ? WHERE id = ?',
          [index + 1, ids[index]]
        );
      }
    });
  } catch (error) {
    logger.error('保存规则排序失败:', error);
    throw error;
  }
};

// 添加规则
const resolveRuleSupplierWithDatabase = async (
  database: SQLite.SQLiteDatabase,
  rule: Pick<QRCodeRule, 'supplierId' | 'supplierName'>
): Promise<Pick<QRCodeRule, 'supplierId' | 'supplierName'>> => {
  if (rule.supplierId !== undefined && typeof rule.supplierId !== 'string') {
    throw new Error('供应商关联无效，请重新选择供应商');
  }
  const supplierId = rule.supplierId?.trim() || '';
  if (!supplierId) return { supplierId: '', supplierName: rule.supplierName?.trim() || '' };
  const supplier = await database.getFirstAsync<{ id: string; name: string }>(
    'SELECT id, name FROM inventory_suppliers WHERE id = ? LIMIT 1', [supplierId]
  );
  if (!supplier) throw new Error('关联的供应商不存在，请重新选择供应商');
  return { supplierId: supplier.id, supplierName: supplier.name };
};

export const addRule = async (
  rule: Omit<QRCodeRule, 'id' | 'created_at' | 'updated_at'>
): Promise<string> => {
  try {
    rule = migrateLegacyRuleFields({ ...rule, name: rule.name.trim() });
    const database = getDb();
    const id = generateId();
    const isoDateTime = getISODateTime();

    await runExclusiveWriteTransaction(database, 'addRule', async (transactionDatabase) => {
      assertValidQRCodeRuleConfiguration(rule);
      await assertUniqueQRCodeRuleName(transactionDatabase, rule.name);
      const supplier = await resolveRuleSupplierWithDatabase(transactionDatabase, rule);
      const folderId = await resolveRuleFolderWithDatabase(transactionDatabase, rule.folderId);
      const currentRows = await transactionDatabase.getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules');
      const currentRules = sortRulesForDisplay(currentRows.map(normalizeRuleRecord));
      // 新建规则置顶，保留旧列表的相对顺序；只调整展示序号，不修改识别优先级或更新时间。
      for (let index = 0; index < currentRules.length; index++) {
        await transactionDatabase.runAsync(
          'UPDATE qr_code_rules SET display_order = ? WHERE id = ?',
          [index + 2, currentRules[index].id]
        );
      }
      await transactionDatabase.runAsync(
        `INSERT INTO qr_code_rules (
          id, name, description, separator, field_order, custom_field_ids, is_active,
          supplier_name, match_conditions, field_prefixes, terminator, created_at, updated_at, condition_mode, supplier_id, display_order, packaging_fields, folder_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          rule.name,
          rule.description || null,
          rule.separator,
          JSON.stringify(rule.fieldOrder),
          rule.customFieldIds ? JSON.stringify(rule.customFieldIds) : null,
          rule.isActive ? 1 : 0,
          supplier.supplierName || null,
          rule.matchConditions ? JSON.stringify(rule.matchConditions) : null,
          rule.fieldPrefixes ? JSON.stringify(rule.fieldPrefixes) : null,
          rule.terminator || '',
          isoDateTime,
          isoDateTime,
          rule.conditionMode ?? 'all',
          supplier.supplierId || null,
          1,
          rule.packagingFields?.length ? JSON.stringify(rule.packagingFields) : null,
          folderId,
        ]
      );
    });

    return id;
  } catch (error) {
    logger.error('添加规则失败:', error);
    throw error;
  }
};

const QR_RULE_UPDATE_COLUMN_MAP: Partial<Record<keyof QRCodeRule, string>> = {
  name: 'name',
  description: 'description',
  separator: 'separator',
  terminator: 'terminator',
};

// 更新规则
export const updateRule = async (id: string, updates: Partial<QRCodeRule>): Promise<void> => {
  try {
    if (updates.name !== undefined) updates = { ...updates, name: updates.name.trim() };
    if (updates.fieldOrder) updates = migrateLegacyRuleFields({ ...updates, fieldOrder: updates.fieldOrder });
    const trimmedId = id.trim();
    if (!trimmedId) {
      throw new Error('解析规则 ID 不能为空');
    }
    const database = getDb();
    const updateFields: string[] = [];
    const values: SQLite.SQLiteBindValue[] = [];

    Object.entries(updates).forEach(([key, value]) => {
      if (value === undefined) {
        return;
      }

      if (key === 'isActive') {
        updateFields.push('is_active = ?');
        values.push(value ? 1 : 0);
      } else if (key === 'fieldOrder') {
        updateFields.push('field_order = ?');
        values.push(JSON.stringify(value));
      } else if (key === 'customFieldIds') {
        updateFields.push('custom_field_ids = ?');
        values.push(JSON.stringify(value));
      } else if (key === 'matchConditions') {
        updateFields.push('match_conditions = ?');
        values.push(JSON.stringify(value));
      } else if (key === 'conditionMode') {
        if (!isRuleConditionMode(value)) throw new Error('识别条件逻辑无效');
        updateFields.push('condition_mode = ?');
        values.push(value);
      } else if (key === 'packagingFields') {
        updateFields.push('packaging_fields = ?');
        values.push(Array.isArray(value) && !value.length ? null : JSON.stringify(value));
      } else if (key === 'fieldPrefixes') {
        updateFields.push('field_prefixes = ?');
        values.push(JSON.stringify(value));
      } else if (key === 'supplierName') {
        if (typeof value !== 'string') throw new Error('供应商名称必须为文本');
      } else if (key === 'supplierId') {
        if (typeof value !== 'string') throw new Error('供应商关联无效，请重新选择供应商');
      } else if (key === 'folderId') {
        if (typeof value !== 'string') throw new Error('文件夹归属无效，请重新选择');
      } else if (key === 'id' || key === 'created_at' || key === 'updated_at') {
        return;
      } else {
        const column = QR_RULE_UPDATE_COLUMN_MAP[key as keyof QRCodeRule];
        if (!column) {
          logger.warn('[updateRule] 忽略不支持更新的字段:', key);
          return;
        }
        if (typeof value !== 'string') throw new Error(`解析规则字段 ${key} 必须为文本`);
        updateFields.push(`${column} = ?`);
        values.push(value);
      }
    });

    const hasSupplierUpdate = Object.prototype.hasOwnProperty.call(updates, 'supplierId') ||
      Object.prototype.hasOwnProperty.call(updates, 'supplierName');
    const hasFolderUpdate = updates.folderId !== undefined;
    if (updateFields.length > 0 || hasSupplierUpdate || hasFolderUpdate) {
      await runExclusiveWriteTransaction(database, 'updateRule', async (transactionDatabase) => {
        const fields = [...updateFields];
        const bindings = [...values];
        const rawRule = await transactionDatabase.getFirstAsync<RuleRecordRow>(
          'SELECT * FROM qr_code_rules WHERE id = ? LIMIT 1',
          [trimmedId]
        );
        if (!rawRule) {
          throw new Error('解析规则不存在或已被删除');
        }
        const currentRule = normalizeRuleRecord(rawRule);
        const mergedRule: QRCodeRule = { ...currentRule, ...updates, id: currentRule.id };
        if (hasFolderUpdate) {
          const folderId = await resolveRuleFolderWithDatabase(transactionDatabase, updates.folderId);
          fields.push('folder_id = ?');
          bindings.push(folderId);
        }
        if (hasSupplierUpdate) {
          // Clearing an explicit association also clears its old name snapshot unless supplied anew.
          if (Object.prototype.hasOwnProperty.call(updates, 'supplierId') && !updates.supplierId &&
              updates.supplierName === undefined) mergedRule.supplierName = '';
          const supplier = await resolveRuleSupplierWithDatabase(transactionDatabase, mergedRule);
          fields.push('supplier_id = ?', 'supplier_name = ?');
          bindings.push(supplier.supplierId || null, supplier.supplierName || null);
        }
        assertValidQRCodeRuleConfiguration(mergedRule);
        await assertUniqueQRCodeRuleName(transactionDatabase, mergedRule.name, currentRule.id);
        fields.push('updated_at = ?');
        bindings.push(getISODateTime(), trimmedId);
        const result = await transactionDatabase.runAsync(
          `UPDATE qr_code_rules SET ${fields.join(', ')} WHERE id = ?`,
          bindings
        );
        if (result.changes !== 1) throw new Error('解析规则保存失败，请重新加载后重试');
      });
    }
  } catch (error) {
    logger.error('更新规则失败:', error);
    throw error;
  }
};

// 删除规则
export const deleteRule = async (id: string): Promise<void> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[deleteRule] 无效的 id:', id);
      return;
    }

    const database = getDb();
    await runExclusiveWriteTransaction(database, 'deleteRule', async (transactionDatabase) => {
      await transactionDatabase.runAsync('DELETE FROM qr_code_rules WHERE id = ?', [id.trim()]);
    });
  } catch (error) {
    logger.error('[deleteRule] 删除规则失败:', error);
    throw error;
  }
};

// 根据ID获取规则
export const getRuleById = async (id: string): Promise<QRCodeRule | null> => {
  try {
    // 参数验证
    if (!id || typeof id !== 'string' || id.trim() === '') {
      logger.warn('[getRuleById] 无效的 id:', id);
      return null;
    }

    const result = await runDatabaseReadWithRetry('getRuleById', () =>
      getDb().getFirstAsync<RuleRecordRow>('SELECT * FROM qr_code_rules WHERE id = ?', [id.trim()])
    );

    if (!result) return null;

    return normalizeRuleRecord(result);
  } catch (error) {
    logger.error('获取规则失败:', error);
    throw error;
  }
};

// ========== 二维码解析相关函数（逻辑部分，不涉及存储） ==========

const splitByBracketPair = (
  str: string,
  leftBracket: string,
  rightBracket: string
): string[] => {
  let s = str.trim();
  if (s.startsWith(leftBracket)) s = s.slice(leftBracket.length);
  if (s.endsWith(rightBracket)) s = s.slice(0, -rightBracket.length);
  return s.split(rightBracket + leftBracket).map((p) => p.trim());
};

const getBracketPairFromSeparator = (
  separator: string
): { left: string; right: string } | null => {
  const characters = Array.from(separator);
  if (characters.length !== 2 || characters[0] === characters[1]) {
    return null;
  }

  return { left: characters[0], right: characters[1] };
};

const matchesBracketPair = (content: string, left: string, right: string): boolean => {
  const normalized = content.trim();
  return (
    normalized.startsWith(left) &&
    normalized.endsWith(right) &&
    normalized.includes(`${right}${left}`)
  );
};

const splitBySeparator = (content: string, separator: string): string[] => {
  if (!separator) {
    return [content.trim()];
  }

  return content.split(separator).map((part) => part.trim());
};

const isLikelyDateValue = (value: string): boolean => {
  const numbers = value.match(/\d+/g);
  if (!numbers || numbers.length < 3) {
    return false;
  }

  for (let index = 0; index <= numbers.length - 3; index += 1) {
    const yearText = numbers[index];
    const monthText = numbers[index + 1];
    const dayText = numbers[index + 2];

    if (!/^\d{4}$/.test(yearText)) {
      continue;
    }

    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);

    if (year >= 1900 && year <= 2200 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return true;
    }
  }

  return false;
};

type QRCodeSplitRule = Pick<QRCodeRule, 'separator' | 'fieldOrder' | 'fieldPrefixes' | 'terminator'>;

const trimExtraEmptyRuleParts = (parts: string[], expectedCount: number): string[] => {
  let end = parts.length;
  while (end > expectedCount && parts[end - 1] === '') end -= 1;
  return end === parts.length ? parts : parts.slice(0, end);
};

const normalizeSplitPartsForRule = (parts: string[], rule: QRCodeSplitRule): string[] => {
  const fieldOrder = rule.fieldOrder || [];
  const expectedCount = fieldOrder.length;

  if (expectedCount === 0) {
    return joinRuleDateParts(parts, rule.separator);
  }

  // 有些二维码会把分隔符同时当作结束符，例如 "MODEL;LOT;QTY;"。
  // 只忽略末尾多出来的空段，中间空段仍保留原来的字段位置。
  const effectiveParts = trimExtraEmptyRuleParts(parts, expectedCount);

  if (effectiveParts.length <= expectedCount) {
    return effectiveParts;
  }

  // 优先保留旧规则正好匹配的段数。识别到完整日期后，邻段仍作为独立字段参与校验。
  const dateParts = joinRuleDateParts(parts, rule.separator);
  if (dateParts !== parts) {
    const dateAwareParts = trimExtraEmptyRuleParts(dateParts, expectedCount);
    if (dateAwareParts.length >= expectedCount) return dateAwareParts;
  }

  const buildParts = (fieldIndex: number, partIndex: number, normalized: string[]): string[] | null => {
    if (fieldIndex === expectedCount) {
      return partIndex === effectiveParts.length ? normalized : null;
    }

    const remainingFields = expectedCount - fieldIndex - 1;
    const remainingParts = effectiveParts.length - partIndex;
    if (remainingParts < remainingFields + 1) {
      return null;
    }

    const maxConsumeCount = remainingParts - remainingFields;
    const consumeCounts = Array.from({ length: maxConsumeCount }, (_, index) => index + 1);

    for (const consumeCount of consumeCounts) {
      const fieldName = fieldOrder[fieldIndex];
      const mergedValue = effectiveParts
        .slice(partIndex, partIndex + consumeCount)
        .join(rule.separator)
        .trim();

      // 只合并被自身分隔符拆开的日期，不能把完整日期和下一个字段拼在一起。
      if (
        consumeCount > 1 &&
        (!isLikelyDateValue(stripConfiguredFieldPrefix(mergedValue, rule.fieldPrefixes?.[fieldName])) ||
          effectiveParts.slice(partIndex, partIndex + consumeCount).some(isLikelyDateValue))
      ) {
        continue;
      }

      const result = buildParts(fieldIndex + 1, partIndex + consumeCount, [
        ...normalized,
        mergedValue,
      ]);
      if (result) {
        return result;
      }
    }

    return null;
  };

  return buildParts(0, 0, []) || effectiveParts;
};

export const splitContentByRule = (content: string, rule: QRCodeSplitRule): string[] => {
  // 结束符和分隔符相同时按字段数处理，保留规则要求的空字段。
  const terminator = rule.terminator === rule.separator ? undefined : rule.terminator;
  const normalizedContent = stripRuleTerminator(content, terminator).content.trim();
  const configuredBracketPair = getBracketPairFromSeparator(rule.separator);
  const parts =
    configuredBracketPair &&
    matchesBracketPair(normalizedContent, configuredBracketPair.left, configuredBracketPair.right)
      ? splitByBracketPair(
          normalizedContent,
          configuredBracketPair.left,
          configuredBracketPair.right
        )
      : splitBySeparator(normalizedContent, rule.separator);

  return normalizeSplitPartsForRule(parts, rule);
};

const getConfiguredFieldPrefixMatchLength = (value: string, prefix?: string): number | null => {
  const normalizedPrefix = prefix?.replace(/\s+/g, '').toLowerCase();
  if (!normalizedPrefix) {
    return null;
  }

  let consumedLength = 0;
  let normalizedHead = '';

  while (consumedLength < value.length && normalizedHead.length < normalizedPrefix.length) {
    const char = value[consumedLength];
    consumedLength += 1;

    if (!/\s/.test(char)) {
      normalizedHead += char.toLowerCase();
    }
  }

  return normalizedHead === normalizedPrefix ? consumedLength : null;
};

const doesConfiguredFieldPrefixMatch = (value: string, prefix?: string): boolean => {
  return getConfiguredFieldPrefixMatchLength(value, prefix) !== null;
};

export interface QRCodeRuleValueSpan {
  field: string;
  value: string;
  start: number;
  end: number;
}

/** Read-only offsets for editing a scanned label without rebuilding its formatting. */
export const getQRCodeRuleValueSpans = (content: string, originalRule: QRCodeRule): QRCodeRuleValueSpan[] => {
  const rule = migrateLegacyRuleFields(originalRule);
  if (!rule.separator || !rule.fieldOrder.length) {
    throw new Error('解析规则缺少分隔符或字段，无法定位标签内容。');
  }
  const terminator = rule.terminator === rule.separator ? undefined : rule.terminator;
  const stripped = stripRuleTerminator(content, terminator).content;
  let start = stripped.length - stripped.trimStart().length;
  let end = stripped.trimEnd().length;
  const normalizedContent = stripped.trim();
  const bracket = getBracketPairFromSeparator(rule.separator);
  let delimiter = rule.separator;
  if (bracket && matchesBracketPair(normalizedContent, bracket.left, bracket.right)) {
    start += bracket.left.length;
    end -= bracket.right.length;
    delimiter = bracket.right + bracket.left;
  }
  const tokens: { value: string; start: number; end: number }[] = [];
  let cursor = start;
  while (cursor <= end) {
    const next = content.indexOf(delimiter, cursor);
    const tokenEnd = next >= 0 && next < end ? next : end;
    tokens.push({ value: content.slice(cursor, tokenEnd).trim(), start: cursor, end: tokenEnd });
    if (tokenEnd === end) break;
    cursor = tokenEnd + delimiter.length;
  }
  // Bound an editing-only projection; ordinary scanning continues to use its existing parser.
  if (tokens.length > 256) throw new Error('二维码分段过多，无法安全修改数量。');
  const values = normalizeSplitPartsForRule(tokens.map(token => token.value), rule);
  if (values.length !== rule.fieldOrder.length) {
    throw new Error('二维码字段数量与解析规则不一致，无法安全修改数量。');
  }
  let requiredEmptyTail = 0;
  while (values[values.length - 1 - requiredEmptyTail] === '') requiredEmptyTail += 1;
  while (tokens[tokens.length - 1 - requiredEmptyTail]?.value === '') tokens.pop();
  // Find a unique projection of the parser's normalized date merges back to source offsets.
  const memo = new Map<string, { first: number[] | null; count: number }>();
  const locate = (fieldIndex: number, tokenIndex: number): { first: number[] | null; count: number } => {
    if (fieldIndex === values.length) return { first: [], count: tokenIndex === tokens.length ? 1 : 0 };
    const key = `${fieldIndex}:${tokenIndex}`;
    const cached = memo.get(key);
    if (cached) return cached;
    let first: number[] | null = null;
    let count = 0;
    const max = tokens.length - tokenIndex - (values.length - fieldIndex - 1);
    for (let consumed = 1; consumed <= max; consumed += 1) {
      if (tokens.slice(tokenIndex, tokenIndex + consumed).map(token => token.value).join(rule.separator).trim() !== values[fieldIndex]) continue;
      const tail = locate(fieldIndex + 1, tokenIndex + consumed);
      if (tail.count && tail.first) {
        first ??= [consumed, ...tail.first];
        count = Math.min(2, count + tail.count);
        if (count > 1) break;
      }
    }
    const result = { first, count };
    memo.set(key, result);
    return result;
  };
  const located = locate(0, 0);
  if (located.count !== 1 || !located.first) throw new Error('二维码字段位置无法唯一确定，无法安全修改数量。');
  let tokenIndex = 0;
  return rule.fieldOrder.map((field, index) => {
    const consumed = located.first![index];
    let valueStart = tokens[tokenIndex].start;
    let valueEnd = tokens[tokenIndex + consumed - 1].end;
    tokenIndex += consumed;
    let sourceValue = content.slice(valueStart, valueEnd);
    valueStart += sourceValue.length - sourceValue.trimStart().length;
    valueEnd = valueStart + sourceValue.trim().length;
    sourceValue = content.slice(valueStart, valueEnd);
    const prefixLength = getConfiguredFieldPrefixMatchLength(sourceValue, rule.fieldPrefixes?.[field]);
    if (prefixLength !== null) {
      valueStart += prefixLength;
      sourceValue = content.slice(valueStart, valueEnd);
      valueStart += sourceValue.length - sourceValue.trimStart().length;
      valueEnd = valueStart + sourceValue.trim().length;
    }
    return { field, value: stripConfiguredFieldPrefix(values[index], rule.fieldPrefixes?.[field]), start: valueStart, end: valueEnd };
  });
};

const getRulePrefixStats = (rule: QRCodeRule, parts: string[]) => {
  let configuredCount = 0;
  let matchedCount = 0;

  (rule.fieldOrder || []).forEach((fieldName, index) => {
    const prefix = rule.fieldPrefixes?.[fieldName];
    if (!prefix?.trim()) {
      return;
    }

    configuredCount += 1;

    if (index < parts.length && doesConfiguredFieldPrefixMatch(parts[index], prefix)) {
      matchedCount += 1;
    }
  });

  return { configuredCount, matchedCount };
};

// 编辑器和实时识别共用这段判断，保证诊断结果与实际扫码一致。
export const inspectQRCodeRule = (content: string, rule: QRCodeRule) => {
  rule = migrateLegacyRuleFields(rule);
  const parts = splitContentByRule(content, rule);
  const errors: string[] = [];
  if (!content.trim()) errors.push('样本内容为空');
  if (!rule.separator) errors.push('分隔符未设置');
  if (/^(?:https?|s?ftp):\/\//i.test(content.trimStart())) {
    errors.push('网址不作为物料二维码解析');
  }
  if (rule.fieldOrder.length < 2) errors.push('至少需要配置2段字段');
  if (parts.length !== rule.fieldOrder.length) {
    errors.push(`需要${rule.fieldOrder.length}段，实际${parts.length}段`);
  }
  rule.fieldOrder.forEach((field, index) => {
    const prefix = rule.fieldPrefixes?.[field];
    if (prefix?.trim() && !doesConfiguredFieldPrefixMatch(parts[index] ?? '', prefix)) {
      errors.push(`第${index + 1}段前缀不匹配：${prefix}`);
    }
  });
  const conditions = evaluateRuleConditions(parts,
    rule.matchConditions === undefined ? [] : rule.matchConditions,
    rule.conditionMode === undefined ? 'all' : rule.conditionMode);
  errors.push(...conditions.errors);
  if (Array.isArray(rule.matchConditions) && rule.matchConditions.some(condition =>
    condition && condition.fieldIndex >= rule.fieldOrder.length)) {
    errors.push('识别条件位置超出规则字段范围');
  }
  return { parts, errors, matched: errors.length === 0,
    values: parts.map((part, index) => stripConfiguredFieldPrefix(part, rule.fieldPrefixes?.[rule.fieldOrder[index]])),
  };
};

type RuleDetectionCandidate = {
  rule: QRCodeRule;
  parts: string[];
  fieldCount: number;
  matchConditionCount: number;
  separatorLength: number;
  configuredPrefixCount: number;
  matchedPrefixCount: number;
  matchedTerminatorLength: number;
};

export interface QRCodeRuleDetectionAnalysis {
  /** 所有通过分隔符、段数、前缀及手动条件校验的规则。 */
  matchedRules: QRCodeRule[];
  /** 实际参与最终优先级选择的规则；带识别条件的候选优先于普通候选。 */
  consideredRules: QRCodeRule[];
  /** 唯一胜出的规则；存在同优先级冲突时为 null。 */
  selectedRule: QRCodeRule | null;
  /** 与最佳候选优先级完全相同、无法由扫码内容自动区分的规则。 */
  conflictingRules: QRCodeRule[];
}

const compareRuleDetectionCandidates = (
  a: RuleDetectionCandidate,
  b: RuleDetectionCandidate
): number => {
  if (a.matchedPrefixCount !== b.matchedPrefixCount) {
    return b.matchedPrefixCount - a.matchedPrefixCount;
  }

  if (a.matchedPrefixCount === 0 && a.configuredPrefixCount !== b.configuredPrefixCount) {
    if (a.configuredPrefixCount === 0) return -1;
    if (b.configuredPrefixCount === 0) return 1;
  }

  if (a.matchedPrefixCount > 0 && a.configuredPrefixCount !== b.configuredPrefixCount) {
    return b.configuredPrefixCount - a.configuredPrefixCount;
  }

  if (a.matchConditionCount !== b.matchConditionCount) {
    return b.matchConditionCount - a.matchConditionCount;
  }

  if (a.matchedTerminatorLength !== b.matchedTerminatorLength) {
    return b.matchedTerminatorLength - a.matchedTerminatorLength;
  }

  if (a.separatorLength !== b.separatorLength) {
    return b.separatorLength - a.separatorLength;
  }

  if (a.fieldCount !== b.fieldCount) {
    return b.fieldCount - a.fieldCount;
  }

  return a.rule.name.localeCompare(b.rule.name, 'zh-CN');
};

const haveEquivalentRuleDetectionPriority = (
  a: RuleDetectionCandidate,
  b: RuleDetectionCandidate
): boolean =>
  a.matchedPrefixCount === b.matchedPrefixCount &&
  a.configuredPrefixCount === b.configuredPrefixCount &&
  a.matchConditionCount === b.matchConditionCount &&
  a.matchedTerminatorLength === b.matchedTerminatorLength &&
  a.separatorLength === b.separatorLength &&
  a.fieldCount === b.fieldCount;

const buildRuleDetectionCandidate = (
  content: string,
  rule: QRCodeRule,
  parts: string[]
): RuleDetectionCandidate => {
  const fieldCount = rule.fieldOrder?.length || 0;
  const prefixStats = getRulePrefixStats(rule, parts);
  return {
    rule,
    parts,
    fieldCount,
    matchConditionCount: evaluateRuleConditions(parts,
      rule.matchConditions === undefined ? [] : rule.matchConditions,
      rule.conditionMode === undefined ? 'all' : rule.conditionMode).specificity,
    separatorLength: Array.from(rule.separator || '').length,
    configuredPrefixCount: prefixStats.configuredCount,
    matchedPrefixCount: prefixStats.matchedCount,
    matchedTerminatorLength: stripRuleTerminator(content, rule.terminator).matched
      ? rule.terminator!.length : 0,
  };
};

const selectBestRuleDetectionCandidate = (candidates: RuleDetectionCandidate[]): {
  best: RuleDetectionCandidate | null;
  conflicts: RuleDetectionCandidate[];
} => {
  if (candidates.length === 0) {
    return { best: null, conflicts: [] };
  }

  const sorted = candidates.slice().sort(compareRuleDetectionCandidates);
  const best = sorted[0];
  const conflicts = sorted.filter((candidate) =>
    haveEquivalentRuleDetectionPriority(best, candidate)
  );

  return { best, conflicts: conflicts.length > 1 ? conflicts : [] };
};

/**
 * 使用与业务扫码相同的优先级分析一个样本，供规则编辑页显示真实的区分结果。
 */
export const analyzeQRCodeRuleDetection = (
  content: string,
  activeRules: readonly QRCodeRule[]
): QRCodeRuleDetectionAnalysis => {
  const conditionedCandidates: RuleDetectionCandidate[] = [];
  const exactCandidates: RuleDetectionCandidate[] = [];

  // 每条规则只移除自身的结束符，再独立检查分隔符、前缀和识别条件。
  for (const originalRule of activeRules) {
    const rule = migrateLegacyRuleFields(originalRule);
    const inspection = inspectQRCodeRule(content, rule);
    if (!inspection.matched) continue;

    const candidate = buildRuleDetectionCandidate(content, rule, inspection.parts);
    if ((rule.matchConditions?.length || 0) > 0) {
      conditionedCandidates.push(candidate);
    } else {
      exactCandidates.push(candidate);
    }
  }

  const consideredCandidates = conditionedCandidates.length > 0
    ? conditionedCandidates
    : exactCandidates;
  const selection = selectBestRuleDetectionCandidate(consideredCandidates);
  const hasConflict = selection.conflicts.length > 1;

  return {
    matchedRules: [...conditionedCandidates, ...exactCandidates].map((candidate) => candidate.rule),
    consideredRules: consideredCandidates.map((candidate) => candidate.rule),
    selectedRule: hasConflict ? null : selection.best?.rule ?? null,
    conflictingRules: hasConflict ? selection.conflicts.map((candidate) => candidate.rule) : [],
  };
};

// 根据二维码内容自动识别规则
export const detectRule = async (
  content: string,
  activeRules?: readonly QRCodeRule[],
  transactionDatabase?: SQLite.SQLiteDatabase,
): Promise<QRCodeRule | null> => {
  try {
    // Use the writer's own connection when validating a label inside a transaction.
    const rules = (activeRules ?? (transactionDatabase
      ? sortRulesForDisplay((await transactionDatabase.getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules'))
        .map(normalizeRuleRecord)).filter(rule => rule.isActive)
      : await getActiveRules())).map(migrateLegacyRuleFields);
    const analysis = analyzeQRCodeRuleDetection(content, rules);
    if (analysis.conflictingRules.length > 1) {
      throw new QRCodeRuleConflictError(analysis.conflictingRules.map((rule) => rule.name));
    }

    if (analysis.selectedRule) return analysis.selectedRule;
    // The six-field preset is supplier-gated and never outranks configured rules.
    const fallback = createDongweiSixFallbackRule(content);
    if (!fallback) return null;
    const fields = parseWithRule(content, fallback).standardFields;
    const bindings = transactionDatabase
      ? await getInventoryBindingsForModel(transactionDatabase, fields.model)
      : await getInventoryBindingsByModel(fields.model);
    const exact = bindings.filter(binding => bindingMatchesVersion(binding, fields.version));
    const matching = exact.length ? exact : bindings.filter(binding => getBindingVersions(binding).length === 0);
    const codes = new Set(matching.map(binding => binding.inventory_code.trim().toUpperCase()));
    return codes.size === 1 && !codes.has('') && matching.every(binding => binding.supplier?.trim() === DONGWEI_SUPPLIER)
      ? fallback : null;
  } catch (error) {
    if (error instanceof QRCodeRuleConflictError) {
      throw error;
    }
    logger.error('识别规则失败:', error);
    throw error;
  }
};

const stripConfiguredFieldPrefix = (value: string, prefix?: string): string => {
  const consumedLength = getConfiguredFieldPrefixMatchLength(value, prefix);
  if (consumedLength === null) {
    return value;
  }

  return value.slice(consumedLength).trim();
};

// 使用规则解析二维码内容
export const parseWithRule = (
  content: string,
  rule: QRCodeRule
): {
  standardFields: Record<string, string>;
  customFields: Record<string, string>;
} => {
  rule = migrateLegacyRuleFields(rule);
  const parts = splitContentByRule(content, rule);

  // 提取标准字段和自定义字段
  const standardFields: Record<string, string> = {};
  const customFields: Record<string, string> = {};

  rule.fieldOrder.forEach((fieldName, index) => {
    if (isIgnoredRuleField(fieldName)) return;
    if (index < parts.length) {
      const parsedValue = stripConfiguredFieldPrefix(parts[index], rule.fieldPrefixes?.[fieldName]);
      standardFields[fieldName] = parsedValue;
    }
  });

  return { standardFields, customFields };
};

// ========== 备份和恢复相关函数 ==========

// 导出备份数据
export const exportBackupData = async (): Promise<BackupData> => {
  try {
    const [
      organization,
      warehouses,
      outboundOrderRule,
      outboundWarehouseOrderRules,
      savedSyncConfig,
      savedSoundEnabled,
    ] = await Promise.all([
      runDatabaseReadWithRetry('exportRuleOrganization', () => useDatabaseOnQueue('exportRuleOrganization', async database => {
        const ruleRows = await database.getAllAsync<RuleRecordRow>('SELECT * FROM qr_code_rules');
        const folderRows = await database.getAllAsync<RuleFolderRow>('SELECT * FROM qr_rule_folders');
        return { rules: sortRulesForDisplay(ruleRows.map(normalizeRuleRecord)),
          ruleFolders: sortRuleFoldersForDisplay(folderRows.map(normalizeRuleFolderRecord)) };
      })),
      getAllWarehouses(),
      loadOutboundOrderRule(),
      loadOutboundWarehouseOrderRules(),
      getPortableSetting(STORAGE_KEYS.SYNC_CONFIG),
      getPortableSetting(STORAGE_KEYS.SOUND_ENABLED),
    ]);
    const { rules, ruleFolders } = organization;

    const syncConfig = safeJsonParseNullable<SyncConfig>(
      savedSyncConfig,
      'database.backup.syncConfig',
      (value): value is SyncConfig =>
        typeof value === 'object' &&
        value !== null &&
        typeof (value as SyncConfig).ip === 'string' &&
        typeof (value as SyncConfig).port === 'string'
    );
    const validatedSyncConfig =
      syncConfig && !getSyncConfigError(syncConfig) ? normalizeSyncConfig(syncConfig) : null;

    const backup: BackupData = {
      version: CURRENT_DATA_VERSION,
      timestamp: getISODateTime(),
      backupTime: getISODateTime(),
      // 只导出配置数据
      rules,
      ruleFolders,
      customFields: [], // Retained only as an empty compatibility field in configuration backups.
      warehouses,
      outboundOrderRule,
      outboundWarehouseOrderRules,
      soundEnabled: savedSoundEnabled !== 'false',
      stats: {
        rules: rules.length,
        customFields: 0,
        warehouses: warehouses.length,
        hasOutboundOrderRule: true,
        outboundWarehouseOrderRules: Object.keys(outboundWarehouseOrderRules).length,
        hasSoundSetting: true,
        hasSyncConfig: Boolean(validatedSyncConfig),
      },
      // 同步服务器配置
      syncConfig: validatedSyncConfig,
    };
    return backup;
  } catch (error) {
    logger.error('导出备份数据失败:', error);
    throw error;
  }
};

// 导入备份数据
export const importBackupData = async (
  backup: BackupData
): Promise<{
  success: boolean;
  message: string;
  warnings?: string[];
  stats?: {
    rules: number;
    customFields: number;
    warehouses: number;
    outboundWarehouseOrderRules?: number;
    hasSyncConfig?: boolean;
    syncConfigRestored?: boolean;
    outboundWarehouseOrderRulesRestored?: boolean;
  };
}> => {
  try {
    if (!isBackupDataShape(backup)) {
      throw new Error('备份文件结构无效');
    }
    const migratedRules = backup.rules.map(migrateLegacyRuleFields);
    const uniqueRuleNames = makeQRCodeRuleNamesUnique(migratedRules);
    backup = { ...backup, rules: uniqueRuleNames.rules, customFields: [] };

    // Old backups contain no folder metadata. New references must be complete before replacing anything.
    const backupFolders = backup.ruleFolders ?? [];
    const folderIds = new Set<string>();
    const folderNames = new Set<string>();
    for (const folder of backupFolders) {
      const name = normalizeRuleFolderName(folder.name);
      const normalizedName = normalizeQRCodeRuleName(name);
      if (!folder.id.trim() || folder.id !== folder.id.trim() || folderIds.has(folder.id) || folderNames.has(normalizedName)) {
        throw new Error('备份中存在无效或重复的规则文件夹');
      }
      folderIds.add(folder.id);
      folderNames.add(normalizedName);
    }

    const ruleIds = new Set<string>();
    backup.rules.forEach((rule) => {
      const id = rule.id.trim();
      if (!id || ruleIds.has(id)) {
        throw new Error(`备份中存在无效或重复的解析规则 ID：${rule.name || '-'}`);
      }
      ruleIds.add(id);
      assertValidQRCodeRuleConfiguration(rule);
      if (rule.folderId && !folderIds.has(rule.folderId)) {
        throw new Error(`备份中解析规则“${rule.name}”引用的文件夹缺失，无法安全恢复`);
      }
      if (rule.supplierId?.trim() && !rule.supplierName?.trim()) {
        throw new Error(`备份中解析规则“${rule.name}”缺少关联的供应商名称，无法安全恢复关联`);
      }
    });

    const warehouseIds = new Set<string>();
    const warehouseNames = new Set<string>();
    backup.warehouses.forEach((warehouse) => {
      const id = warehouse.id.trim();
      const name = warehouse.name.trim();
      const normalizedName = name.toLocaleLowerCase();
      if (!id || !name || warehouseIds.has(id) || warehouseNames.has(normalizedName)) {
        throw new Error(`备份中存在无效或重复的仓库：${name || '-'}`);
      }
      warehouseIds.add(id);
      warehouseNames.add(normalizedName);
    });

    const database = getDb();

    // 1. 检查程序中是否有配置数据
    const currentStats = await getConfigStats();
    const hasConfigData =
      (currentStats.warehouses ?? 0) > 0 ||
      currentStats.rules > 0;

    // 2. 统一在事务里替换配置，避免删旧后导入失败留下半套配置
    if (hasConfigData) {
      logger.log('程序中已有配置数据，将在事务中替换配置');
    } else {
      logger.log('程序为空，直接导入配置');
    }

    const warnings: string[] = [];
    if (uniqueRuleNames.renamed.length > 0) {
      warnings.push(`备份中有 ${uniqueRuleNames.renamed.length} 条解析规则名称重复，已自动追加序号以保留全部规则。`);
    }
    const backupWarehouses = backup.warehouses || [];
    const backupWarehouseIds = new Set(backupWarehouses.map((warehouse) => warehouse.id));
    const backupDefaultWarehouseId =
      backupWarehouses.find((warehouse) => warehouse.is_default)?.id ||
      backupWarehouses[0]?.id;
    const restoredWarehouseIdMap = new Map<string, string>();
    const referencedWarehouseRows = await database.getAllAsync<{ id: string }>(`
      SELECT DISTINCT warehouse_id AS id FROM orders WHERE warehouse_id IS NOT NULL AND TRIM(warehouse_id) != ''
      UNION
      SELECT DISTINCT warehouse_id AS id FROM materials WHERE warehouse_id IS NOT NULL AND TRIM(warehouse_id) != ''
      UNION
      SELECT DISTINCT warehouse_id AS id FROM inbound_records WHERE warehouse_id IS NOT NULL AND TRIM(warehouse_id) != ''
      UNION
      SELECT DISTINCT warehouse_id AS id FROM inventory_check_records WHERE warehouse_id IS NOT NULL AND TRIM(warehouse_id) != ''
      UNION
      SELECT DISTINCT warehouse_id AS id FROM unpack_records WHERE warehouse_id IS NOT NULL AND TRIM(warehouse_id) != ''
      UNION
      SELECT DISTINCT warehouse_id AS id FROM sales_return_records WHERE warehouse_id IS NOT NULL AND TRIM(warehouse_id) != ''
    `);
    const referencedWarehouseIds = referencedWarehouseRows
      .map((row) => row.id)
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    const preservedLocalWarehouseIds = referencedWarehouseIds.filter((id) => !backupWarehouseIds.has(id));
    const syncConfigError = backup.syncConfig ? getSyncConfigError(backup.syncConfig) : '';
    if (syncConfigError) warnings.push(`备份中的同步服务器配置无效，已保留当前配置：${syncConfigError}`);

    await runExclusiveWriteTransaction(database, 'importBackupData', async (transactionDatabase) => {
      // 物料绑定由独立的 Excel 导入/导出管理，配置恢复不得清空或覆盖现有绑定。
      await transactionDatabase.runAsync('DELETE FROM qr_code_rules');
      await transactionDatabase.runAsync('DELETE FROM qr_rule_folders');
      for (const [index, folder] of backupFolders.entries()) {
        await transactionDatabase.runAsync(
          'INSERT INTO qr_rule_folders (id, name, display_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          [folder.id, folder.name.trim(), getRuleDisplayOrder(folder.displayOrder) ?? index + 1,
            folder.created_at || getISODateTime(), folder.updated_at || getISODateTime()]);
      }

      if (referencedWarehouseIds.length > 0) {
        await transactionDatabase.runAsync(
          `DELETE FROM warehouses WHERE id NOT IN (${referencedWarehouseIds.map(() => '?').join(',')})`,
          referencedWarehouseIds
        );
      } else {
        await transactionDatabase.runAsync('DELETE FROM warehouses');
      }

      if (backupWarehouses.length > 0) {
        await transactionDatabase.runAsync('UPDATE warehouses SET is_default = 0');
      }

      // 3. 导入仓库
      if (backupWarehouses.length > 0) {
        for (const [index, warehouse] of backupWarehouses.entries()) {
          try {
            const existingWarehouse = await transactionDatabase.getFirstAsync<{ id: string }>(
              'SELECT id FROM warehouses WHERE name = ? LIMIT 1',
              [warehouse.name]
            );
            const targetWarehouseId = existingWarehouse?.id || warehouse.id;
            restoredWarehouseIdMap.set(warehouse.id, targetWarehouseId);
            const sortOrder =
              getBackupSortOrder(warehouse as unknown as Record<string, unknown>) ?? index;
            await transactionDatabase.runAsync(
              'INSERT OR REPLACE INTO warehouses (id, name, description, is_default, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              [
                targetWarehouseId,
                warehouse.name,
                warehouse.description || null,
                warehouse.id === backupDefaultWarehouseId ? 1 : 0,
                sortOrder,
                warehouse.created_at || getISODateTime(),
              ]
            );
          } catch (e) {
            logger.error('导入仓库失败:', warehouse, e);
            throw new Error(`导入仓库失败: ${warehouse.name} - ${e}`);
          }
        }
      }

      // 4. 导入解析规则
      if (backup.rules && backup.rules.length > 0) {
        for (const rule of backup.rules) {
          try {
            // Cross-device IDs are not portable: rebuild explicit references by canonical name.
            // Old supplierName-only backups stay unassociated and never become scan validation rules.
            const supplierId = rule.supplierId?.trim()
              ? await registerInventorySupplierWithDatabase(transactionDatabase, rule.supplierName)
              : null;
            const supplier = supplierId
              ? await resolveRuleSupplierWithDatabase(transactionDatabase, { supplierId })
              : { supplierName: rule.supplierName || '' };
            await transactionDatabase.runAsync(
              `INSERT INTO qr_code_rules (
                id, name, description, separator, field_order, custom_field_ids,
                is_active, supplier_name, match_conditions, field_prefixes, terminator, created_at, updated_at, display_order, condition_mode, supplier_id, packaging_fields, folder_id
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                rule.id,
                rule.name,
                rule.description || '',
                rule.separator || '',
                JSON.stringify(rule.fieldOrder || []),
                JSON.stringify(rule.customFieldIds || []),
                rule.isActive ? 1 : 0,
                supplier.supplierName || '',
                JSON.stringify(rule.matchConditions || []),
                JSON.stringify(rule.fieldPrefixes || {}),
                rule.terminator || '',
                rule.created_at || getISODateTime(),
                rule.updated_at || getISODateTime(),
                getRuleDisplayOrder(rule.displayOrder) ?? null,
                rule.conditionMode ?? 'all',
                supplierId,
                rule.packagingFields?.length ? JSON.stringify(rule.packagingFields) : null,
                rule.folderId || null,
              ]
            );
          } catch (e) {
            logger.error('导入解析规则失败:', rule, e);
            throw new Error(`导入解析规则失败: ${rule.name} - ${e}`);
          }
        }
      }

      const defaultWarehouse = await transactionDatabase.getFirstAsync<{ id: string }>(
        'SELECT id FROM warehouses WHERE is_default = 1 LIMIT 1'
      );
      if (!defaultWarehouse) {
        const firstWarehouse = await transactionDatabase.getFirstAsync<{ id: string }>(
          'SELECT id FROM warehouses ORDER BY sort_order ASC, created_at ASC, id ASC LIMIT 1'
        );
        if (firstWarehouse?.id) {
          await transactionDatabase.runAsync(
            'UPDATE warehouses SET is_default = 1 WHERE id = ?',
            [firstWarehouse.id]
          );
        }
      }
      const settings: SystemConfigEntry[] = [[STORAGE_KEYS.GLOBAL_WAREHOUSE, null]];
      if (backup.outboundOrderRule) {
        settings.push([STORAGE_KEYS.OUTBOUND_ORDER_RULE, JSON.stringify(backup.outboundOrderRule)]);
      }
      if (backup.outboundWarehouseOrderRules) {
        const warehouseRules = Object.fromEntries(Object.entries(backup.outboundWarehouseOrderRules)
          .map(([id, rule]) => [restoredWarehouseIdMap.get(id) || id, rule]));
        settings.push([STORAGE_KEYS.OUTBOUND_WAREHOUSE_ORDER_RULES, JSON.stringify(warehouseRules)]);
      }
      if (typeof backup.soundEnabled === 'boolean') {
        settings.push([STORAGE_KEYS.SOUND_ENABLED, String(backup.soundEnabled)]);
      }
      if (backup.syncConfig === null || (backup.syncConfig && !syncConfigError)) {
        settings.push([STORAGE_KEYS.SYNC_CONFIG,
          backup.syncConfig ? JSON.stringify(normalizeSyncConfig(backup.syncConfig)) : null]);
      }
      if (isWebPlatform) {
        for (const [key, value] of settings) {
          if (value === null) await AsyncStorage.removeItem(key);
          else await AsyncStorage.setItem(key, value);
        }
      } else {
        await writeSystemConfigEntries(transactionDatabase, settings);
      }
    });

    if (preservedLocalWarehouseIds.length > 0) {
      warnings.push(`已保留 ${preservedLocalWarehouseIds.length} 个仍被业务数据引用的本地仓库，避免历史记录失去仓库归属。`);
    }

    const syncConfigRestored = backup.syncConfig !== undefined && !syncConfigError;
    if (syncConfigRestored) await AsyncStorage.removeItem(STORAGE_KEYS.CONNECTION_STATUS).catch(() => undefined);

    return {
      success: true,
      message: warnings.length > 0 ? '配置已导入，但部分本地配置未能完成恢复' : '配置导入成功',
      warnings: warnings.length > 0 ? warnings : undefined,
      stats: {
        rules: backup.rules?.length || 0,
        customFields: backup.customFields?.length || 0,
        warehouses: backup.warehouses?.length || 0,
        outboundWarehouseOrderRules: Object.keys(backup.outboundWarehouseOrderRules || {}).length,
        hasSyncConfig: !!backup.syncConfig,
        syncConfigRestored,
        outboundWarehouseOrderRulesRestored: backup.outboundWarehouseOrderRules !== undefined,
      },
    };
  } catch (error) {
    logger.error('导入备份数据失败:', error);
    return {
      success: false,
      message: error instanceof Error ? error.message : '数据导入失败',
    };
  }
};

// ========== 配置统计相关函数 ==========

export const getConfigStats = async (): Promise<{
  rules: number;
  customFields: number;
  inventoryBindings: number;
  warehouses: number;
}> => {
  try {
    const database = getDb();
    const rules = await database.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) as count FROM qr_code_rules'
    );
    const warehouses = await database.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) as count FROM warehouses'
    );
    const inventoryBindings = await database.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) as count FROM inventory_bindings'
    );

    return {
      rules: rules?.count || 0,
      customFields: 0, // Legacy response shape; the definition table is retired.
      warehouses: warehouses?.count || 0,
      inventoryBindings: inventoryBindings?.count || 0,
    };
  } catch (error) {
    logger.error('获取配置统计失败:', error);
    return {
      rules: 0,
      customFields: 0,
      warehouses: 0,
      inventoryBindings: 0,
    };
  }
};

// ========== 导出统计相关函数 ==========

export const reserveExportSequence = async (type: ExportType, date: Date): Promise<number> => {
  try {
    const key = `export_count_${type}_${getLocalDateString(date)}`;
    return await runExclusiveWriteTransaction(getDb(), 'reserveExportSequence', async (transactionDatabase) => {
      const result = await transactionDatabase.getFirstAsync<{ value: string }>(
        'SELECT value FROM system_config WHERE key = ?',
        [key]
      );
      const currentValue = result?.value ?? '0';
      const nextCount = Number(currentValue) + 1;
      if (!/^\d+$/.test(currentValue) || !Number.isSafeInteger(nextCount) || nextCount < 1) {
        throw new Error('导出序号无效');
      }
      await transactionDatabase.runAsync('INSERT OR REPLACE INTO system_config (key, value) VALUES (?, ?)', [
        key,
        nextCount.toString(),
      ]);
      return nextCount;
    });
  } catch (error) {
    logger.error('保存导出序号失败:', error);
    throw new Error('无法保存导出序号，请检查本机存储后重试');
  }
};

// ========== 数据库文件备份/恢复 ==========

const SQLITE_FILE_HEADER = 'SQLite format 3\u0000';
// Columns that initialization cannot reconstruct. The startup migrations add
// package keys, ERP snapshots, rule folder metadata and other additive fields.
const RESTORE_SCHEMA_REQUIREMENTS: Record<string, string[]> = {
  system_config: ['key', 'value'],
  orders: ['id', 'order_no', 'customer_name', 'warehouse_id', 'warehouse_name', 'created_at'],
  materials: [
    'id', 'order_no', 'customer_name', 'operation_type', 'model', 'batch', 'quantity', 'package',
    'version', 'productionDate', 'traceNo', 'sourceNo', 'scanned_at', 'raw_content', 'customFields',
    'isUnpacked', 'original_quantity', 'remaining_quantity', 'warehouse_id', 'warehouse_name',
    'inventory_code', 'rule_id', 'rule_name',
  ],
  qr_code_rules: [
    'id', 'name', 'description', 'separator', 'field_order', 'custom_field_ids', 'is_active',
    'supplier_name', 'match_conditions', 'field_prefixes', 'created_at', 'updated_at',
  ],
  qr_rule_folders: ['id', 'name', 'display_order', 'created_at', 'updated_at'],
  warehouses: ['id', 'name', 'description', 'is_default', 'sort_order', 'created_at'],
  inventory_bindings: ['id', 'scan_model', 'version', 'inventory_code', 'supplier', 'description', 'created_at'],
  inventory_binding_versions: ['binding_id', 'version'],
  inventory_suppliers: ['id', 'name', 'created_at'],
  internal_label_packages: ['id', 'account_key', 'warehouse_code', 'inventory_code', 'label_json', 'state', 'issued_revision', 'pending_job_id'],
  internal_label_print_jobs: ['id', 'task_json', 'created_at'],
  label_trace_reservations: ['source_trace', 'traceNo', 'trace_identity'],
  unpack_records: [
    'id', 'original_material_id', 'order_no', 'customer_name', 'model', 'batch', 'package',
    'version', 'warehouse_id', 'warehouse_name', 'inventory_code', 'original_quantity', 'new_quantity',
    'productionDate', 'traceNo', 'new_traceNo', 'sourceNo', 'label_type', 'pair_id', 'status', 'notes',
    'unpacked_at', 'printed_at', 'created_at', 'updated_at',
  ],
  unpack_print_tasks: [
    'pair_id', 'order_no', 'warehouse_id', 'warehouse_name', 'shipment_record_id',
    'remainder_record_id', 'status', 'attempt_count', 'last_error', 'last_message',
    'submitted_at', 'created_at', 'updated_at',
  ],
  sales_return_records: [
    'id', 'order_no', 'customer_name', 'warehouse_id', 'warehouse_name', 'erp_account_key',
    'inventory_code', 'model', 'version', 'package', 'batch', 'quantity', 'productionDate',
    'traceNo', 'sourceNo', 'raw_content', 'separator', 'customFields', 'rule_id', 'rule_name',
    'scanned_at', 'returned_at', 'source_kind', 'source_material_ids', 'notes', 'user_notes',
  ],
  sales_return_allocations: ['id', 'return_id', 'material_id', 'pair_id', 'quantity', 'created_at'],
  inbound_records: [
    'id', 'inbound_no', 'warehouse_id', 'warehouse_name', 'inventory_code', 'scan_model', 'batch',
    'quantity', 'in_date', 'notes', 'raw_content', 'created_at', 'package', 'version', 'productionDate',
    'traceNo', 'sourceNo', 'customFields', 'rule_id', 'rule_name', 'sync_status', 'sync_file_name',
    'synced_at', 'sync_message',
  ],
  inbound_documents: ['inbound_no', 'warehouse_id', 'erp_account_key', 'archive_id', 'archive_revision'],
  inventory_check_documents: ['check_no', 'warehouse_id', 'archive_id'],
  inventory_check_records: [
    'id', 'check_no', 'warehouse_id', 'warehouse_name', 'inventory_code', 'scan_model', 'batch',
    'quantity', 'check_type', 'actual_quantity', 'check_date', 'notes', 'created_at', 'package',
    'version', 'productionDate', 'traceNo', 'sourceNo', 'customFields', 'rule_id', 'rule_name',
    'sync_status', 'sync_file_name', 'synced_at', 'sync_message',
  ],
  recycle_bin: ['id', 'entity_type', 'original_id', 'warehouse_id', 'document_no', 'payload', 'deleted_at', 'expires_at'],
};
// Older full backups legitimately lack these later tables.
// If present, however, their complete schema is required.
const RESTORE_REQUIRED_TABLES = new Set(
  Object.keys(RESTORE_SCHEMA_REQUIREMENTS).filter(tableName =>
    ![
      'unpack_print_tasks', 'sales_return_records', 'sales_return_allocations', 'inventory_suppliers',
      'inventory_binding_versions', 'internal_label_packages', 'internal_label_print_jobs', 'qr_rule_folders',
      'label_trace_reservations', 'inventory_check_documents', 'inbound_documents',
    ].includes(tableName))
);

const getSelectedDatabaseFileName = (asset: { name?: string; uri: string }): string => {
  if (asset.name?.trim()) {
    return asset.name.trim();
  }

  const uriFileName = asset.uri.split('/').pop()?.trim() || '';
  return uriFileName.includes('.') ? uriFileName : '';
};

const hasSQLiteHeader = async (fileUri: string): Promise<boolean> => {
  try {
    const headerBase64 = await FS.readAsStringAsync(fileUri, {
      encoding: FS.EncodingType.Base64,
      position: 0,
      length: SQLITE_FILE_HEADER.length,
    });
    const headerBytes = Base64.toUint8Array(headerBase64);
    const expectedBytes = Uint8Array.from(
      Array.from(SQLITE_FILE_HEADER, (char) => char.charCodeAt(0))
    );

    if (headerBytes.length < expectedBytes.length) {
      return false;
    }

    return expectedBytes.every((byte, index) => headerBytes[index] === byte);
  } catch (error) {
    logger.error('[importDatabaseFile] 读取 SQLite 文件头失败:', error);
    return false;
  }
};

export const validateRestoredDatabaseSchema = async (
  database: SQLite.SQLiteDatabase,
  options?: { originalRollback?: boolean },
): Promise<void> => {
  const schemaDatabase = wrapDatabaseWithChineseTableNames(database);
  const integrityRows = await schemaDatabase.getAllAsync<{ integrity_check: string }>('PRAGMA integrity_check(1)');
  const integrityMessages = integrityRows
    .map((row) => String(row.integrity_check || '').trim())
    .filter(Boolean);
  if (integrityMessages.length !== 1 || integrityMessages[0].toLowerCase() !== 'ok') {
    throw new Error(`数据库完整性校验失败: ${integrityMessages.join('；') || '未返回校验结果'}`);
  }

  const tables = new Set((await schemaDatabase.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  )).map(row => row.name));
  const hasTable = (table: string) => tables.has(getPhysicalDatabaseTableName(table));
  const missingTable = [...RESTORE_REQUIRED_TABLES].find(tableName => !hasTable(tableName));
  if (missingTable) throw new Error(`数据库缺少必要数据表: ${getPhysicalDatabaseTableName(missingTable)}`);
  // A rollback copy represents the previously open database. Retain its pre-existing schema and data issues.
  if (options?.originalRollback) return;
  if (hasTable('sales_return_records') !== hasTable('sales_return_allocations')) {
    throw new Error('销售退货数据表不完整：退货记录和再次出库关联必须同时存在');
  }
  const hasInternalLabelRegistry = hasTable('internal_label_packages');
  if (hasInternalLabelRegistry !== hasTable('internal_label_print_jobs')) {
    throw new Error('内部标签数据表不完整：包装登记和打印任务必须同时存在');
  }

  const columnsByTable = new Map<string, Set<string>>();
  for (const [tableName, requiredColumns] of Object.entries(RESTORE_SCHEMA_REQUIREMENTS)) {
    if (!hasTable(tableName)) continue;

    const columns = await schemaDatabase.getAllAsync<{ name: string }>(`PRAGMA table_info(${tableName})`);
    const columnSet = new Set(columns.map((column) => column.name));
    columnsByTable.set(tableName, columnSet);
    const missingColumns = requiredColumns.filter((column) => !columnSet.has(column));

    if (missingColumns.length > 0) {
      throw new Error(
        `数据库表 ${getPhysicalDatabaseTableName(tableName)} 缺少字段: ${missingColumns.join(', ')}`
      );
    }
  }

  const foreignKeyViolation = await schemaDatabase.getFirstAsync<{ table: string; parent: string }>(
    'SELECT "table", parent FROM pragma_foreign_key_check LIMIT 1'
  );
  if (foreignKeyViolation) {
    throw new Error(`数据库关联校验失败：${foreignKeyViolation.table} 引用了不存在的 ${foreignKeyViolation.parent} 记录`);
  }

  // Older copies may have the version table without an SQLite FK constraint.
  if (hasTable('inventory_binding_versions') && await schemaDatabase.getFirstAsync(`
    SELECT 1 FROM inventory_binding_versions v
    WHERE NOT EXISTS (SELECT 1 FROM inventory_bindings b WHERE b.id = v.binding_id)
    LIMIT 1
  `)) {
    throw new Error('备份中的物料绑定版本引用了不存在的物料绑定');
  }

  const labelPrefix = internalLabelPackageKey('');
  for (const [table, referenceColumns] of Object.entries(PACKAGE_KEY_COLUMNS)) {
    const columns = columnsByTable.get(table);
    for (const column of referenceColumns) {
      if (!columns?.has(column)) continue;
      const missingPackage = hasInternalLabelRegistry
        ? `AND NOT EXISTS (SELECT 1 FROM internal_label_packages p WHERE p.id = substr(r.${column}, ?))`
        : '';
      if (!await schemaDatabase.getFirstAsync(
        `SELECT 1 FROM ${table} r WHERE r.${column} GLOB ? ${missingPackage} LIMIT 1`,
        hasInternalLabelRegistry ? [`${labelPrefix}*`, labelPrefix.length + 1] : [`${labelPrefix}*`]
      )) continue;
      if (!hasInternalLabelRegistry) {
        throw new Error('备份含内部标签作业记录，但缺少包装登记和打印任务，请选择完整数据库备份');
      }
      throw new Error(`备份中的${getPhysicalDatabaseTableName(table)}引用了不存在的内部标签包装，请选择完整数据库备份`);
    }
  }
  if (!columnsByTable.get('qr_code_rules')?.has('folder_id')) return;
  if (!hasTable('qr_rule_folders')) {
    const reference = await schemaDatabase.getFirstAsync(
      "SELECT 1 FROM qr_code_rules WHERE folder_id IS NOT NULL AND TRIM(folder_id) != '' LIMIT 1");
    if (reference) throw new Error('备份含规则文件夹归属，但缺少文件夹定义，请选择完整数据库备份');
    return;
  }
  if (await schemaDatabase.getFirstAsync(`
    SELECT 1 FROM qr_code_rules r
    WHERE r.folder_id IS NOT NULL AND TRIM(r.folder_id) != ''
      AND NOT EXISTS (SELECT 1 FROM qr_rule_folders f WHERE f.id = r.folder_id)
    LIMIT 1
  `)) {
    throw new Error('备份中的解析规则引用了不存在的文件夹，请选择完整数据库备份');
  }
};

// 获取数据库文件路径
const getDatabaseFilePath = (): string => {
  // Expo SQLite 将数据库文件存储在应用的文档目录下
  // 新版数据库使用独立文件，旧 warehouse.db 会原样保留，不参与自动迁移。
  const documentDirectory = FS.documentDirectory;
  return `${documentDirectory}SQLite/${DATABASE_FILE_NAME}`;
};

const checkpointDatabaseForFileBackup = async (
  database: SQLite.SQLiteDatabase
): Promise<void> => {
  let lastCheckpoint: { busy?: number; log?: number; checkpointed?: number } | null = null;

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const checkpoint = await database.getFirstAsync<{
      busy?: number;
      log?: number;
      checkpointed?: number;
    }>('PRAGMA wal_checkpoint(TRUNCATE)');

    if (!checkpoint) {
      throw new Error('数据库 WAL checkpoint 未返回结果，无法生成一致备份');
    }

    if (Number(checkpoint.busy || 0) === 0) {
      return;
    }

    lastCheckpoint = checkpoint;
    if (attempt < 5) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  throw new Error(
    `数据库 WAL 正忙，无法生成一致备份（log=${lastCheckpoint?.log ?? 0}, checkpointed=${lastCheckpoint?.checkpointed ?? 0}）`
  );
};

// PASSIVE leaves a busy reader alone. The remaining WAL stays durable and is
// eligible for the next checkpoint, without blocking the confirmation of a write.
export const checkpointDatabaseInBackground = async (): Promise<void> => {
  if (isWebPlatform || !db) return;
  await runSerializedDatabaseOperation('passiveCheckpoint', async () => {
    if (!db || databaseNeedsClose) return;
    await db.getFirstAsync<WalCheckpointResult>('PRAGMA wal_checkpoint(PASSIVE)');
  });
};

export const checkpointDatabaseToDisk = async (): Promise<void> => {
  if (isWebPlatform) {
    return;
  }

  await runWithTransientDatabaseRetry(
    'checkpointDatabaseToDisk',
    () =>
      runSerializedDatabaseOperation('checkpointDatabaseToDisk', async () => {
        if (!db || databaseNeedsClose) {
          throw new Error('数据库连接未就绪，暂时无法完成更新前保存，请重试');
        }

        await checkpointDatabaseForFileBackup(db);
      }),
    [120, 300, 700, 1200],
    (error, connection) => refreshDatabaseConnectionAfterTransientError('checkpointDatabaseToDisk', error, connection)
  );
};

export const ensureDatabaseConnectionReady = async (
  context = 'ensureDatabaseConnectionReady'
): Promise<void> => {
  if (isWebPlatform) {
    return;
  }

  if (!databaseConnectionCheckPromise) {
    databaseConnectionCheckPromise = runDatabaseReadWithRetry(context, async () => {
      const pendingOpen = databaseConnectionRefreshPromise ?? initPromise;
      if (pendingOpen) await pendingOpen;
      else if (!db) await initDatabase();
      await getDb().getFirstAsync<{ ok: number }>('SELECT 1 AS ok FROM sqlite_master LIMIT 1');
    }).then(
      () => { databaseConnectionActivityAt = Date.now(); },
      error => { databaseConnectionActivityAt = null; throw error; },
    ).finally(() => { databaseConnectionCheckPromise = null; });
  }
  await databaseConnectionCheckPromise;
};

/** A healthy foreground scan does not issue an extra SELECT per barcode. */
export const waitForDatabaseConnectionReady = async (): Promise<void> => {
  if (isWebPlatform) return;
  const pendingOpen = databaseConnectionRefreshPromise ?? initPromise;
  if (pendingOpen) await pendingOpen;
  if (databaseConnectionCheckPromise) return databaseConnectionCheckPromise;
  const now = Date.now();
  const idleMs = databaseConnectionActivityAt === null ? Infinity : now - databaseConnectionActivityAt;
  if (!db || idleMs < 0 || idleMs >= DATABASE_CONNECTION_IDLE_CHECK_MS) {
    return ensureDatabaseConnectionReady();
  }
  databaseConnectionActivityAt = now;
};

type SystemConfigEntry = [key: string, value: string | null];

const readPortableSettingEntries = async (database: SQLite.SQLiteDatabase): Promise<SystemConfigEntry[]> => {
  const rows = await database.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM system_config WHERE key IN (${PORTABLE_SETTING_KEYS.map(() => '?').join(', ')})`,
    [...PORTABLE_SETTING_KEYS]
  );
  return rows.map(({ key, value }) => [key, value]);
};

const writeSystemConfigEntries = async (
  database: SQLite.SQLiteDatabase, entries: readonly SystemConfigEntry[]
): Promise<void> => {
  for (const [key, value] of entries) {
    if (value === null) {
      await database.runAsync('DELETE FROM system_config WHERE key = ?', [key]);
    } else {
      await database.runAsync('INSERT OR REPLACE INTO system_config (key, value) VALUES (?, ?)', [key, value]);
    }
  }
};

const hasPortableSettingsMarker = async (database: SQLite.SQLiteDatabase): Promise<boolean> =>
  (await database.getFirstAsync<{ value: string }>(
    'SELECT value FROM system_config WHERE key = ?', [PORTABLE_SETTINGS_MARKER]
  ))?.value === '1';

const preserveSettingsForLegacyDatabase = async (
  database: SQLite.SQLiteDatabase, previousSettings: SystemConfigEntry[]
): Promise<void> => {
  const savedKeys = new Set((await readPortableSettingEntries(database)).map(([key]) => key));
  const warehouseRows = await database.getAllAsync<{ id: string }>('SELECT id FROM warehouses');
  const warehouseIds = new Set(warehouseRows.map(({ id }) => id));
  const entries: SystemConfigEntry[] = [];
  for (const [key, value] of previousSettings) {
    if (value === null || savedKeys.has(key)) continue;
    if (key === STORAGE_KEYS.GLOBAL_WAREHOUSE || key === STORAGE_KEYS.ORDERS_WAREHOUSE) {
      const warehouse = safeJsonParseNullable<{ id?: string }>(value, 'restore.selectedWarehouse');
      if (typeof warehouse?.id !== 'string' || !warehouseIds.has(warehouse.id)) continue;
    }
    if (key === STORAGE_KEYS.OUTBOUND_WAREHOUSE_ORDER_RULES) {
      const rules = safeJsonParseNullable<OutboundWarehouseSampleRuleMap>(value, 'restore.warehouseOrderRules');
      if (!rules || typeof rules !== 'object' || Array.isArray(rules)) continue;
      const availableRules = Object.entries(rules).filter(([id]) => warehouseIds.has(id));
      if (availableRules.length) entries.push([key, JSON.stringify(Object.fromEntries(availableRules))]);
      continue;
    }
    entries.push([key, value]);
  }
  await writeSystemConfigEntries(database, [...entries, [PORTABLE_SETTINGS_MARKER, '1']]);
};

const migratePortableSettings = async (database: SQLite.SQLiteDatabase): Promise<void> => {
  if (await hasPortableSettingsMarker(database)) return;
  const additionalKeys = (await AsyncStorage.getAllKeys()).filter(key => isWorkDraftStorageKey(key) ||
    PORTABLE_RELABEL_PREFIXES.some(prefix => key.startsWith(prefix)));
  const legacy = await Promise.all([...new Set([...PORTABLE_SETTING_KEYS, ...additionalKeys])]
    .map(async (key): Promise<SystemConfigEntry> => {
      const saved = await AsyncStorage.getItem(key);
      return [key, key === STORAGE_KEYS.UPDATE_SERVER_URL ? normalizeLegacyUpdateServerPreference(saved) : saved];
    }));
  await runDatabaseTransaction(database, 'migratePortableSettings', async transaction => {
    for (const [key, value] of legacy) {
      if (value !== null) {
        await transaction.runAsync('INSERT OR IGNORE INTO system_config (key, value) VALUES (?, ?)', [key, value]);
      }
    }
    await writeSystemConfigEntries(transaction, [[PORTABLE_SETTINGS_MARKER, '1']]);
  });
};

const readSystemConfig = async <T,>(context: string, read: (database: SQLite.SQLiteDatabase) => Promise<T>) => {
  return runDatabaseReadWithRetry(context, () => useDatabaseOnQueue(context, read));
};

const readSystemConfigEntries = async (database: SQLite.SQLiteDatabase, keys: string[]): Promise<SystemConfigEntry[]> => {
  if (!keys.length) return [];
  const values = await database.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM system_config WHERE key IN (${keys.map(() => '?').join(', ')})`, keys
  );
  const byKey = new Map(values.map(({ key, value }) => [key, value]));
  return keys.map(key => [key, byKey.get(key) ?? null]);
};

const readSystemConfigEntriesByPrefix = async (database: SQLite.SQLiteDatabase, prefix: string): Promise<[string, string][]> => {
  const values = await database.getAllAsync<{ key: string; value: string }>(
    'SELECT key, value FROM system_config WHERE substr(key, 1, length(?)) = ?', [prefix, prefix]
  );
  return values.map(({ key, value }) => [key, value]);
};

const mergeRollbackDrafts = (original: SQLite.SQLiteDatabase, id: string, commit?: () => Promise<void>) =>
  rollbackWorkDraftIsolation(id, {
    getEntries: keys => readSystemConfigEntries(original, keys),
    listEntries: prefix => readSystemConfigEntriesByPrefix(original, prefix),
    changeEntries: entries => runDatabaseTransaction(original, 'rollbackWorkDraftIsolation', connection =>
      writeSystemConfigEntries(connection, entries)),
  }, commit);

export const getSystemConfigEntries = async (keys: string[]): Promise<SystemConfigEntry[]> =>
  keys.length ? readSystemConfig('getSystemConfigEntries', database => readSystemConfigEntries(database, keys)) : [];

export const listSystemConfigEntries = (prefix: string): Promise<[string, string][]> =>
  readSystemConfig('listSystemConfigEntries', database => readSystemConfigEntriesByPrefix(database, prefix));

export const changeSystemConfigEntries = async (entries: SystemConfigEntry[]): Promise<void> => {
  if (!entries.length) return;
  await runExclusiveWriteTransaction(getDb(), 'changeSystemConfigEntries', transaction =>
    writeSystemConfigEntries(transaction, entries)
  );
};

export const hasPortableSettings = async (): Promise<boolean> => {
  if (isWebPlatform) return false;
  const settings = new Set<string>(PORTABLE_SETTING_KEYS);
  return (await listSystemConfigEntries('')).some(([key, value]) => {
    const setting = value.trim();
    if (!setting || ['{}', '[]', 'null'].includes(setting)) return false;
    if (key === STORAGE_KEYS.UPDATE_SERVER_URL) return setting !== UPDATE_CONFIG.DEFAULT_SERVER;
    return settings.has(key) || key.startsWith(PORTABLE_RELABEL_PREFIXES[0]) ||
      (key !== '@outbound_erp_voucher_cache' && isWorkDraftStorageKey(key));
  });
};

export const getSystemConfigValue = async (key: string): Promise<string | null> => {
  const trimmedKey = key.trim();
  if (!trimmedKey) return null;
  const [[, value]] = await getSystemConfigEntries([trimmedKey]);
  return value;
};

export const setSystemConfigValue = async (key: string, value: string): Promise<void> => {
  const trimmedKey = key.trim();
  if (!trimmedKey) {
    throw new Error('system_config key 不能为空');
  }

  await changeSystemConfigEntries([[trimmedKey, value]]);
};

export const removeSystemConfigValue = async (key: string): Promise<void> => {
  const trimmedKey = key.trim();
  if (!trimmedKey) {
    return;
  }

  await changeSystemConfigEntries([[trimmedKey, null]]);
};

const validateRestoreFile = async (path: string, validateRelationships = false): Promise<void> => {
  if (!await hasSQLiteHeader(path)) throw new Error('数据库恢复副本不是完整的 SQLite 文件');
  const connection = await openSnapshotConnection(path);
  try {
    await connection.execAsync('PRAGMA query_only = ON');
    await validateRestoredDatabaseSchema(connection, { originalRollback: !validateRelationships });
  } finally { await closeDatabase(connection); }
};

const restoreAttemptId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const RESTORE_BACKUP_SUFFIXES = ['.backup', '.backup-wal', '.backup-shm', '.backup-journal'];

const hasUntrackedRestoreFiles = async (databasePath: string): Promise<boolean> =>
  (await FS.getInfoAsync(`${databasePath}.backup`)).exists ||
  (await FS.getInfoAsync(databaseRestoreMarkerPath(databasePath))).exists;

const quarantineUntrackedRestoreFiles = async (databasePath: string): Promise<void> => {
  const preserved = `${databasePath}.backup.preserved-${restoreAttemptId()}`;
  // Keep older untracked rollback artifacts together, including any SQLite sidecars.
  for (const suffix of RESTORE_BACKUP_SUFFIXES) {
    const file = `${databasePath}${suffix}`;
    if ((await FS.getInfoAsync(file)).exists) {
      await FS.moveAsync({ from: file, to: `${preserved}${suffix.slice('.backup'.length)}` });
    }
  }
  const marker = databaseRestoreMarkerPath(databasePath);
  if ((await FS.getInfoAsync(marker)).exists) await FS.deleteAsync(marker, { idempotent: true });
};

const preserveUnreadableDatabaseFiles = async (databasePath: string, id: string): Promise<void> => {
  const parent = databasePath.slice(0, databasePath.lastIndexOf('/') + 1);
  const preserved = `${parent}.restore-preserved-${id}/`;
  await FS.makeDirectoryAsync(preserved, { intermediates: false });
  const previousJournal = await AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY);
  if (previousJournal !== null) await FS.writeAsStringAsync(`${preserved}restore-journal.json`, previousJournal);
  const files = await FS.readDirectoryAsync(parent);
  const base = databasePath.slice(parent.length);
  const managed = new Set(['', '-wal', '-shm', '-journal', ...RESTORE_BACKUP_SUFFIXES, '.restore-in-progress', '.restore-replacement']);
  for (const name of files) {
    if (!name.startsWith(base)) continue;
    const suffix = name.slice(base.length);
    if (!managed.has(suffix) && !/^\.restore-(?:candidate-[\da-z-]+|replacement)(?:-(?:wal|shm|journal))?$/.test(suffix)) continue;
    if (name.startsWith(`${base}.restore-candidate-${id}`)) continue;
    await FS.copyAsync({ from: `${parent}${name}`, to: `${preserved}${name}` });
  }
};

const getNextDatedBackupFileName = async (
  directory: string,
  prefix: string,
  dateStr: string,
  extension: string
): Promise<string> => {
  try {
    const files = await FS.readDirectoryAsync(directory);
    const sequencePrefix = `${prefix}_${dateStr}_`;
    const sequenceSuffix = `.${extension}`;
    const maxSequence = files.reduce((max: number, fileName: string) => {
      if (!fileName.startsWith(sequencePrefix) || !fileName.endsWith(sequenceSuffix)) {
        return max;
      }

      const sequenceText = fileName.slice(sequencePrefix.length, -sequenceSuffix.length);
      const sequence = Number(sequenceText);
      return Number.isInteger(sequence) && sequence > max ? sequence : max;
    }, 0);
    return `${prefix}_${dateStr}_${String(maxSequence + 1).padStart(2, '0')}.${extension}`;
  } catch (error) {
    logger.warn('读取数据库备份目录失败，使用默认序号:', error);
    return `${prefix}_${dateStr}_01.${extension}`;
  }
};

// 导出数据库文件
export const exportDatabaseFile = async (): Promise<{
  success: boolean;
  message: string;
  filePath?: string;
}> => {
  try {
    if (isWebPlatform) {
      return {
        success: false,
        message: 'Web 平台不支持数据库文件备份',
      };
    }

    await initDatabase();
    const result = await runWithTransientDatabaseRetry(
      'exportDatabaseFile',
      () =>
        useDatabaseOnQueue('exportDatabaseFile', async database => {
          const dbFilePath = getDatabaseFilePath();

          // 检查数据库文件是否存在
          const fileInfo = await FS.getInfoAsync(dbFilePath);
          if (!fileInfo.exists) {
            logger.error('数据库文件不存在:', dbFilePath);
            return {
              success: false,
              message: '数据库文件不存在',
            };
          }

          // 生成按天归档并自动递增序号的备份文件名
          const timestamp = getDatabaseBackupDateString();
          const backupDir = `${FS.documentDirectory}backups`;

          // 确保备份目录存在
          const dirInfo = await FS.getInfoAsync(backupDir);
          if (!dirInfo.exists) {
            await FS.makeDirectoryAsync(backupDir, { intermediates: true });
          }

          const backupFileName = await getNextDatedBackupFileName(
            backupDir,
            sanitizeBackupFileName(APP_NAME),
            timestamp,
            'db'
          );
          const backupFilePath = `${backupDir}/${backupFileName}`;

          // VACUUM INTO reads committed WAL pages as part of the source snapshot.
          await createValidatedDatabaseSnapshot(database, dbFilePath, backupFilePath);

          return {
            success: true,
            message: '数据库文件导出成功',
            filePath: backupFilePath,
          };
        }),
      [120, 300, 700, 1200],
      (error, connection) => refreshDatabaseConnectionAfterTransientError('exportDatabaseFile', error, connection)
    );

    return result;
  } catch (error) {
    logger.error('导出数据库文件失败:', error);

    return {
      success: false,
      message: error instanceof Error ? error.message : '导出数据库文件失败',
    };
  }
};

const getRestoredDatabaseStats = async (database: SQLite.SQLiteDatabase) => ({
  orders: (await database.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM orders'))?.count ?? 0,
  materials: (await database.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM materials'))?.count ?? 0,
  rules: (await database.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM qr_code_rules'))?.count ?? 0,
  warehouses: (await database.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM warehouses'))?.count ?? 0,
});

const recoverDatabaseFromStartup = async (databasePath: string, sourceFileUri: string) =>
  withDatabaseMaintenanceLease(() => runSerializedDatabaseOperation('recoverDatabaseFromStartup', async () => {
    if (db && !databaseNeedsClose) throw new Error('数据库已正常打开，请在设置中恢复备份');
    await closeActiveDatabase();
    const id = restoreAttemptId();
    const backupPath = `${databasePath}.backup`;
    const candidate = databaseRestoreCandidatePath(databasePath, id);
    const parent = databasePath.slice(0, databasePath.lastIndexOf('/') + 1);
    let protectCandidate = false;
    try {
      await FS.makeDirectoryAsync(parent, { intermediates: true });
      await FS.copyAsync({ from: sourceFileUri, to: candidate });
      await validateRestoreFile(candidate, true);
      const staged = wrapDatabaseWithChineseTableNames(await openSnapshotConnection(candidate));
      let missingPortableSettings: boolean;
      try { missingPortableSettings = !(await hasPortableSettingsMarker(staged)); }
      finally { await closeDatabase(staged); }

      await preserveUnreadableDatabaseFiles(databasePath, id);
      const hadOriginal = (await FS.getInfoAsync(databasePath)).exists;
      // Archive legacy jobs before arming repair. An interruption after the
      // journal is durable can then safely finish without reading legacy keys.
      if (missingPortableSettings) await archiveLegacyWorkDrafts(id);
      // A storage error can leave an already persisted journal. Keep its candidate in that case.
      protectCandidate = true;
      await beginDatabaseRepairJournal({ databasePath, backupPath, hadOriginal, repairId: id });
      await recoverInterruptedWorkDraftIsolation();
      await replaceDatabaseWithValidatedCopy(databasePath, candidate, path => validateRestoreFile(path, true));
      await openInitializedDatabaseOnQueue(validateRestoredDatabaseSchema, 'backup');
      if (!db || databaseNeedsClose) throw new Error('备份恢复后数据库连接未就绪');
      const stats = await getRestoredDatabaseStats(db);
      await completeDatabaseRestoreJournal();
      databaseRestoreGeneration++;
      return { success: true, message: '数据库已从备份恢复', needRestart: false, missingPortableSettings, stats };
    } catch (error) {
      if (db) databaseNeedsClose = true;
      throw error;
    } finally {
      releaseDatabaseRestoreJournal();
      if (!protectCandidate) await FS.deleteAsync(candidate, { idempotent: true }).catch(() => undefined);
    }
  }));

// 恢复数据库文件
export const importDatabaseFile = async (
  pickedAsset?: { uri: string; name?: string },
  options?: { recoverAtStartup?: boolean },
): Promise<{
  success: boolean;
  message: string;
  needRestart?: boolean;
  missingPortableSettings?: boolean;
  stats?: {
    orders: number;
    materials: number;
    rules: number;
    warehouses: number;
  };
}> => {
  let restoreTouchedDatabase = false;
  let draftIsolationId: string | undefined;
  let incompleteIsolation = false;
  const blockIncompleteRestore = () => {
    if (!draftIsolationId) return;
    incompleteIsolation = true;
    draftIsolationId = undefined;
    releaseWorkDraftIsolationAttempt();
  };
  try {
    if (isWebPlatform) return { success: false, message: 'Web 平台不支持数据库文件恢复' };
    const selectedAsset = pickedAsset ?? (await DocumentPicker.getDocumentAsync({
      type: Platform.OS === 'android' ? '*/*' : 'application/x-sqlite3',
      copyToCacheDirectory: true,
    })).assets?.[0];
    if (!selectedAsset) return { success: false, message: '未选择文件' };

    const databasePath = getDatabaseFilePath();
    const backupPath = `${databasePath}.backup`;
    const sourceFileUri = selectedAsset.uri;
    if (sourceFileUri === databasePath || sourceFileUri === backupPath || !await hasSQLiteHeader(sourceFileUri)) {
      return { success: false, message: '请选择有效的 SQLite 数据库备份文件' };
    }

    if (options?.recoverAtStartup) {
      const finishOtaOperation = beginOtaSensitiveOperation();
      try { return await recoverDatabaseFromStartup(databasePath, sourceFileUri); }
      finally { finishOtaOperation(); }
    }
    await initDatabase();
    return await withDatabaseMaintenanceLease(async () => {
      const finishOtaOperation = beginOtaSensitiveOperation();
      let releaseRelabelBarrier: (() => void) | undefined;
      try {
        releaseRelabelBarrier = beginRelabelRestoreBarrier();
        // The draft snapshot uses ordinary queued reads, so finish it before taking over the queue.
        const isolationId = await beginWorkDraftIsolation(getSelectedDatabaseFileName(selectedAsset));
        draftIsolationId = isolationId;
        return await runSerializedDatabaseOperation('importDatabaseFile', async () => {
          let journalStarted = false;
          let replacementBegan = false;
          try {
            if (!db || databaseNeedsClose) throw new Error('数据库连接未就绪，请重试');
            if (await AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY)) {
              throw new Error('上次数据库恢复保护尚未完成，请先重启完成恢复检查');
            }
            const previousSettings = await readPortableSettingEntries(db);
            await checkpointDatabaseForFileBackup(db);
            restoreTouchedDatabase = true;
            await closeActiveDatabase();
            const originalFile = await FS.getInfoAsync(databasePath);
            if (!originalFile.exists || originalFile.isDirectory || !originalFile.size) {
              throw new Error('无法保存完整的原数据库副本，已停止恢复');
            }

            await quarantineUntrackedRestoreFiles(databasePath);
            journalStarted = true;
            await beginDatabaseRestoreJournal({ databasePath, backupPath, hadOriginal: true });
            await FS.copyAsync({ from: databasePath, to: backupPath });
            await validateRestoreFile(backupPath);
            await armDatabaseRestoreJournal();

            await replaceDatabaseWithValidatedCopy(databasePath, sourceFileUri, async path => {
              await validateRestoreFile(path, true);
              replacementBegan = true;
            });

            const restored = await openWarehouseDatabase();
            db = restored;
            databaseNeedsClose = true;
            const missingPortableSettings = !(await hasPortableSettingsMarker(restored));
            if (missingPortableSettings) await preserveSettingsForLegacyDatabase(restored, previousSettings);

            await closeActiveDatabase();
            await openInitializedDatabaseOnQueue(validateRestoredDatabaseSchema, 'backup');
            if (!db || databaseNeedsClose) throw new Error('备份恢复后数据库连接未就绪');
            const stats = await getRestoredDatabaseStats(db);
            await completeWorkDraftIsolation(isolationId);
            await completeDatabaseRestoreJournal();
            databaseRestoreGeneration++;
            draftIsolationId = undefined;
            return { success: true, message: '数据库文件恢复成功', needRestart: true, missingPortableSettings, stats };
          } catch (restoreError) {
            logger.error('恢复数据库失败，尝试保留原库:', restoreError);
            if (replacementBegan) {
              await closeActiveDatabase();
              await replaceDatabaseWithValidatedCopy(databasePath, backupPath, validateRestoreFile);
            }

            await initializeDatabaseOnQueue(false);
            const original = db;
            if (!original || databaseNeedsClose) throw new Error('无法重新打开原数据库', { cause: restoreError });
            await mergeRollbackDrafts(original, isolationId, journalStarted ? completeDatabaseRestoreJournal : undefined);
            draftIsolationId = undefined;

            const detail = restoreError instanceof Error ? restoreError.message : '未知错误';
            return { success: false, message: journalStarted ? `恢复失败，已回滚到原数据库：${detail}` : detail };
          } finally {
            releaseDatabaseRestoreJournal();
            if (draftIsolationId) {
              if (db) databaseNeedsClose = true;
              blockIncompleteRestore();
            }
          }
        });
      } finally {
        blockIncompleteRestore();
        releaseRelabelBarrier?.();
        finishOtaOperation();
      }
    });
  } catch (error) {
    logger.error('导入数据库文件失败:', error);
    return {
      success: false,
      needRestart: restoreTouchedDatabase || incompleteIsolation,
      message: `${error instanceof Error ? error.message : '导入数据库文件失败'}${incompleteIsolation
        ? '。作业恢复尚未完成，请重启应用后核对原作业和设置中的恢复前作业副本。' : ''}`,
    };
  }
};
