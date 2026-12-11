/* global require, __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const databaseSource = read('utils/database.ts');
const parsed = ts.createSourceFile('database.ts', databaseSource, ts.ScriptTarget.Latest, true);
const declarations = parsed.statements.filter(ts.isVariableStatement)
  .flatMap(statement => [...statement.declarationList.declarations]);
const schema = declarations.find(node => node.name.getText(parsed) === 'DATABASE_TABLE_NAMES').initializer.expression;
const tables = Object.fromEntries(schema.properties.map(property => [property.name.getText(parsed), property.initializer.text]));
const createdSchemaTables = new Set();
function collectCreatedSchemaTables(node) {
  // Read SQL literals rather than comments or the Web adapter's regex parser.
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
    const sql = ts.isTemplateExpression(node) ? node.getText(parsed) : node.text;
    const createTable = /\bCREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\[([^\]]+)\]|"([^"]+)"|`([^`]+)`|([\p{L}_][\p{L}\p{N}_]*))/giu;
    for (const match of sql.matchAll(createTable)) {
      createdSchemaTables.add(match[1] || match[2] || match[3] || match[4]);
    }
  }
  ts.forEachChild(node, collectCreatedSchemaTables);
}
collectCreatedSchemaTables(parsed);
const databaseFile = declarations.find(node => node.name.getText(parsed) === 'DATABASE_FILE_NAME').initializer.text;
const declarationSource = name => {
  const declaration = declarations.find(node => node.name.getText(parsed) === name);
  assert.ok(declaration, `${name} declaration is missing`);
  return `const ${declaration.getText(parsed)};`;
};
const backupPolicySource = ['DATABASE_BACKUP_TABLE_CLASSIFICATION', 'DATABASE_BACKUP_BUSINESS_TABLES']
  .map(declarationSource).join('\n');
const { classification, logicalTables } = new Function(ts.transpile(`${backupPolicySource}
  return { classification: DATABASE_BACKUP_TABLE_CLASSIFICATION, logicalTables: DATABASE_BACKUP_BUSINESS_TABLES };`))();
// Execute the real JS/Web guard without loading the full Expo database module.
const createJsBusinessProbe = new Function('isWebPlatform', 'mockTables', 'getDb', 'runDatabaseReadWithRetry', 'logger',
  ts.transpile(`${backupPolicySource}\n${declarationSource('hasAnyBusinessData')}\nreturn hasAnyBusinessData;`));
const autoBackup = read('utils/autoNasBackup.ts');
const jsBackupDataProbe = autoBackup.slice(autoBackup.indexOf('const hasDatabaseBackupData ='),
  autoBackup.indexOf('export const maybeRunAutoNasBackup ='));
const createJsBackupDataProbe = new Function('hasAnyBusinessData', 'hasPortableSettings',
  'getAllWarehouses', 'getAllRuleFolders', 'getAllRules',
  ts.transpile(`${jsBackupDataProbe}\nreturn hasDatabaseBackupData;`));
const template = read('plugins/AutoDatabaseBackupWorker.kt');
const native = read('android/app/src/main/java/com/chipmunks/traceability/AutoDatabaseBackupWorker.kt');
const worker = template.slice(template.indexOf('class AutoDatabaseBackupWorker('),
  template.indexOf('class AutoDatabaseSnapshotProvider'));
const provider = template.slice(template.indexOf('class AutoDatabaseSnapshotProvider'));
const list = template.match(/val businessTables = listOf\(([^)]+)\)/)?.[1];
assert.ok(list, 'Native backup business table list is missing');
const nativeTables = [...list.matchAll(/"([^"]+)"/g)].map(match => match[1]);
const existsQuery = template.slice(template.indexOf('private fun tableExists'))
  .match(/"(SELECT [^"\n]+)"/)?.[1];
const rowQuery = template.slice(template.indexOf('private fun tableHasRows'))
  .match(/"(SELECT [^"\n]+)"/)?.[1];
assert.ok(existsQuery && rowQuery, 'Native backup SQL could not be read');
const configurationTables = [...template.match(/if \(listOf\(([^)]+)\)\.any \{ tableExists/)?.[1]
  .matchAll(/"([^"]+)"/g)].map(match => match[1]);
const nativePortableKeyDeclaration = template.match(/private val PORTABLE_DATA_KEYS = arrayOf\(([^)]+)\)/)?.[1];
const nativePortableKeys = [...nativePortableKeyDeclaration.replace('UPDATE_SERVER_KEY',
  template.match(/private const val UPDATE_SERVER_KEY = ("[^"]+")/)?.[1]).matchAll(/"([^"]+)"/g)]
  .map(match => match[1]);
const nativePortableQuery = template.match(/"""\s*(SELECT 1 FROM \[系统配置\]\n[\s\S]*?LIMIT 1)\s*"""/)?.[1]
  .replace(/\$\{PORTABLE_DATA_KEYS\.joinToString\(","\) \{ "\?" \}\}/, nativePortableKeys.map(() => '?').join(','));
assert.ok(nativePortableQuery, 'Native backup portable settings SQL could not be read');
const fakeBuildDefault = 'https://build-default.example';

// Execute the worker's table probes against SQLite. Scheduling assertions below
// protect configuration; WorkManager timing and device lifecycle still need a PDA.
function hasNativeBusinessData(db) {
  return nativeTables.some(name => db.prepare(existsQuery).get(name)
    && Boolean(db.prepare(rowQuery.replace('$tableName', name)).get()));
}

function hasNativeBackupData(db) {
  return hasNativeBusinessData(db)
    || configurationTables.some(name => db.prepare(existsQuery).get(name)
      && Boolean(db.prepare(rowQuery.replace('$tableName', name)).get()))
    || (db.prepare(existsQuery).get(tables.qr_code_rules)
      && db.prepare(`SELECT * FROM [${tables.qr_code_rules}]`).all().some(rule =>
        rule.id !== 'default_jihai' || rule.created_at !== rule.updated_at))
    || Boolean(db.prepare(existsQuery).get(tables.system_config)
      && db.prepare(nativePortableQuery).get(...nativePortableKeys, '@update_server_url', fakeBuildDefault));
}

function jsProbe(db, mockTables) {
  return createJsBusinessProbe(Boolean(mockTables), mockTables || {}, () => ({
    getFirstAsync: async sql => db.prepare(sql.replace(/FROM (\w+) LIMIT 1/g,
      (_, logical) => `FROM [${tables[logical]}] LIMIT 1`)).get(),
  }), (_label, operation) => operation(), { error: () => { /* Probe results are checked by assertions below. */ } });
}

