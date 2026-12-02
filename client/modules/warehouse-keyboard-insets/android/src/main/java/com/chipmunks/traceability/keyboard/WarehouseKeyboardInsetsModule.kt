package com.chipmunks.traceability.keyboard

import android.content.Context
import android.view.ViewTreeObserver
import android.view.WindowInsets
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class WarehouseKeyboardInsetsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WarehouseKeyboardInsets")

    View(KeyboardInsetsView::class) {
      Events("onKeyboardOverlap")
    }
  }
}

// Observe the editor's own dialog window. Activity keyboard events cannot
// reliably describe a separate React Native Modal with adjustNothing.
internal class KeyboardInsetsView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), ViewTreeObserver.OnPreDrawListener {
  private val onKeyboardOverlap by EventDispatcher<Map<String, Float>>()
  private val rootLocation = IntArray(2)
  private val viewLocation = IntArray(2)
  private var previousOverlap: Int? = null

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(this)
    requestApplyInsets()
  }

  override fun onDetachedFromWindow() {
    if (viewTreeObserver.isAlive) {
      viewTreeObserver.removeOnPreDrawListener(this)
    }
    previousOverlap = null
    super.onDetachedFromWindow()
  }

  override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {
    // Re-measure after layout, including inset-only changes with adjustNothing.
    postInvalidateOnAnimation()
    return insets
  }

  override fun onPreDraw(): Boolean {
    val imeBottom = rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom ?: 0
    val overlap = if (imeBottom > 0 && height > 0) {
      val decor = rootView
      decor.getLocationOnScreen(rootLocation)
      getLocationOnScreen(viewLocation)
      val keyboardTop = rootLocation[1] + decor.height - imeBottom
      (viewLocation[1] + height - keyboardTop).coerceIn(0, height)
    } else 0
    if (overlap != previousOverlap) {
      previousOverlap = overlap
      onKeyboardOverlap(mapOf("height" to overlap / resources.displayMetrics.density))
    }
    return true
  }
}
