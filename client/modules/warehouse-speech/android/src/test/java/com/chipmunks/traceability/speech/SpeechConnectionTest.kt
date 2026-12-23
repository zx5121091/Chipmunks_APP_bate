package com.chipmunks.traceability.speech

import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

// 纯 JVM 故障注入。与 SpeechConnection.kt 一起编译，直接运行本文件的 main，不接触设备。
private class FakeEngine(val finish: (String, String) -> Unit) : SpeechEngine {
  val submitted = LinkedBlockingQueue<String>()
  val closed = CountDownLatch(1)
  var initialize: () -> Boolean = { true }
  var accept: () -> Boolean = { true }
  var halt: () -> Boolean = { true }
  override fun prepare() = initialize()
  override fun speak(id: String, text: String, rate: Float): Boolean {
    submitted.add(id)
    return accept()
  }
  override fun stop() = halt()
  override fun close() = closed.countDown()
}

private fun CountDownLatch.expect() = check(await(3, TimeUnit.SECONDS))
private fun <T> LinkedBlockingQueue<T>.next() = checkNotNull(poll(3, TimeUnit.SECONDS))

private fun cancelledDuringInit() {
  val entered = CountDownLatch(1)
  val ready = CountDownLatch(1)
  val receipts = LinkedBlockingQueue<String>()
  lateinit var engine: FakeEngine
  val speech = SpeechConnection { callback ->
    FakeEngine(callback).also {
      engine = it
      it.initialize = { entered.countDown(); ready.expect(); true }
    }
  }
  try {
    speech.speak("旧单", 1f) { receipts.add(it) }
    entered.expect()
    speech.stop { receipts.add("stop=$it") }
    check(receipts.next() == "stopped")
    ready.countDown()
    check(receipts.next() == "stop=true")
    check(engine.submitted.isEmpty() && receipts.isEmpty())
  } finally {
    ready.countDown()
    speech.reset()
  }
}

private fun replacesBlockedConnection() {
  val created = LinkedBlockingQueue<FakeEngine>()
  val receipts = LinkedBlockingQueue<String>()
  val entered = CountDownLatch(1)
  val blocked = CountDownLatch(1)
  val speech = SpeechConnection { callback -> FakeEngine(callback).also { created.add(it) } }
  try {
    speech.speak("上一单", 1f) { receipts.add(it) }
    val old = created.next()
    val id = old.submitted.next()
    old.halt = { entered.countDown(); blocked.expect(); true }
    speech.stop { receipts.add("stop=$it") }
    check(receipts.next() == "stopped")
    entered.expect()
    speech.reset()
    check(receipts.next() == "stop=true")
    speech.speak("新单", 1f) { receipts.add(it) }
    val fresh = created.next()
    val newId = fresh.submitted.next()
    old.finish(id, "error")
    fresh.finish(newId, "done")
    fresh.finish(newId, "error")
    check(receipts.next() == "done")
    blocked.countDown()
    old.closed.expect()
    check(receipts.isEmpty())
  } finally {
    blocked.countDown()
    speech.reset()
  }
}

private fun failedConnectionThenRecovery() {
  val attempts = AtomicInteger()
  val receipts = LinkedBlockingQueue<String>()
  val speech = SpeechConnection { callback ->
    FakeEngine(callback).also { engine ->
      when (attempts.incrementAndGet()) {
        1 -> engine.initialize = { false }
        2 -> engine.accept = { false }
        3 -> engine.accept = { error("binder failure") }
        else -> engine.accept = { callback(engine.submitted.next(), "done"); true }
      }
    }
  }
  try {
    speech.warmup { receipts.add("init=$it") }
    check(receipts.next() == "init=false")
    for (expected in listOf("rejected", "error", "done")) {
      speech.reset()
      speech.speak("测试", 1f) { receipts.add(it) }
      check(receipts.next() == expected)
    }
    speech.warmup { receipts.add("init=$it") }
    check(receipts.next() == "init=true" && attempts.get() == 4)
  } finally {
    speech.reset()
  }
}

fun main() {
  cancelledDuringInit()
  replacesBlockedConnection()
  failedConnectionThenRecovery()
  println("3 speech connection scenarios passed")
}
