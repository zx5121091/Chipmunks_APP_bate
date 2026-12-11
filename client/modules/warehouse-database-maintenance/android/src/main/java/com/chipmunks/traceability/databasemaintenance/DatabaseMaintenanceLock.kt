package com.chipmunks.traceability.databasemaintenance

import android.content.Context
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile

object DatabaseMaintenanceLock {
  private var held = false

  @Synchronized
  fun tryAcquire(context: Context): Closeable? {
    // Do not open a second descriptor while holding this process's POSIX lock.
    if (held) return null
    val directory = File(context.filesDir, "auto-db-backup")
    if (!directory.isDirectory && !directory.mkdirs() && !directory.isDirectory) {
      throw IOException("Unable to create database maintenance lock directory")
    }
    // This file is permanent. Never delete or replace it while another process may hold its lock.
    val file = RandomAccessFile(File(directory, "database-maintenance.lock"), "rw")
    try {
      val lock = file.channel.tryLock()
      if (lock == null) {
        file.close()
        return null
      }
      held = true
      var released = false
      return Closeable {
        synchronized(this) {
          if (!released) {
            released = true
            try {
              lock.release()
            } finally {
              try {
                file.close()
              } finally {
                held = false
              }
            }
          }
        }
      }
    } catch (error: Exception) {
      file.close()
      throw error
    }
  }
}