async function withFixture(run) {
  const db = new DatabaseSync(':memory:');
  try {
    for (const [logical, name] of Object.entries(tables)) {
      const columns = logical === 'system_config' ? ', key TEXT, value TEXT'
        : logical === 'qr_code_rules' ? ', created_at TEXT, updated_at TEXT' : '';
      db.exec(`CREATE TABLE [${name}] (id TEXT${columns})`);
    }
    await run(db);
  } finally { db.close(); }
}

test('native template and checked-in Android worker have identical behavior', () => {
  const normalized = native.replace(/^package [^\n]+/, 'package __PACKAGE_NAME__');
  assert.ok(normalized === template, 'Regenerate the Android worker from its Expo plugin template');
});

test('only an unexported dedicated backup process opens the live database through system SQLite', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  const plugin = read('plugins/withAutoDatabaseBackup.js');
  const application = read('android/app/src/main/java/com/chipmunks/traceability/MainApplication.kt');
  assert.match(manifest, /<provider android:name="\.AutoDatabaseSnapshotProvider"[^>]*android:exported="false"[^>]*android:process=":warehouse_db_backup"/);
  assert.match(plugin, /ensureSnapshotProvider\(config\.modResults\)/);
  assert.match(plugin, /android:process': ':warehouse_db_backup'/);
  assert.match(application, /super\.onCreate\(\)\s*if \(isDatabaseBackupProcess\(this\)\) return[\s\S]*loadReactNative\(this\)/);
  assert.match(provider, /check\(isDatabaseBackupProcess\(context\)\)/);
  assert.doesNotMatch(worker, /SQLiteDatabase\.openDatabase|rawQuery\(|execSQL\(/);
  assert.equal((template.match(/SQLiteDatabase\.openDatabase\(/g) || []).length, 1);
  assert.match(provider, /flags or SQLiteDatabase\.NO_LOCALIZED_COLLATORS/);
  assert.match(provider, /DatabaseErrorHandler \{ Log\.e\("AutoDbBackup", "SQLite reported corruption; database file retained"\) \}/);
  assert.match(provider, /OPEN_READWRITE or SQLiteDatabase\.ENABLE_WRITE_AHEAD_LOGGING/);
});

test('startup and work-time backup use the same OS lease as database restore', () => {
  const lock = read('modules/warehouse-database-maintenance/android/src/main/java/com/chipmunks/traceability/databasemaintenance/DatabaseMaintenanceLock.kt');
  const bridge = read('modules/warehouse-database-maintenance/android/src/main/java/com/chipmunks/traceability/databasemaintenance/WarehouseDatabaseMaintenanceModule.kt');
  assert.match(lock, /if \(held\) return null[\s\S]*RandomAccessFile[\s\S]*file\.channel\.tryLock\(\)/);
  assert.match(lock, /lock\.release\(\)[\s\S]*file\.close\(\)[\s\S]*held = false/);
  assert.match(bridge, /lease = DatabaseMaintenanceLock\.tryAcquire\(context\)/);
  assert.match(bridge, /AsyncFunction\("acquireAsync"\)[\s\S]*AsyncFunction\("releaseAsync"\)[\s\S]*OnDestroy/);
  assert.match(provider, /DatabaseMaintenanceLock\.tryAcquire\(context\)[\s\S]*lease\.use \{[\s\S]*if \(isRestorePending\(databaseFile\)\)[\s\S]*openDatabase\(databaseFile/);
  assert.match(provider, /File\("\$\{databaseFile\.absolutePath\}\.backup"\)\.exists\(\)/);
  assert.match(provider, /File\("\$\{databaseFile\.absolutePath\}\.restore-in-progress"\)\.exists\(\)/);
  assert.doesNotMatch(worker, /DatabaseMaintenanceLock|tryLock\(/, 'Never hold the file lease through NAS network I/O');
});

test('all native worker entry points share a guard before snapshot, upload and status writes', () => {
  const work = template.slice(template.indexOf('override suspend fun doWork()'), template.indexOf('private fun hasBackupData'));
  assert.ok(work.indexOf('backupInProgress.compareAndSet(false, true)') < work.indexOf('AutoDatabaseBackupScheduler.writeStatus'));
  assert.match(work, /if \(!backupInProgress\.compareAndSet\(false, true\)\) \{[\s\S]*?return retryWithinLimit\(\)/);
  assert.match(work, /finally \{\s*backupInProgress\.set\(false\)\s*\}/);
  assert.match(template.slice(template.indexOf('companion object {', template.indexOf('private fun urlEncode'))), /backupInProgress = AtomicBoolean\(false\)/);
});

test('native retries are bounded per execution without disabling periodic, daily or startup recovery', () => {
  const retry = worker.slice(worker.indexOf('private fun retryWithinLimit'), worker.indexOf('private data class UploadedBackup'));
  assert.match(template, /private const val MAX_RETRY_COUNT = 3/);
  assert.match(retry, /if \(runAttemptCount < MAX_RETRY_COUNT\) \{\s*return Result\.retry\(\)/);
  assert.match(retry, /return Result\.failure\(\)/);
  assert.equal((template.match(/Result\.retry\(\)/g) || []).length, 1, 'All retries must use the bounded helper');
  assert.match(template, /catch \(error: Exception\) \{[\s\S]*?writeStatus\([\s\S]*?"failed"[\s\S]*?retryWithinLimit\(\)/);
  assert.doesNotMatch(retry, /cancel|markSuccess|markNoData|SharedPreferences|remove/);
  const scheduler = template.slice(0, template.indexOf('class AutoDatabaseBackupWorker('));
  assert.match(scheduler, /fun schedule\(context: Context\) \{\s*scheduleDailyAlarm\(context\)\s*scheduleClosingBackup\(context\)\s*enqueuePeriodicBackup\(context\)/);
  assert.match(scheduler, /PERIODIC_BACKUP_INTERVAL_MINUTES = 6L \* 60L/);
  assert.match(scheduler, /ExistingPeriodicWorkPolicy\.UPDATE/);
  assert.match(scheduler, /setRequiredNetworkType\(NetworkType\.CONNECTED\)/);
  assert.match(scheduler, /setBackoffCriteria\(BackoffPolicy\.EXPONENTIAL, 30, TimeUnit\.MINUTES\)/);
});

test('closing backup has its own 18:00 Beijing alarm and keeps queued work across repeat triggers', () => {
  assert.match(template, /CLOSING_HOUR_BEIJING = 18/);
  assert.match(template, /BEIJING_TIME_ZONE: TimeZone = TimeZone.getTimeZone\("Asia\/Shanghai"\)/);
  const codes = template.match(/REQUEST_CODE = (\d+)\s+private const val CLOSING_REQUEST_CODE = (\d+)/);
  assert.ok(codes);
  const [, dailyCode, closingCode] = codes;
  assert.notEqual(dailyCode, closingCode);
  const closing = template.slice(template.indexOf('fun scheduleClosingBackup('), template.indexOf('fun todayBeijing('));
  assert.match(closing, /if \(next\.timeInMillis <= now\) next\.add\(Calendar\.DAY_OF_MONTH, 1\)/);
  assert.match(closing, /setAndAllowWhileIdle\(AlarmManager\.RTC_WAKEUP, next\.timeInMillis, pendingIntent\)/);
  assert.match(closing, /getPendingClosingSlot\(context, now\) != null\) enqueueBackup\(context, closing = true\)/);
  assert.match(template, /ACTION_RUN_CLOSING_BACKUP -> AutoDatabaseBackupScheduler\.scheduleClosingBackup\(context\)/);
  assert.match(template, /if \(closing\) CLOSING_WORK_NAME else UNIQUE_WORK_NAME/);
  assert.match(template, /if \(closing\) ExistingWorkPolicy\.KEEP else ExistingWorkPolicy\.REPLACE/);
});

test('closing backup can pass the six-hour gate but still skips an already covered or empty database', () => {
  const work = template.slice(template.indexOf('override suspend fun doWork()'), template.indexOf('private fun retryWithinLimit'));
  assert.match(work, /closingOnly && closingSlot == null\) return Result\.success\(\)/);
  assert.match(work, /val forceBackup = !closingOnly &&/);
  assert.match(work, /\(backedUpToday \|\| closingOnly\) &&\s*!AutoDatabaseBackupScheduler\.hasDatabaseChangedSinceLastSuccess/);
  assert.match(work, /closingSlot == null &&\s*backedUpToday &&\s*!AutoDatabaseBackupScheduler\.hasChangedBackupIntervalElapsed/);
  assert.match(work, /callSnapshotProvider\(applicationContext, "state"\)[\s\S]*?state\.getBoolean\("restorePending"\)[\s\S]*?val backupSnapshot = uploadBackup\(/);
  assert.match(work, /val source = callSnapshotProvider\(applicationContext, "source"\)[\s\S]*?if \(effectiveUrl == null\) \{[\s\S]*?markClosingSlotHandled\(applicationContext, closingSlot\)[\s\S]*?return Result\.success\(\)/);
});

test('a missed or changed closing snapshot leaves its slot pending until a valid result', () => {
  const slot = template.slice(template.indexOf('fun getPendingClosingSlot('), template.indexOf('fun writeStatus('));
  assert.match(slot, /closing\.timeInMillis > now\) closing\.add\(Calendar\.DAY_OF_MONTH, -1\)/);
  assert.match(slot, /getLong\(LAST_HANDLED_CLOSING_SLOT_KEY, -1L\)/);
  assert.match(slot, /slot\.takeIf \{ it > lastHandled \}/);
  const success = template.slice(template.indexOf('fun markSuccess('), template.indexOf('fun requestBackup('));
  assert.match(success, /closingSlot\?\.let \{ editor\.putLong\(LAST_HANDLED_CLOSING_SLOT_KEY, it\) \}/);
  const result = template.slice(template.indexOf('val backupSnapshot = uploadBackup('), template.indexOf('private fun retryWithinLimit'));
  assert.match(result, /coveredClosingSlot = closingSlot\?\.takeIf \{[\s\S]*?callSnapshotProvider\(applicationContext, "state"\)\.getString\("signature"\)[\s\S]*?backupSnapshot\.sourceSignature != null &&\s*backupSnapshot\.sourceSignature == currentSignature/);
  assert.match(result, /markSuccess\([\s\S]*?coveredClosingSlot\s*\)/);
  assert.match(result, /closingSlot != null && coveredClosingSlot == null\) retryWithinLimit\(\)/);
});

test('native backup keeps remote sequence names separate from per-execution snapshot ownership and cleanup', () => {
  const snapshot = provider.slice(provider.indexOf('private fun createDatabaseSnapshot'), provider.indexOf('private fun readEffectiveUpdateServer'));
  const upload = worker.slice(worker.indexOf('private fun uploadBackup'), worker.indexOf('private class NasHttpFailure'));
  assert.match(template, /"snapshot-\$id\.db"/);
  assert.match(upload, /val snapshotId = UUID\.randomUUID\(\)\.toString\(\)[\s\S]*?snapshotFile\(applicationContext, snapshotId\)/);
  assert.match(upload, /return UploadedBackup\(current\.getString\("signature"\), fileName\)/);
  assert.match(upload, /if \(!remoteFileExists\(server, target\)\) \{\s*val current = snapshot\.value/);
  assert.match(template, /fileName = backupSnapshot\.remoteFileName/);
  assert.match(snapshot, /catch \(error: Exception\) \{\s*backupFile\.delete\(\)\s*throw error/);
  assert.match(upload, /finally \{[\s\S]*?backupFile\.exists\(\) && !backupFile\.delete\(\)/);
  assert.match(template, /\$\{appName\}_\$\{date\}_\$\{sequence\.toString\(\)\.padStart\(2, '0'\)\}\.db/);
});

const snapshotSchemaQuery = template.slice(template.indexOf('private fun readDatabaseSchema'),
  template.indexOf('private fun validateDatabaseSnapshot')).match(/"(SELECT [^"\n]+)"/)?.[1];
const snapshotIntegrityQuery = template.slice(template.indexOf('private fun validateDatabaseSnapshot'),
  template.indexOf('private fun createDatabaseSnapshot')).match(/"(PRAGMA [^"\n]+)"/)?.[1];

test('native snapshot validation is read-only and completes before returning a file for upload', () => {
  assert.equal(snapshotSchemaQuery,
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name, tbl_name");
  assert.equal(snapshotIntegrityQuery, 'PRAGMA integrity_check');
  const validation = template.slice(template.indexOf('private fun validateDatabaseSnapshot'),
    template.indexOf('private fun createDatabaseSnapshot'));
  assert.match(validation, /openDatabase\(backupFile, SQLiteDatabase\.OPEN_READONLY\)/);
  assert.match(validation, /!cursor\.moveToFirst\(\)[\s\S]*?!= "ok"[\s\S]*?cursor\.moveToNext\(\)/);
  assert.match(validation, /readDatabaseSchema\(snapshot\) != expectedSchema/);
  assert.match(template, /sql = if \(cursor\.isNull\(3\)\) null else cursor\.getString\(3\)/);
  const snapshot = provider.slice(provider.indexOf('private fun createDatabaseSnapshot'),
    provider.indexOf('private fun readEffectiveUpdateServer'));
  const vacuum = snapshot.indexOf('database.execSQL("VACUUM INTO');
  assert.ok(vacuum > 0 && snapshot.indexOf('readDatabaseSchema(database)') < vacuum);
  assert.ok(vacuum < snapshot.indexOf('validateDatabaseSnapshot(backupFile, expectedSchema)'));
  assert.ok(snapshot.indexOf('validateDatabaseSnapshot(backupFile, expectedSchema)') < snapshot.indexOf('return openDatabase(backupFile'));
  assert.match(snapshot, /validateDatabaseSnapshot\(backupFile, expectedSchema\)[\s\S]*?catch \(error: Exception\) \{\s*backupFile\.delete\(\)\s*throw error/);
  assert.doesNotMatch(validation, /OPEN_READWRITE|execSQL|COUNT\(\*\)|rootpage/);
});

test('legacy JSON expression indexes are removed before native-compatible snapshots are created', () => {
  assert.match(databaseSource,
    /DROP INDEX IF EXISTS idx_\$\{table\}_package_identity/);
  assert.match(databaseSource, /DROP INDEX IF EXISTS idx_unpack_root_identity/);
  assert.match(databaseSource, /DROP INDEX IF EXISTS idx_unpack_parent_identity/);
  assert.doesNotMatch(databaseSource,
    /CREATE INDEX IF NOT EXISTS idx_\$\{table\}_package_identity/);
  assert.doesNotMatch(databaseSource,
    /CREATE INDEX IF NOT EXISTS idx_unpack_(?:root|parent)_identity/);

  withSnapshotFixture(({ source, snapshotPath, create }) => {
    const identityTables = [
      'materials',
      'unpack_records',
      'inbound_records',
      'inventory_check_records',
      'sales_return_records',
    ];
    for (const table of identityTables) {
      source.exec(`CREATE TABLE [${table}] (package_key TEXT, root_package_key TEXT, parent_package_key TEXT)`);
      source.exec(`CREATE INDEX idx_${table}_package_identity ON [${table}] (
        CASE WHEN json_valid(package_key) THEN COALESCE(json_extract(package_key, '$[1]'), package_key) ELSE package_key END
      )`);
    }
    source.exec(`
      CREATE INDEX idx_unpack_root_identity ON [unpack_records] (
        CASE WHEN json_valid(root_package_key) THEN COALESCE(json_extract(root_package_key, '$[1]'), root_package_key) ELSE root_package_key END
      );
      CREATE INDEX idx_unpack_parent_identity ON [unpack_records] (
        CASE WHEN json_valid(parent_package_key) THEN COALESCE(json_extract(parent_package_key, '$[1]'), parent_package_key) ELSE parent_package_key END
      );
    `);

    for (const table of identityTables) source.exec(`DROP INDEX IF EXISTS idx_${table}_package_identity`);
    source.exec('DROP INDEX IF EXISTS idx_unpack_root_identity; DROP INDEX IF EXISTS idx_unpack_parent_identity');

    const expectedSchema = source.prepare(snapshotSchemaQuery).all();
    assert.doesNotMatch(JSON.stringify(expectedSchema), /json_valid|json_extract/);
    create();
    validatedSnapshot(snapshotPath, expectedSchema);
  });
});

test('plain package match indexes can be snapshotted without the application trigger functions', () => {
  withSnapshotFixture(({ source, sourcePath, snapshotPath }) => {
    // Simulate JSON functions absent from a native SQLite connection. The source
    // writes use this function, while the worker only copies the stored result.
    source.function('app_package_identity', key => key.toLowerCase());
    source.exec(`
      CREATE TABLE packages (package_key TEXT, match_package_key);
      CREATE INDEX idx_package_match ON packages (match_package_key);
      CREATE TRIGGER refresh_package_match AFTER INSERT ON packages BEGIN
        UPDATE packages SET match_package_key = app_package_identity(new.package_key) WHERE rowid = new.rowid;
      END;
      INSERT INTO packages (package_key) VALUES ('HLS:EXAMPLE');
    `);
    const worker = new DatabaseSync(sourcePath);
    try {
      assert.throws(() => worker.prepare("SELECT app_package_identity('test')"), /no such function/);
      worker.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`);
    } finally { worker.close(); }

    validatedSnapshot(snapshotPath, source.prepare(snapshotSchemaQuery).all());
    const snapshot = new DatabaseSync(snapshotPath, { readOnly: true });
    try {
      assert.equal(snapshot.prepare('SELECT match_package_key FROM packages').get().match_package_key, 'hls:example');
    } finally { snapshot.close(); }
  });
});

// Execute the native validator's SQL against independent real SQLite files.
// This verifies snapshot semantics; it is not an Android device/WorkManager test.
function validatedSnapshot(snapshotPath, expectedSchema) {
  const snapshot = new DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const integrity = snapshot.prepare(snapshotIntegrityQuery).all();
    assert.deepEqual(integrity.map(row => String(row.integrity_check).trim().toLowerCase()), ['ok']);
    assert.deepEqual(snapshot.prepare(snapshotSchemaQuery).all(), expectedSchema);
    return snapshot.prepare('SELECT id, quantity FROM [业务记录] ORDER BY id').all();
  } finally { snapshot.close(); }
}

function withSnapshotFixture(run) {
  const prefix = path.join(os.tmpdir(), 'chipmunks-native-snapshot-');
  const directory = fs.mkdtempSync(prefix);
  const sourcePath = path.join(directory, 'source.db');
  const snapshotPath = path.join(directory, 'snapshot.db');
  const source = new DatabaseSync(sourcePath);
  try {
    source.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
      CREATE TABLE [业务记录] (id TEXT PRIMARY KEY, quantity INTEGER NOT NULL);
      CREATE TABLE [审计记录] (entry_id TEXT PRIMARY KEY);
      CREATE INDEX quantity_lookup ON [业务记录] (quantity);
      CREATE TRIGGER record_audit AFTER INSERT ON [业务记录]
        BEGIN INSERT INTO [审计记录] (entry_id) VALUES (new.id); END;
      CREATE VIEW quantity_view AS SELECT id, quantity FROM [业务记录];
      INSERT INTO [业务记录] (id, quantity) VALUES ('A', 100), ('B', 200);`);
    const expectedSchema = source.prepare(snapshotSchemaQuery).all();
    run({ source, sourcePath, snapshotPath, expectedSchema,
      create: () => source.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`) });
  } finally {
    source.close();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.resolve(directory).startsWith(path.resolve(prefix)), 'Cleanup must stay in the created fixture');
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('snapshot SQL preserves committed WAL rows, every schema object and a standalone file', () => {
  withSnapshotFixture(({ sourcePath, snapshotPath, expectedSchema, create }) => {
    assert.ok(fs.statSync(`${sourcePath}-wal`).size > 0);
    create();
    const beforeValidation = fs.readFileSync(snapshotPath);
    const rows = validatedSnapshot(snapshotPath, expectedSchema);
    assert.deepEqual(rows.map(row => [row.id, row.quantity]), [['A', 100], ['B', 200]]);
    assert.ok(expectedSchema.some(row => row.type === 'index'));
    assert.ok(expectedSchema.some(row => row.type === 'trigger'));
    assert.ok(expectedSchema.some(row => row.type === 'view'));
    assert.equal(fs.existsSync(`${snapshotPath}-wal`), false);
    assert.deepEqual(fs.readFileSync(snapshotPath), beforeValidation, 'Read-only validation must not rewrite the snapshot');
  });
});

test('snapshot validation rejects a valid SQLite file that lost a table, index, trigger or view', () => {
  for (const sql of ['DROP TABLE [审计记录]', 'DROP INDEX quantity_lookup', 'DROP TRIGGER record_audit', 'DROP VIEW quantity_view']) {
    withSnapshotFixture(({ snapshotPath, expectedSchema, create }) => {
      create();
      const modified = new DatabaseSync(snapshotPath);
      try { modified.exec(sql); } finally { modified.close(); }
      assert.throws(() => validatedSnapshot(snapshotPath, expectedSchema));
    });
  }
});

test('snapshot validation rejects a nonempty corrupt file before it could be uploaded', () => {
  withSnapshotFixture(({ snapshotPath, expectedSchema, create }) => {
    create();
    const contents = fs.readFileSync(snapshotPath);
    contents.fill(0, 0, 16);
    fs.writeFileSync(snapshotPath, contents);
    assert.ok(fs.statSync(snapshotPath).size > 0);
    assert.throws(() => validatedSnapshot(snapshotPath, expectedSchema));
  });
});

test('snapshot validation rejects actual integrity_check errors when index entries are damaged', () => {
  withSnapshotFixture(({ snapshotPath, expectedSchema, create }) => {
    create();
    const locate = new DatabaseSync(snapshotPath, { readOnly: true });
    let rootPage;
    let pageSize;
    try {
      rootPage = locate.prepare("SELECT rootpage FROM sqlite_master WHERE name='quantity_lookup'").get().rootpage;
      pageSize = locate.prepare('PRAGMA page_size').get().page_size;
    } finally { locate.close(); }
    // Deliberately damage only this fixture's two-entry leaf index, leaving table rows/schema readable.
    const contents = fs.readFileSync(snapshotPath);
    const indexPageOffset = (rootPage - 1) * pageSize;
    assert.equal(contents[indexPageOffset], 0x0a, 'The tiny fixture index must have one leaf page');
    contents.writeUInt16BE(0, indexPageOffset + 3);
    fs.writeFileSync(snapshotPath, contents);
    const inspect = new DatabaseSync(snapshotPath, { readOnly: true });
    try {
      const messages = inspect.prepare(snapshotIntegrityQuery).all().map(row => row.integrity_check);
      assert.ok(messages.some(message => message !== 'ok'));
      assert.deepEqual(inspect.prepare(snapshotSchemaQuery).all(), expectedSchema);
    } finally { inspect.close(); }
    assert.throws(() => validatedSnapshot(snapshotPath, expectedSchema));
  });
});

test('native backup routes a migrated snapshot from its own NAS configuration', () => {
  const mirror = read('utils/nativeNasBackupConfig.ts');
  const location = mirror.match(/NATIVE_NAS_BACKUP_CONFIG_FILE = '([^']+)'/)?.[1];
  assert.equal(location, 'auto-db-backup/server-config.json');
  assert.ok(provider.includes(`File(requireNotNull(context).filesDir, "${location}")`));
  assert.match(template, /val effectiveUrl = source\.getString\("server"\)/);
  assert.match(template, /WebDavServer\.from\(effectiveUrl\)/);
  assert.match(worker, /result\.getString\("server"\) != effectiveUrl/);
  assert.match(provider, /putString\("server", readEffectiveUpdateServer\(snapshot\)\)/);
  assert.match(worker, /callSnapshotProvider\(applicationContext, "route"\)\.getString\("server"\) != effectiveUrl[\s\S]*putFile\(server, target, backupFile\)/);
  const reader = provider.slice(provider.indexOf('private fun readEffectiveUpdateServer'), provider.indexOf('companion object'));
  assert.match(reader, /readConfigValue\(database, PORTABLE_SETTINGS_MARKER\) == "1"/);
  assert.match(reader, /return serverUrl\.ifEmpty \{ DEFAULT_UPDATE_SERVER \}[\s\S]*return readLegacyUpdateServerMirror\(\)/);
  assert.match(reader, /if \(!configFile\.exists\(\)\) return DEFAULT_UPDATE_SERVER/);
  assert.match(reader, /config\.optInt\("version"\) != 1/);
  assert.match(reader, /uri\.scheme\?\.lowercase\(Locale.US\) !in listOf\("http", "https"\)/);
  assert.match(reader, /catch \(_: Exception\) \{[\s\S]*throw IllegalStateException\("NAS 后台配置无法读取/);
  assert.equal((reader.match(/return DEFAULT_UPDATE_SERVER/g) || []).length, 1);
  assert.match(mirror, /await FileSystem\.writeAsStringAsync\(temporary/);
  assert.match(mirror, /await FileSystem\.moveAsync\(\{ from: temporary, to: destination \}\)/);
  assert.doesNotMatch(mirror, /deleteAsync\(destination/);
});

test('native credential decoding preserves literal plus and does not log the destination URL', () => {
  assert.match(template, /URLDecoder\.decode\(it\.replace\("\+", "%2B"\)/);
  assert.doesNotMatch(template, /Log\.[a-z]+\([^\n]*\$(?:backupFileUrl|serverUrl|rawUrl)/);
});

test('native and foreground use the same trusted directories, route order and conditional create', () => {
  const routes = read('utils/apkUpdateRoutes.ts');
  for (const [nativeKey, jsKey] of [['DIRECT', 'primaryBaseUrl'], ['RELAY', 'fallbackBaseUrl']]) {
    const endpoint = routes.match(new RegExp(jsKey + ": '([^']+)'"))?.[1];
    assert.ok(endpoint);
    assert.ok(template.includes(`private const val ${nativeKey} = "${endpoint}"`));
  }
  assert.match(template, /query\.isNotEmpty\(\) \|\| cleanBaseUrl !in listOf\(DIRECT, RELAY\)\) return listOf\(this\)/);
  assert.match(template, /return listOf\(copy\(cleanBaseUrl = DIRECT,[^\n]+copy\(cleanBaseUrl = RELAY,/);
  assert.match(template, /setRequestProperty\("If-None-Match", "\*"\)/);
  assert.match(template, /instanceFollowRedirects = false/);
});

test('native backup uses the current database filename and physical business table names', () => {
  assert.ok(template.includes(`"SQLite/${databaseFile}"`));
  assert.ok(logicalTables.length >= 5);
  assert.deepEqual(nativeTables, logicalTables.map(name => tables[name]));
});

test('every database table has an explicit backup classification, including both binding tables', () => {
  assert.ok(createdSchemaTables.size > 0, 'No CREATE TABLE statements were discovered');
  assert.deepEqual([...createdSchemaTables].sort(), Object.keys(tables).sort(),
    'Every CREATE TABLE must have a physical-name mapping and explicit backup classification');
  assert.deepEqual(Object.keys(classification).sort(), Object.keys(tables).sort());
  for (const kind of Object.values(classification)) assert.ok(['business', 'configuration', 'supporting'].includes(kind));
  assert.equal(classification.inventory_bindings, 'business');
  assert.equal(classification.inventory_binding_versions, 'business');
  assert.equal(classification.system_config, 'configuration');
});

test('retired placeholder definitions are optional and do not affect business-data backup detection', () => withFixture(async db => {
  assert.equal(tables.custom_fields, undefined, 'Retired definitions must not remain in the active schema');
  assert.equal(classification.custom_fields, undefined);
  assert.equal(createdSchemaTables.has('custom_fields'), false);
  // Old databases can reach the native worker before the JS migration runs.
  // Neither spelling of the obsolete definitions may trigger or block backup.
  for (const name of ['custom_fields', '规则占位字段']) {
    db.exec(`CREATE TABLE [${name}] (id TEXT)`);
    db.prepare(`INSERT INTO [${name}] (id) VALUES (?)`).run('legacy-placeholder-definition');
  }
  assert.equal(hasNativeBusinessData(db), false);
  assert.equal(await jsProbe(db)(), false);
  assert.equal(await jsProbe(db, { custom_fields: [{ id: 'legacy-web-definition' }] })(), false);
  db.prepare(`INSERT INTO [${tables.inventory_bindings}] (id) VALUES (?)`).run('real-material-binding');
  assert.equal(hasNativeBusinessData(db), true);
  assert.equal(await jsProbe(db)(), true);
}));

for (const logical of logicalTables) {
  test(`native, JS and Web backup guards detect a database containing only ${logical}`, () => withFixture(async db => {
    db.prepare(`INSERT INTO [${tables[logical]}] (id) VALUES (?)`).run('backup-regression-test');
    assert.equal(hasNativeBusinessData(db), true);
    assert.equal(await jsProbe(db)(), true);
    assert.equal(await jsProbe(db, { [logical]: [{ id: 'web-backup-test' }] })(), true);
  }));
}

test('empty databases and configuration/supporting-only databases remain skipped', () => withFixture(async db => {
  assert.equal(hasNativeBusinessData(db), false);
  assert.equal(await jsProbe(db)(), false);
  assert.equal(await jsProbe(db, {})(), false);
  const mockTables = {};
  for (const [logical, kind] of Object.entries(classification)) {
    if (kind === 'business') continue;
    db.prepare(`INSERT INTO [${tables[logical]}] (id) VALUES (?)`).run(`${kind}-only`);
    mockTables[logical] = [{ id: `${kind}-only` }];
  }
  assert.equal(hasNativeBusinessData(db), false);
  assert.equal(await jsProbe(db)(), false);
  assert.equal(await jsProbe(db, mockTables)(), false);
}));

test('a database whose tables have not been created is safely skipped', () => {
  const db = new DatabaseSync(':memory:');
  try { assert.equal(hasNativeBackupData(db), false); } finally { db.close(); }
});

test('new and legacy databases are eligible when they have saved configuration', () => withFixture(async db => {
  assert.deepEqual(configurationTables, [tables.warehouses, tables.qr_rule_folders]);
  const configRows = () => db.prepare(`SELECT key, value FROM [${tables.system_config}]`).all();
  const rows = logical => db.prepare(`SELECT * FROM [${tables[logical]}]`).all();
  const config = db.prepare(`INSERT INTO [${tables.system_config}] (key, value) VALUES (?, ?)`);
  const rule = db.prepare(`INSERT INTO [${tables.qr_code_rules}] (id, created_at, updated_at) VALUES (?, ?, ?)`);
  const jsBackupProbe = createJsBackupDataProbe(jsProbe(db),
    async () => configRows().some(({ key, value }) => {
      const setting = value?.trim();
      return (nativePortableKeys.includes(key) || /^(relabel_job_v1|inbound_scan_records|inbound_pending_data):/.test(key))
        && Boolean(setting && !['[]', '{}', 'null'].includes(setting)
          && (key !== '@update_server_url' || setting !== fakeBuildDefault));
    }),
    async () => rows('warehouses'), async () => rows('qr_rule_folders'), async () => rows('qr_code_rules'));
  const expectEligible = async expected => {
    assert.equal(hasNativeBackupData(db), expected);
    assert.equal(await jsBackupProbe(), expected);
  };

  rule.run('default_jihai', '2026-01-01', '2026-01-01');
  config.run('install_id', 'test-install');
  config.run('portable_pda_settings_v1', '1');
  config.run('@update_server_url', fakeBuildDefault);
  config.run('@sync_config', null);
  config.run('@settings_outbound_warehouse_order_rules', '{}');
  config.run('@outbound_scan_records', '[]');
  await expectEligible(false);

  config.run('@settings_sound_enabled', 'false');
  await expectEligible(true);
  db.exec(`DELETE FROM [${tables.system_config}]`);
  await expectEligible(false);

  config.run('relabel_job_v1:test', '{"state":"ready"}');
  await expectEligible(true);
  db.exec(`DELETE FROM [${tables.system_config}]`);

  config.run('inbound_pending_data:warehouse', '{"quantity":1}');
  await expectEligible(true);
  db.exec(`DELETE FROM [${tables.system_config}]`);

  db.prepare(`UPDATE [${tables.qr_code_rules}] SET updated_at = ? WHERE id = 'default_jihai'`).run('2026-01-02');
  await expectEligible(true);
  db.exec(`DELETE FROM [${tables.qr_code_rules}]`);
  rule.run('legacy-custom', null, null);
  await expectEligible(true);
  db.exec(`DELETE FROM [${tables.qr_code_rules}]`);
  await expectEligible(false);

  db.prepare(`INSERT INTO [${tables.warehouses}] (id) VALUES (?)`).run('legacy-warehouse');
  await expectEligible(true);
}));

test('JavaScript business-data SQL responds to new rows without a cached empty result', () => withFixture(async db => {
  const probe = jsProbe(db);
  assert.equal(await probe(), false);
  db.prepare(`INSERT INTO [${tables.inbound_records}] (id) VALUES (?)`).run('persisted-inbound');
  assert.equal(await probe(), true);
}));

test('JavaScript probe failures propagate instead of falsely treating valuable data as absent', async () => {
  const expected = new Error('database is locked');
  const probe = createJsBusinessProbe(false, {}, () => ({ getFirstAsync: async () => { throw expected; } }),
    (_label, operation) => operation(), { error: () => { /* This test asserts the expected rejection directly. */ } });
  await assert.rejects(probe, error => error === expected);
});
