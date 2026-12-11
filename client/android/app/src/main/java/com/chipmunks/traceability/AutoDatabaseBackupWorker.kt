package com.chipmunks.traceability

import android.app.AlarmManager
import android.app.Application
import android.app.PendingIntent
import android.content.ContentProvider
import android.content.ContentValues
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabaseCorruptException
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.chipmunks.traceability.databasemaintenance.DatabaseMaintenanceLock
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONObject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val DATABASE_BACKUP_PROCESS = ":warehouse_db_backup"
private const val SNAPSHOT_PROVIDER_SUFFIX = ".warehouse-database-snapshot"

internal fun isDatabaseBackupProcess(context: Context): Boolean =
  Application.getProcessName() == context.packageName + DATABASE_BACKUP_PROCESS

private fun snapshotFile(context: Context, id: String): File =
  File(File(context.cacheDir, "auto-db-backup"), "snapshot-$id.db")

private fun callSnapshotProvider(context: Context, method: String, arg: String? = null): Bundle {
  val result = context.contentResolver.call(context.packageName + SNAPSHOT_PROVIDER_SUFFIX, method, arg, null)
    ?: throw IllegalStateException("数据库快照服务未返回结果")
  result.getString("error")?.let { throw IllegalStateException(it) }
  if (method != "state" && result.getBoolean("restorePending")) {
    throw IllegalStateException("数据库还原正在进行，将重试备份")
  }
  return result
}

object AutoDatabaseBackupScheduler {
  private const val UNIQUE_WORK_NAME = "auto_database_backup"
  private const val CLOSING_WORK_NAME = "auto_database_backup_closing"
  private const val PERIODIC_WORK_NAME = "auto_database_backup_periodic"
  private const val PERIODIC_BACKUP_INTERVAL_MINUTES = 6L * 60L
  private const val MIN_CHANGED_BACKUP_INTERVAL_MINUTES = 6L * 60L
  private const val REQUEST_CODE = 5121091
  private const val CLOSING_REQUEST_CODE = 5121092
  private const val CLOSING_HOUR_BEIJING = 18
  private const val PREFS_NAME = "auto_database_backup"
  private const val LAST_SUCCESS_FILE_KEY = "last_success_file_name"
  private const val LAST_SUCCESS_DATE_KEY = "last_success_date"
  private const val LAST_SUCCESS_AT_MS_KEY = "last_success_at_ms"
  private const val LAST_SUCCESS_DATABASE_MODIFIED_KEY = "last_success_database_modified"
  private const val LAST_SUCCESS_DATABASE_SIZE_KEY = "last_success_database_size"
  private const val LAST_SUCCESS_DATABASE_SIGNATURE_KEY = "last_success_database_signature"
  private const val FORCE_NEXT_BACKUP_KEY = "force_next_backup"
  private const val LAST_NO_DATA_DATE_KEY = "last_no_data_date"
  private const val LAST_HANDLED_CLOSING_SLOT_KEY = "last_handled_closing_slot_ms"
  val ACTION_RUN_BACKUP = "${BuildConfig.APPLICATION_ID}.AUTO_DATABASE_BACKUP"
  val ACTION_RUN_CLOSING_BACKUP = "${BuildConfig.APPLICATION_ID}.AUTO_DATABASE_CLOSING_BACKUP"
  private val BEIJING_TIME_ZONE: TimeZone = TimeZone.getTimeZone("Asia/Shanghai")

  fun schedule(context: Context) {
    scheduleDailyAlarm(context)
    scheduleClosingBackup(context)
    enqueuePeriodicBackup(context)
    if (shouldForceNextBackup(context)) {
      enqueueBackup(context)
      return
    }

    val today = todayBeijing()
    if (getLastSuccessDate(context) != today) {
      enqueueBackup(context)
      return
    }

    val databaseFile = getDatabaseFile(context)
    if (
      databaseFile.exists() &&
      hasDatabaseChangedSinceLastSuccess(context, databaseFile) &&
      hasChangedBackupIntervalElapsed(context)
    ) {
      enqueueBackup(context)
    }
  }

  fun enqueueBackup(context: Context, closing: Boolean = false) {
    val workName = if (closing) CLOSING_WORK_NAME else UNIQUE_WORK_NAME
    val request = OneTimeWorkRequestBuilder<AutoDatabaseBackupWorker>()
      .addTag(workName)
      .setConstraints(backupConstraints())
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.MINUTES)
      .build()

    WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
      workName,
      if (closing) ExistingWorkPolicy.KEEP else ExistingWorkPolicy.REPLACE,
      request
    )
  }

  fun isClosingBackupRequest(tags: Set<String>): Boolean = CLOSING_WORK_NAME in tags

  private fun enqueuePeriodicBackup(context: Context) {
    val request = PeriodicWorkRequestBuilder<AutoDatabaseBackupWorker>(
      PERIODIC_BACKUP_INTERVAL_MINUTES,
      TimeUnit.MINUTES
    )
      .setConstraints(backupConstraints())
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.MINUTES)
      .build()

    WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
      PERIODIC_WORK_NAME,
      ExistingPeriodicWorkPolicy.UPDATE,
      request
    )
  }

  private fun backupConstraints(): Constraints {
    return Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()
  }

  fun getLastSuccessDate(context: Context): String? {
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(LAST_SUCCESS_DATE_KEY, null)
  }

  fun markSuccess(
    context: Context,
    date: String,
    databaseFile: File,
    sourceSignature: String?,
    fileName: String,
    closingSlot: Long?
  ) {
    val editor = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(LAST_SUCCESS_DATE_KEY, date)
      .putString(LAST_SUCCESS_FILE_KEY, fileName)
      .putLong(LAST_SUCCESS_AT_MS_KEY, System.currentTimeMillis())
      .remove(FORCE_NEXT_BACKUP_KEY)

    if (sourceSignature == null) {
      editor
        .putLong(LAST_SUCCESS_DATABASE_MODIFIED_KEY, -1L)
        .putLong(LAST_SUCCESS_DATABASE_SIZE_KEY, -1L)
        .remove(LAST_SUCCESS_DATABASE_SIGNATURE_KEY)
    } else {
      editor
        .putLong(LAST_SUCCESS_DATABASE_MODIFIED_KEY, databaseFile.lastModified())
        .putLong(LAST_SUCCESS_DATABASE_SIZE_KEY, databaseFile.length())
        .putString(LAST_SUCCESS_DATABASE_SIGNATURE_KEY, sourceSignature)
      closingSlot?.let { editor.putLong(LAST_HANDLED_CLOSING_SLOT_KEY, it) }
    }

    editor.commit()
  }

  fun requestBackup(context: Context, force: Boolean = false) {
    if (force) {
      markForceNextBackup(context)
    }
    enqueueBackup(context)
  }

  fun requestBackupOnNextSchedule(context: Context) {
    markForceNextBackup(context)
  }

  fun shouldForceNextBackup(context: Context): Boolean {
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getBoolean(FORCE_NEXT_BACKUP_KEY, false)
  }

  private fun markForceNextBackup(context: Context) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putBoolean(FORCE_NEXT_BACKUP_KEY, true)
      .commit()
  }

  fun getDatabaseFile(context: Context): File {
    return File(context.filesDir, "SQLite/palm_warehouse_v2.db")
  }

  fun hasDatabaseChangedSinceLastSuccess(context: Context, databaseFile: File): Boolean {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val lastSignature = prefs.getString(LAST_SUCCESS_DATABASE_SIGNATURE_KEY, null)
    if (lastSignature != null) {
      return getDatabaseSignature(databaseFile) != lastSignature
    }

    val lastModified = prefs.getLong(LAST_SUCCESS_DATABASE_MODIFIED_KEY, -1L)
    val lastSize = prefs.getLong(LAST_SUCCESS_DATABASE_SIZE_KEY, -1L)
    if (lastModified < 0L || lastSize < 0L) {
      return true
    }

    return databaseFile.lastModified() != lastModified || databaseFile.length() != lastSize
  }

  fun hasChangedBackupIntervalElapsed(context: Context): Boolean {
    val lastSuccessAt = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getLong(LAST_SUCCESS_AT_MS_KEY, -1L)

    if (lastSuccessAt < 0L) {
      return true
    }

    return System.currentTimeMillis() - lastSuccessAt >=
      TimeUnit.MINUTES.toMillis(MIN_CHANGED_BACKUP_INTERVAL_MINUTES)
  }

  fun getDatabaseSignature(databaseFile: File): String {
    return listOf(
      databaseFile,
      File("${databaseFile.absolutePath}-wal")
    ).joinToString("|") { file ->
      if (file.exists()) {
        "${file.name}:${file.lastModified()}:${file.length()}"
      } else {
        "${file.name}:missing"
      }
    }
  }

  fun getLastNoDataDate(context: Context): String? {
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(LAST_NO_DATA_DATE_KEY, null)
  }

  fun markNoData(context: Context, date: String) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(LAST_NO_DATA_DATE_KEY, date)
      .remove(FORCE_NEXT_BACKUP_KEY)
      .commit()
  }

  fun getPendingClosingSlot(context: Context, now: Long = System.currentTimeMillis()): Long? {
    val closing = beijingClockAtHour(now, CLOSING_HOUR_BEIJING)
    if (closing.timeInMillis > now) closing.add(Calendar.DAY_OF_MONTH, -1)
    val slot = closing.timeInMillis
    val lastHandled = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getLong(LAST_HANDLED_CLOSING_SLOT_KEY, -1L)
    return slot.takeIf { it > lastHandled }
  }

  fun markClosingSlotHandled(context: Context, slot: Long?) {
    if (slot == null) return
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putLong(LAST_HANDLED_CLOSING_SLOT_KEY, slot)
      .commit()
  }

  fun writeStatus(
    context: Context,
    status: String,
    trigger: String,
    reason: String? = null,
    fileName: String? = null,
    errorMessage: String? = null
  ) {
    try {
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val payload = JSONObject()
        .put("source", "native-workmanager")
        .put("checkedAtMs", System.currentTimeMillis())
        .put("status", status)
        .put("trigger", trigger)

      reason?.let { payload.put("reason", it) }
      fileName?.let { payload.put("fileName", it) }
      errorMessage?.let { payload.put("errorMessage", it) }

      val lastSuccessAt = prefs.getLong(LAST_SUCCESS_AT_MS_KEY, -1L)
      if (lastSuccessAt > 0L) {
        payload.put("lastSuccessAtMs", lastSuccessAt)
      }
      prefs.getString(LAST_SUCCESS_FILE_KEY, null)?.let { payload.put("lastSuccessFileName", it) }
      prefs.getString(LAST_SUCCESS_DATE_KEY, null)?.let {
        payload.put("lastSuccessDate", it)
      }

      val statusDir = File(context.filesDir, "auto-db-backup").apply {
        mkdirs()
      }
      File(statusDir, "native-status.json").writeText(
        payload.toString(),
        StandardCharsets.UTF_8
      )
    } catch (error: Exception) {
      Log.w("AutoDbBackup", "Failed to write native backup status", error)
    }
  }

  private fun scheduleDailyAlarm(context: Context) {
    val pendingIntent = PendingIntent.getBroadcast(
      context,
      REQUEST_CODE,
      Intent(context, AutoDatabaseBackupReceiver::class.java).setAction(ACTION_RUN_BACKUP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    alarmManager.setInexactRepeating(
      AlarmManager.RTC_WAKEUP,
      nextBeijingMidnightMillis(),
      TimeUnit.DAYS.toMillis(1),
      pendingIntent
    )
  }

  private fun nextBeijingMidnightMillis(): Long {
    return beijingClockAtHour(System.currentTimeMillis(), 0).apply {
      add(Calendar.DAY_OF_MONTH, 1)
    }.timeInMillis
  }

  private fun beijingClockAtHour(now: Long, hour: Int): Calendar =
    Calendar.getInstance(BEIJING_TIME_ZONE).apply {
      timeInMillis = now
      set(Calendar.HOUR_OF_DAY, hour)
      set(Calendar.MINUTE, 0)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }

  fun scheduleClosingBackup(context: Context) {
    val now = System.currentTimeMillis()
    val next = beijingClockAtHour(now, CLOSING_HOUR_BEIJING)
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (!prefs.contains(LAST_HANDLED_CLOSING_SLOT_KEY)) {
      // Start this schedule with today's slot. A pending slot can then survive reboot and midnight.
      val previousSlot = (next.clone() as Calendar).apply { add(Calendar.DAY_OF_MONTH, -1) }
      markClosingSlotHandled(context, previousSlot.timeInMillis)
    }
    if (next.timeInMillis <= now) next.add(Calendar.DAY_OF_MONTH, 1)
    val pendingIntent = PendingIntent.getBroadcast(
      context,
      CLOSING_REQUEST_CODE,
      Intent(context, AutoDatabaseBackupReceiver::class.java).setAction(ACTION_RUN_CLOSING_BACKUP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next.timeInMillis, pendingIntent)
    if (getPendingClosingSlot(context, now) != null) enqueueBackup(context, closing = true)
  }

  fun todayBeijing(): String {
    return SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
      timeZone = BEIJING_TIME_ZONE
    }.format(Calendar.getInstance(BEIJING_TIME_ZONE).time)
  }
}

class AutoDatabaseBackupReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      AutoDatabaseBackupScheduler.ACTION_RUN_CLOSING_BACKUP -> AutoDatabaseBackupScheduler.scheduleClosingBackup(context)
      AutoDatabaseBackupScheduler.ACTION_RUN_BACKUP,
      Intent.ACTION_BOOT_COMPLETED -> AutoDatabaseBackupScheduler.schedule(context)
      Intent.ACTION_SHUTDOWN,
      "android.intent.action.REBOOT",
      "android.intent.action.QUICKBOOT_POWEROFF" -> {
        Log.i("AutoDbBackup", "Device shutdown/reboot detected, force backup on next schedule")
        AutoDatabaseBackupScheduler.requestBackupOnNextSchedule(context)
      }
    }
  }
}

