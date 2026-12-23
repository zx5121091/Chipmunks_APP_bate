package com.chipmunks.traceability.speech

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WarehouseSpeechModule : Module() {
  private val speech = SpeechConnection { finish ->
    AndroidSpeechEngine(requireNotNull(appContext.reactContext).applicationContext, finish)
  }

  override fun definition() = ModuleDefinition {
    Name("WarehouseSpeech")

    AsyncFunction("warmup") { promise: Promise ->
      speech.warmup { ready -> promise.resolve(ready) }
    }
    AsyncFunction("speak") { text: String, rate: Double, promise: Promise ->
      speech.speak(text, rate.toFloat()) { status -> promise.resolve(status) }
    }
    AsyncFunction("stop") { promise: Promise ->
      speech.stop { stopped -> promise.resolve(stopped) }
    }
    // 只摘下旧连接，系统服务的 stop/shutdown 始终在该连接的工作线程执行。
    Function("reset") { speech.reset() }
    OnActivityDestroys { speech.reset() }
    OnDestroy { speech.reset() }
  }
}
