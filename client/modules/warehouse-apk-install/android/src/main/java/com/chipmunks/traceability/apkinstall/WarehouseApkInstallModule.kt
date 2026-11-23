package com.chipmunks.traceability.apkinstall

import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.DataInputStream
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val cachedApkName = Regex("installer-([0-9]+)-[0-9]+-[0-9]+\\.apk")

class WarehouseApkInstallModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WarehouseApkInstall")

    AsyncFunction("wasCacheApkInstalled") Coroutine { value: String ->
      val context = appContext.reactContext
      context != null && withContext(Dispatchers.IO) { wasCacheApkInstalled(context, value) }
    }
  }
}

private fun wasCacheApkInstalled(context: Context, value: String): Boolean = try {
  matchesInstalledApk(context, value)
} catch (_: IOException) {
  false
} catch (_: IllegalArgumentException) {
  false
} catch (_: SecurityException) {
  false
} catch (_: PackageManager.NameNotFoundException) {
  false
}

private fun matchesInstalledApk(context: Context, value: String): Boolean {
  if (!value.startsWith("file:///")) return false
  val uri = Uri.parse(value)
  if (uri.query != null || uri.fragment != null) return false

  val path = uri.path ?: return false
  if (!path.startsWith("/") || path.startsWith("//") ||
    path.split('/').any { it == "." || it == ".." }
  ) return false

  val requested = File(path)
  val downloadStartedAt = cachedApkName.matchEntire(requested.name)?.groupValues?.get(1)?.toLongOrNull()
    ?.takeIf { it > 0 } ?: return false
  val cached = requested.canonicalFile
  val requestedParent = requested.parentFile?.canonicalFile ?: return false
  val isOwnedCache = listOf(context.cacheDir, context.filesDir).any { directory ->
    val cacheRoot = File(directory.canonicalFile, "apk-update-cache")
    requestedParent == cacheRoot && cached == File(cacheRoot, requested.name)
  }
  if (!isOwnedCache || !cached.isFile) return false

  val lastWrite = cached.lastModified()
  val size = cached.length()
  if (lastWrite <= 0 || size <= 0) return false

  val installed = context.packageManager.getPackageInfo(context.packageName, 0)
  // A newly downloaded copy of the current APK must survive a cancelled install.
  if (installed.lastUpdateTime <= maxOf(downloadStartedAt, lastWrite)) return false
  val appInfo = installed.applicationInfo ?: return false
  if (!appInfo.splitSourceDirs.isNullOrEmpty()) return false
  val installedApk = File(appInfo.sourceDir ?: return false)
  return installedApk.isFile && installedApk.length() == size && sameContents(cached, installedApk, size)
}

private fun sameContents(cached: File, installed: File, size: Long): Boolean {
  DataInputStream(cached.inputStream()).use { cachedStream ->
    DataInputStream(installed.inputStream()).use { installedStream ->
      val cachedBuffer = ByteArray(64 * 1024)
      val installedBuffer = ByteArray(cachedBuffer.size)
      var remaining = size
      while (remaining > 0) {
        val count = minOf(remaining, cachedBuffer.size.toLong()).toInt()
        cachedStream.readFully(cachedBuffer, 0, count)
        installedStream.readFully(installedBuffer, 0, count)
        for (index in 0 until count) {
          if (cachedBuffer[index] != installedBuffer[index]) return false
        }
        remaining -= count
      }
      return cachedStream.read() == -1 && installedStream.read() == -1
    }
  }
}
