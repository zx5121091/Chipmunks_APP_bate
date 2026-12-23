package com.chipmunks.traceability.speech

import java.util.concurrent.Executors

internal interface SpeechEngine {
  fun prepare(): Boolean
  fun speak(id: String, text: String, rate: Float): Boolean
  fun stop(): Boolean
  fun close()
}

/**
 * 每个连接独占一个串行工作线程。即使旧服务卡在系统调用里，重置和新连接也不必等它。
 * 锁只保护连接及回执登记，禁止持锁调用语音服务或回调 JS。
 */
internal class SpeechConnection(
  private val create: ((String, String) -> Unit) -> SpeechEngine
) {
  private enum class Action { WARMUP, SPEAK, STOP }
  private class Request(val action: Action, val finish: (String) -> Unit)
  private class Session {
    val worker = Executors.newSingleThreadExecutor()
    val pending = mutableMapOf<String, Request>()
    var engine: SpeechEngine? = null
    var ready = false
  }
  private var current: Session? = null
  private var sequence = 0L

  fun warmup(finish: (Boolean) -> Unit) =
    submit(Action.WARMUP) { finish(it == "ready") }

  fun speak(text: String, rate: Float, finish: (String) -> Unit) =
    submit(Action.SPEAK, text, rate, finish)

  fun stop(finish: (Boolean) -> Unit) =
    submit(Action.STOP) { finish(it == "stopped") }

  private fun submit(
    action: Action, text: String = "", rate: Float = 1f, finish: (String) -> Unit
  ) {
    val cancelled = mutableListOf<Request>()
    val submitted = synchronized(this) {
      if (action == Action.STOP && current == null) return@synchronized false
      val session = current ?: Session().also { current = it }
      if (action == Action.STOP) {
        val iterator = session.pending.values.iterator()
        while (iterator.hasNext()) {
          val request = iterator.next()
          if (request.action == Action.SPEAK) {
            iterator.remove()
            cancelled.add(request)
          }
        }
      }
      val id = (++sequence).toString()
      session.pending[id] = Request(action, finish)
      session.worker.execute { perform(session, id, action, text, rate) }
      true
    }
    cancelled.forEach { it.finish("stopped") }
    if (!submitted) finish("stopped")
  }

  private fun perform(session: Session, id: String, action: Action, text: String, rate: Float) {
    if (!pending(session, id)) return
    try {
      if (action == Action.STOP) {
        complete(session, id, if (!session.ready || session.engine?.stop() == true) "stopped" else "error")
        return
      }
      val engine = session.engine ?: create { key, status -> complete(session, key, status) }
        .also { session.engine = it }
      if (!session.ready) session.ready = engine.prepare()
      // 初始化期间可能已经静音、退到后台或换了引擎。
      if (!pending(session, id)) return
      when {
        !session.ready -> complete(session, id, "rejected")
        action == Action.WARMUP -> complete(session, id, "ready")
        !engine.speak(id, text, rate) -> complete(session, id, "rejected")
      }
    } catch (_: Exception) {
      // 抛错时无法确定系统是否接收，不能重播可能已读出的单据结果。
      complete(session, id, "error")
    }
  }

  @Synchronized
  private fun pending(session: Session, id: String) = current === session && id in session.pending

  private fun complete(session: Session, id: String, status: String) {
    val request = synchronized(this) { session.pending.remove(id) }
    request?.finish?.invoke(status)
  }

  fun reset() {
    val cancelled = synchronized(this) {
      val session = current ?: return
      current = null
      val requests = session.pending.values.toList()
      session.pending.clear()
      session.worker.execute { runCatching { session.engine?.close() } }
      session.worker.shutdown()
      requests
    }
    cancelled.forEach { it.finish("stopped") }
  }
}