class AutoDatabaseBackupWorker(
  appContext: Context,
  workerParams: WorkerParameters
) : CoroutineWorker(appContext, workerParams) {
  override suspend fun doWork(): Result = withContext(Dispatchers.IO) { runBackup() }

  private fun runBackup(): Result {
    // Periodic, regular one-time and closing work share the same snapshot/upload gate.
    if (!backupInProgress.compareAndSet(false, true)) {
      Log.i(TAG, "Another database backup is running; retry this work later")
      return retryWithinLimit()
    }
    return try {
      val today = AutoDatabaseBackupScheduler.todayBeijing()
      val closingSlot = AutoDatabaseBackupScheduler.getPendingClosingSlot(applicationContext)
      val closingOnly = AutoDatabaseBackupScheduler.isClosingBackupRequest(tags)
      if (closingOnly && closingSlot == null) return Result.success()
      Log.i(TAG, "Auto database backup worker started for $today, closingSlot=$closingSlot")
      AutoDatabaseBackupScheduler.writeStatus(applicationContext, "running", "workmanager")

      val databaseFile = AutoDatabaseBackupScheduler.getDatabaseFile(applicationContext)
      val state = callSnapshotProvider(applicationContext, "state")
      if (state.getBoolean("restorePending")) {
        AutoDatabaseBackupScheduler.writeStatus(applicationContext, "skipped", "workmanager", "restore-pending")
        return retryWithinLimit()
      }
      if (state.getString("signature") == null) {
        Log.w(TAG, "SQLite database file does not exist, skip auto backup: ${databaseFile.absolutePath}")
        AutoDatabaseBackupScheduler.markNoData(applicationContext, today)
        AutoDatabaseBackupScheduler.writeStatus(
          applicationContext,
          "skipped",
          "workmanager",
          "database-missing"
        )
        return if (closingSlot != null) retryWithinLimit() else Result.success()
      }
      Log.i(TAG, "SQLite database file found: ${databaseFile.absolutePath}, size=${databaseFile.length()}")

      val forceBackup = !closingOnly && AutoDatabaseBackupScheduler.shouldForceNextBackup(applicationContext)
      val backedUpToday = AutoDatabaseBackupScheduler.getLastSuccessDate(applicationContext) == today
      if (
        !forceBackup &&
        (backedUpToday || closingOnly) &&
        !AutoDatabaseBackupScheduler.hasDatabaseChangedSinceLastSuccess(applicationContext, databaseFile)
      ) {
        AutoDatabaseBackupScheduler.markClosingSlotHandled(applicationContext, closingSlot)
        Log.i(TAG, "Auto database backup already covers the current database, skip")
        AutoDatabaseBackupScheduler.writeStatus(
          applicationContext,
          "skipped",
          "workmanager",
          "already-current"
        )
        return Result.success()
      }

      if (
        !forceBackup &&
        closingSlot == null &&
        backedUpToday &&
        !AutoDatabaseBackupScheduler.hasChangedBackupIntervalElapsed(applicationContext)
      ) {
        Log.i(TAG, "Auto database backup changed too recently, skip until interval elapses")
        AutoDatabaseBackupScheduler.writeStatus(
          applicationContext,
          "skipped",
          "workmanager",
          "interval-not-elapsed"
        )
        return Result.success()
      }

      val source = callSnapshotProvider(applicationContext, "source")
      val effectiveUrl = source.getString("server")
      if (effectiveUrl == null) {
        Log.i(TAG, "SQLite database has no business data or saved configuration, skip auto backup")
        AutoDatabaseBackupScheduler.markNoData(applicationContext, today)
        AutoDatabaseBackupScheduler.markClosingSlotHandled(applicationContext, closingSlot)
        AutoDatabaseBackupScheduler.writeStatus(
          applicationContext,
          "skipped",
          "workmanager",
          "no-business-data"
        )
        return Result.success()
      }

      val backupSnapshot = uploadBackup(effectiveUrl, today)
      // Saving while the snapshot is made or uploaded leaves the closing slot pending.
      val coveredClosingSlot = closingSlot?.takeIf {
        val currentSignature = runCatching {
          callSnapshotProvider(applicationContext, "state").getString("signature")
        }.getOrNull()
        backupSnapshot.sourceSignature != null &&
          backupSnapshot.sourceSignature == currentSignature
      }
      AutoDatabaseBackupScheduler.markSuccess(
        applicationContext,
        today,
        databaseFile,
        backupSnapshot.sourceSignature,
        backupSnapshot.remoteFileName,
        coveredClosingSlot
      )
      AutoDatabaseBackupScheduler.writeStatus(
        applicationContext,
        "success",
        "workmanager",
        fileName = backupSnapshot.remoteFileName
      )
      Log.i(TAG, "Auto database backup completed: ${backupSnapshot.remoteFileName}")
      if (closingSlot != null && coveredClosingSlot == null) retryWithinLimit() else Result.success()
    } catch (error: Exception) {
      Log.w(TAG, "Auto database backup failed", error)
      AutoDatabaseBackupScheduler.writeStatus(
        applicationContext,
        "failed",
        "workmanager",
        errorMessage = error.message ?: "Unknown error"
      )
      retryWithinLimit()
    } finally {
      backupInProgress.set(false)
    }
  }

  private fun retryWithinLimit(): Result {
    if (runAttemptCount < MAX_RETRY_COUNT) {
      return Result.retry()
    }
    // Only finish this execution. Periodic work, the daily alarm and app startup
    // remain scheduled, so NAS recovery can trigger a fresh backup later.
    Log.w(TAG, "Auto database backup retry limit reached for this execution")
    return Result.failure()
  }

  private data class UploadedBackup(
    val sourceSignature: String?,
    val remoteFileName: String
  )

  private fun uploadBackup(effectiveUrl: String, date: String): UploadedBackup {
    val servers = WebDavServer.from(effectiveUrl).backupRoutes()
    // A unique path also lets the caller clean up if Binder returns an error.
    val snapshotId = UUID.randomUUID().toString()
    val backupFile = snapshotFile(applicationContext, snapshotId)
    val snapshot = lazy {
      callSnapshotProvider(applicationContext, "snapshot", snapshotId).also { result ->
        if (result.getString("server") != effectiveUrl) {
          throw IllegalStateException("备份地址已更改，将重试")
        }
      }
    }
    val failures = mutableListOf<String>()
    var sequence = 1
    try {
      for (server in servers) {
        try {
          while (sequence <= 999) {
            val fileName = buildBackupFileName(date, sequence)
            val target = "${server.cleanBaseUrl}/backup/${urlEncode(fileName)}${server.query}"
            if (!remoteFileExists(server, target)) {
              val current = snapshot.value
              // Both checks are outside the network transfer and re-read the current
              // destination after any intervening restoration or configuration edit.
              if (callSnapshotProvider(applicationContext, "route").getString("server") != effectiveUrl) {
                throw IllegalStateException("备份地址已更改，将重试")
              }
              if (putFile(server, target, backupFile)) {
                Log.i(TAG, "Database backup uploaded via ${server.label}: $fileName")
                return UploadedBackup(current.getString("signature"), fileName)
              }
            }
            sequence++
          }
          throw IllegalStateException("NAS 当日数据库备份序号已超过 999：$date")
        } catch (error: IOException) {
          val reason = when (error) {
            is NasHttpFailure -> error.message
            is UnknownHostException -> "域名解析失败"
            is SocketTimeoutException -> "连接超时"
            is SSLException -> "安全连接失败，请检查证书"
            else -> "连接失败或传输中断"
          }
          failures.add("${server.label}：$reason")
        }
      }
      throw IllegalStateException(failures.joinToString("；"))
    } finally {
      if (backupFile.exists() && !backupFile.delete()) {
        Log.w(TAG, "Unable to remove this execution's temporary database snapshot")
      }
    }
  }

  private class NasHttpFailure(status: Int) : IOException(when (status) {
    401 -> "账号认证失败（HTTP 401）"
    403 -> "没有写入权限（HTTP 403）"
    404, 409 -> "请检查 backup 目录及写入权限（HTTP $status）"
    507 -> "NAS 存储空间不足（HTTP 507）"
    else -> "服务器请求失败（HTTP $status）"
  })

  private fun remoteFileExists(server: WebDavServer, targetUrl: String): Boolean {
    val connection = openConnection(server, targetUrl, "HEAD")
    try {
      val responseCode = connection.responseCode
      return when {
        responseCode in 200..299 -> true
        responseCode == HttpURLConnection.HTTP_NOT_FOUND -> false
        responseCode == HttpURLConnection.HTTP_FORBIDDEN ||
          responseCode == HttpURLConnection.HTTP_BAD_METHOD ||
          responseCode == HttpURLConnection.HTTP_NOT_IMPLEMENTED -> {
          Log.w(TAG, "WebDAV HEAD unsupported for existence check: $responseCode, rely on PUT precondition")
          false
        }
        else -> throw NasHttpFailure(responseCode)
      }
    } finally {
      connection.disconnect()
    }
  }

  private fun putFile(server: WebDavServer, targetUrl: String, file: File): Boolean {
    val connection = openConnection(server, targetUrl, "PUT")
    connection.setRequestProperty("Content-Type", "application/octet-stream")
    connection.setRequestProperty("If-None-Match", "*")
    connection.setFixedLengthStreamingMode(file.length())
    connection.doOutput = true

    try {
      FileInputStream(file).use { input ->
        connection.outputStream.use { output: OutputStream ->
          input.copyTo(output)
        }
      }

      val responseCode = connection.responseCode
      if (responseCode == HttpURLConnection.HTTP_PRECON_FAILED) {
        Log.w(TAG, "WebDAV target already exists, try next file name: $responseCode")
        return false
      }
      if (responseCode !in listOf(200, 201, 204)) {
        throw NasHttpFailure(responseCode)
      }
      Log.i(TAG, "WebDAV PUT completed: $responseCode")
      return true
    } finally {
      connection.disconnect()
    }
  }

  private fun openConnection(server: WebDavServer, targetUrl: String, method: String): HttpURLConnection {
    val connection = URL(targetUrl).openConnection() as HttpURLConnection
    connection.instanceFollowRedirects = false
    connection.requestMethod = method
    connection.connectTimeout = 15_000
    connection.readTimeout = 60_000
    connection.setRequestProperty("Accept", "*/*")
    server.authorizationHeader?.let {
      connection.setRequestProperty("Authorization", it)
    }
    return connection
  }

  private fun safeFileName(value: String): String {
    val sanitized = value.replace(Regex("""[\\/:*?"<>|\p{Cntrl}]"""), "_").trim('_', ' ')
    return sanitized.ifBlank { "warehouse" }
  }

  private fun buildBackupFileName(date: String, sequence: Int): String {
    val appName = safeFileName(applicationContext.getString(R.string.app_name))
    return "${appName}_${date}_${sequence.toString().padStart(2, '0')}.db"
  }

  private fun urlEncode(value: String): String {
    return URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")
  }

  private data class WebDavServer(
    val cleanBaseUrl: String,
    val authorizationHeader: String?,
    val query: String,
    val label: String = "自定义 NAS"
  ) {
    fun backupRoutes(): List<WebDavServer> {
      if (query.isNotEmpty() || cleanBaseUrl !in listOf(DIRECT, RELAY)) return listOf(this)
      return listOf(copy(cleanBaseUrl = DIRECT, label = "直连"), copy(cleanBaseUrl = RELAY, label = "飞牛中转"))
    }

    companion object {
      private const val DIRECT = "https://zx5121091.pw:5006/AppUpdate"
      private const val RELAY = "https://dav.zx5121091.fnos.net/AppUpdate"

      fun from(rawUrl: String): WebDavServer {
        return try {
          parse(rawUrl)
        } catch (_: Exception) {
          throw IllegalStateException("NAS 备份地址或认证配置无效，请检查服务器设置")
        }
      }

      private fun parse(rawUrl: String): WebDavServer {
        val uri = URI(rawUrl.trim())
        val scheme = uri.scheme.lowercase(Locale.US)
        require(scheme == "https" || scheme == "http")
        val host = requireNotNull(uri.host).lowercase(Locale.US)
        val port = uri.port.takeUnless { it == -1 || it == (if (scheme == "https") 443 else 80) }
        val base = "$scheme://$host${port?.let { ":$it" }.orEmpty()}${uri.rawPath.orEmpty().trimEnd('/')}"
        val userInfo = uri.rawUserInfo

        val authHeader = userInfo?.let {
          // URL user-info uses percent escapes, not HTML form encoding; '+' is a literal plus.
          val decodedUserInfo = URLDecoder.decode(it.replace("+", "%2B"), StandardCharsets.UTF_8.name()) +
            (if (':' in it) "" else ":")
          val token = Base64.encodeToString(decodedUserInfo.toByteArray(StandardCharsets.UTF_8), Base64.NO_WRAP)
          "Basic $token"
        }

        return WebDavServer(base, authHeader, uri.rawQuery?.let { "?$it" }.orEmpty())
      }
    }
  }

  companion object {
    private const val TAG = "AutoDbBackup"
    private const val MAX_RETRY_COUNT = 3
    private val backupInProgress = AtomicBoolean(false)
  }
}

