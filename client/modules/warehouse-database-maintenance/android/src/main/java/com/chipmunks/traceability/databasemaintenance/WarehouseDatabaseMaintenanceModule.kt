package com.chipmunks.traceability.databasemaintenance

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.Closeable

class WarehouseDatabaseMaintenanceModule : Module() {
  private var lease: Closeable? = null
  private var destroyed = false

  @Synchronized
  private fun acquire(): Boolean {
    val context = appContext.reactContext ?: return false
    if (destroyed || lease != null) return false
    lease = DatabaseMaintenanceLock.tryAcquire(context)
    return lease != null
  }

  @Synchronized
  private fun release() {
    val activeLease = lease
    lease = null
    activeLease?.close()
  }

  @Synchronized
  private fun destroy() {
    destroyed = true
    release()
  }

  override fun definition() = ModuleDefinition {
    Name("WarehouseDatabaseMaintenance")
    AsyncFunction("acquireAsync") { acquire() }
    AsyncFunction("releaseAsync") { release() }
    OnDestroy { destroy() }
  }
}
