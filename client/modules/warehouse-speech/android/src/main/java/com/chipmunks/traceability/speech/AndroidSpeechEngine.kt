package com.chipmunks.traceability.speech

import android.content.Context
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

internal class AndroidSpeechEngine(
  context: Context,
  private val finish: (String, String) -> Unit
) : SpeechEngine {
  private val initialized = CountDownLatch(1)
  private var initSucceeded = false
  private val tts = TextToSpeech(context) { status ->
    initSucceeded = status == TextToSpeech.SUCCESS
    initialized.countDown()
  }

  // 仅在独立工作线程等待。保留系统默认引擎，中文不可用时沿用设备默认语言。
  override fun prepare(): Boolean {
    if (!initialized.await(2, TimeUnit.SECONDS) || !initSucceeded) return false
    val listener = object : UtteranceProgressListener() {
      override fun onStart(id: String) = Unit
      override fun onDone(id: String) = finish(id, "done")
      override fun onStop(id: String, interrupted: Boolean) = finish(id, "stopped")
      @Deprecated("Android 旧版回调")
      override fun onError(id: String) = finish(id, "error")
      override fun onError(id: String, errorCode: Int) = finish(id, "error")
    }
    if (tts.setOnUtteranceProgressListener(listener) != TextToSpeech.SUCCESS) return false
    return tts.setLanguage(Locale.CHINA) >= 0 || tts.setLanguage(Locale.getDefault()) >= 0
  }

  override fun speak(id: String, text: String, rate: Float): Boolean {
    if (tts.setSpeechRate(rate) != TextToSpeech.SUCCESS) return false
    return tts.speak(text, TextToSpeech.QUEUE_ADD, Bundle(), id) == TextToSpeech.SUCCESS
  }

  override fun stop(): Boolean = tts.stop() == TextToSpeech.SUCCESS

  override fun close() {
    try {
      tts.stop()
    } finally {
      tts.shutdown()
    }
  }
}