/** Only this process opens the live file through the Android framework SQLite. */
class AutoDatabaseSnapshotProvider : ContentProvider() {
  override fun onCreate(): Boolean = true

  override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
    val context = requireNotNull(context)
    check(isDatabaseBackupProcess(context)) { "数据库快照服务未在独立进程运行" }
    return try {
      val databaseFile = AutoDatabaseBackupScheduler.getDatabaseFile(context)
      val lease = DatabaseMaintenanceLock.tryAcquire(context)
      if (lease == null) {
        return Bundle().apply { putBoolean("restorePending", true) }
      }
      lease.use {
        // A previous process may have died after releasing its kernel lock.
        if (isRestorePending(databaseFile)) {
          return Bundle().apply { putBoolean("restorePending", true) }
        }
        val present = databaseFile.isFile && databaseFile.length() > 0L
        when (method) {
          "state" -> Bundle().apply {
            if (present) putString("signature", AutoDatabaseBackupScheduler.getDatabaseSignature(databaseFile))
          }
          "source", "route" -> {
            check(present) { "数据库文件暂不可用，请稍后重试" }
            openDatabase(databaseFile, SQLiteDatabase.OPEN_READONLY).use { database ->
              Bundle().apply {
                if (method == "route" || hasBackupData(database)) {
                  putString("server", readEffectiveUpdateServer(database))
                }
              }
            }
          }
          "snapshot" -> {
            check(present) { "数据库文件暂不可用，请稍后重试" }
            val id = requireNotNull(arg).also { require(it == UUID.fromString(it).toString()) }
            createDatabaseSnapshot(databaseFile, snapshotFile(context, id))
          }
          else -> throw IllegalArgumentException("Unknown database snapshot request")
        }
      }
    } catch (_: SQLiteDatabaseCorruptException) {
      Bundle().apply { putString("error", "SQLite 检测到数据库损坏，原文件已保留") }
    } catch (error: Exception) {
      Log.w("AutoDbBackup", "Database snapshot service failed: " + error.javaClass.simpleName)
      Bundle().apply { putString("error", "无法读取或创建本地数据库快照，请稍后重试") }
    }
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
    selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = throw UnsupportedOperationException()
  override fun getType(uri: Uri): String? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
  override fun update(uri: Uri, values: ContentValues?, selection: String?,
    selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int =
    throw UnsupportedOperationException()

  private fun openDatabase(file: File, flags: Int): SQLiteDatabase = SQLiteDatabase.openDatabase(
    file.absolutePath,
    null,
    flags or SQLiteDatabase.NO_LOCALIZED_COLLATORS,
    // Android's default corruption handler may delete even a read-only source.
    DatabaseErrorHandler { Log.e("AutoDbBackup", "SQLite reported corruption; database file retained") }
  )

  private fun hasBackupData(database: SQLiteDatabase): Boolean {
    // Native SQLite bypasses the logical-to-physical name mapping in database.ts.
    val businessTables = listOf(
      "出库单",
      "出库明细",
      "拆包记录",
      "补打追溯码登记",
      "内部标签包装",
      "销售退货记录",
      "物料绑定",
      "物料绑定版本",
      "入库记录",
      "盘点记录"
    )

    return businessTables.any { tableName ->
      tableExists(database, tableName) && tableHasRows(database, tableName)
    } || hasSavedConfiguration(database)
  }

  private fun hasSavedConfiguration(database: SQLiteDatabase): Boolean {
    if (listOf("仓库", "解析规则文件夹").any { tableExists(database, it) && tableHasRows(database, it) }) return true
    if (tableExists(database, "扫码解析规则")) {
      // Read column indexes at runtime because old rule tables may lack timestamps.
      database.rawQuery("SELECT * FROM [扫码解析规则]", null).use { cursor ->
        val id = cursor.getColumnIndexOrThrow("id")
        val created = cursor.getColumnIndex("created_at")
        val updated = cursor.getColumnIndex("updated_at")
        while (cursor.moveToNext()) {
          if (cursor.getString(id) != "default_jihai" ||
            (created >= 0 && updated >= 0 && cursor.getString(created) != cursor.getString(updated))
          ) return true
        }
      }
    }
    if (!tableExists(database, CONFIG_TABLE)) return false
    return database.rawQuery(
      """
      SELECT 1 FROM [系统配置]
      WHERE (key IN (${PORTABLE_DATA_KEYS.joinToString(",") { "?" }})
        OR key GLOB 'relabel_job_v1:*'
        OR key GLOB 'inbound_scan_records:*'
        OR key GLOB 'inbound_pending_data:*')
        AND TRIM(value) NOT IN ('', '[]', '{}', 'null') AND (key <> ? OR TRIM(value) <> ?)
      LIMIT 1
      """.trimIndent(),
      PORTABLE_DATA_KEYS + arrayOf(UPDATE_SERVER_KEY, DEFAULT_UPDATE_SERVER.trim())
    ).use { it.moveToFirst() }
  }

  private fun tableExists(database: SQLiteDatabase, tableName: String): Boolean {
    database.rawQuery(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
      arrayOf(tableName)
    ).use { cursor ->
      return cursor.moveToFirst()
    }
  }

  private fun tableHasRows(database: SQLiteDatabase, tableName: String): Boolean {
    database.rawQuery("SELECT 1 FROM [$tableName] LIMIT 1", null).use { cursor ->
      return cursor.moveToFirst()
    }
  }

  private data class DatabaseSchemaEntry(
    val type: String,
    val name: String,
    val tableName: String,
    val sql: String?
  )

  private fun readDatabaseSchema(database: SQLiteDatabase): List<DatabaseSchemaEntry> {
    val schema = mutableListOf<DatabaseSchemaEntry>()
    database.rawQuery(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name, tbl_name",
      null
    ).use { cursor ->
      while (cursor.moveToNext()) {
        schema.add(DatabaseSchemaEntry(
          type = cursor.getString(0),
          name = cursor.getString(1),
          tableName = cursor.getString(2),
          sql = if (cursor.isNull(3)) null else cursor.getString(3)
        ))
      }
    }
    return schema
  }

  private fun validateDatabaseSnapshot(
    backupFile: File,
    expectedSchema: List<DatabaseSchemaEntry>
  ) {
    openDatabase(backupFile, SQLiteDatabase.OPEN_READONLY)
      .use { snapshot ->
        snapshot.rawQuery("PRAGMA integrity_check", null).use { cursor ->
          if (!cursor.moveToFirst() || cursor.getString(0).trim().lowercase(Locale.US) != "ok" ||
            cursor.moveToNext()) {
            throw IllegalStateException("SQLite snapshot integrity validation failed")
          }
        }
        if (readDatabaseSchema(snapshot) != expectedSchema) {
          // Concurrent schema changes are retried rather than publishing an ambiguous snapshot.
          throw IllegalStateException("SQLite snapshot schema validation failed")
        }
      }
  }
  private fun createDatabaseSnapshot(databaseFile: File, backupFile: File): Bundle {
    val directory = requireNotNull(backupFile.parentFile)
    check(directory.isDirectory || directory.mkdirs() || directory.isDirectory) { "无法创建数据库快照目录" }
    check(!backupFile.exists()) { "数据库快照文件已存在" }
    val signatureBefore = AutoDatabaseBackupScheduler.getDatabaseSignature(databaseFile)
    val escapedPath = backupFile.absolutePath.replace("'", "''")
    try {
      // Framework SQLite can classify VACUUM INTO as a write statement even though
      // only its output file is written. Keep the source in Expo's WAL mode and
      // disable locale metadata and index writes in openDatabase.
      val expectedSchema = openDatabase(
        databaseFile, SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING
      ).use { database ->
        val schema = readDatabaseSchema(database)
        database.execSQL("VACUUM INTO '" + escapedPath + "'")
        schema
      }
      check(backupFile.isFile && backupFile.length() > 0L) { "SQLite did not create a valid database snapshot" }
      validateDatabaseSnapshot(backupFile, expectedSchema)
      val signatureAfter = AutoDatabaseBackupScheduler.getDatabaseSignature(databaseFile)
      return openDatabase(backupFile, SQLiteDatabase.OPEN_READONLY).use { snapshot ->
        Bundle().apply {
          putString("server", readEffectiveUpdateServer(snapshot))
          if (signatureBefore == signatureAfter) putString("signature", signatureAfter)
        }
      }
    } catch (error: Exception) {
      backupFile.delete()
      throw error
    }
  }

  private fun readEffectiveUpdateServer(database: SQLiteDatabase): String {
    if (tableExists(database, CONFIG_TABLE) && readConfigValue(database, PORTABLE_SETTINGS_MARKER) == "1") {
      val serverUrl = readConfigValue(database, UPDATE_SERVER_KEY)?.trim().orEmpty()
      return serverUrl.ifEmpty { DEFAULT_UPDATE_SERVER }
    }
    return readLegacyUpdateServerMirror()
  }

  private fun isRestorePending(databaseFile: File): Boolean =
    File("${databaseFile.absolutePath}.restore-in-progress").exists() ||
      File("${databaseFile.absolutePath}.backup").exists()

  private fun readConfigValue(database: SQLiteDatabase, key: String): String? = database.rawQuery(
    "SELECT value FROM [系统配置] WHERE key = ? LIMIT 1", arrayOf(key)
  ).use { if (it.moveToFirst()) it.getString(0) else null }

  private fun readLegacyUpdateServerMirror(): String {
    // Expo's documentDirectory maps to filesDir. JS publishes with same-directory rename,
    // so a reader sees either the old complete configuration or the new complete one.
    val configFile = File(requireNotNull(context).filesDir, "auto-db-backup/server-config.json")
    if (!configFile.exists()) return DEFAULT_UPDATE_SERVER // Older installations have no mirror yet.
    try {
      if (configFile.length() > 64 * 1024) throw IllegalStateException()
      val config = JSONObject(configFile.readText(StandardCharsets.UTF_8))
      if (config.optInt("version") != 1) throw IllegalStateException()
      val serverUrl = config.optString("serverUrl").trim()
      val uri = URI(serverUrl)
      if (uri.scheme?.lowercase(Locale.US) !in listOf("http", "https") || uri.host.isNullOrBlank()) throw IllegalStateException()
      return serverUrl
    } catch (_: Exception) {
      // Never silently send a backup to the build-time destination when a newer setting is corrupt.
      // Do not attach the original exception: URI/JSON errors may contain credentials.
      throw IllegalStateException("NAS 后台配置无法读取，请打开 APP 同步服务器配置后重试")
    }
  }

  companion object {
    private const val CONFIG_TABLE = "系统配置"
    private const val PORTABLE_SETTINGS_MARKER = "portable_pda_settings_v1"
    private const val UPDATE_SERVER_KEY = "@update_server_url"
    private val PORTABLE_DATA_KEYS = arrayOf(
      "@settings_sound_enabled",
      "@settings_outbound_order_rule",
      "@settings_outbound_warehouse_order_rules",
      "@sync_config",
      UPDATE_SERVER_KEY,
      "@global_current_warehouse",
      "@orders_current_warehouse",
      "@outbound_work_draft",
      "@outbound_order_no",
      "@outbound_scan_records",
      "outbound_scan_records",
      "@outbound_scan_queue_v1",
      "inventory_check_records_by_erp_account_v1",
      "inventory_check_records",
      "inbound_scan_records",
      "inbound_pending_data"
    )
    private val DEFAULT_UPDATE_SERVER = BuildConfig.UPDATE_SERVER_URL
  }
}
