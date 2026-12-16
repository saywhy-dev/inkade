package app.inkade.mobile.glass

import android.content.Context
import android.graphics.Canvas
import android.graphics.RenderNode
import android.os.Build
import android.view.View.MeasureSpec
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Single-draw host subtree for Android glass sampling.
 *
 * Each frame the content subtree (including `EditorCanvasWebView`) records once into a GPU
 * `RenderNode` display list, then replays that node to the window canvas. Sibling
 * [InkadeAndroidGlassView] instances sample the recorded `hostNode` without ever calling
 * `View.draw()` again, eliminating the duplicate `WebView.onDraw()` that exhausts Chromium
 * tile memory.
 */
class InkadeAndroidGlassTargetView(
  context: Context,
  appContext: AppContext,
) : ExpoView(context, appContext) {
  internal val hostNode: RenderNode? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) RenderNode("InkadeGlassHost") else null

  @Volatile
  internal var frameVersion: Long = 0L

  init {
    setWillNotDraw(false)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    // Fabric/Yoga already resolved this view's exact frame; bypass LinearLayout measurement.
    setMeasuredDimension(
      MeasureSpec.getSize(widthMeasureSpec),
      MeasureSpec.getSize(heightMeasureSpec),
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    // React Native Fabric positions child views directly via Yoga frames. ExpoView extends
    // LinearLayout whose default onLayout would otherwise re-shuffle or drop host children.
  }

  override fun dispatchDraw(canvas: Canvas) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && dispatchDrawWithHostNode(canvas)) {
      return
    }
    super.dispatchDraw(canvas)
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun dispatchDrawWithHostNode(canvas: Canvas): Boolean {
    val node = hostNode ?: return false
    if (!canvas.isHardwareAccelerated || width <= 0 || height <= 0) return false
    node.setPosition(0, 0, width, height)
    val recording = node.beginRecording()
    try {
      super.dispatchDraw(recording)
    } finally {
      node.endRecording()
    }
    frameVersion += 1L
    canvas.drawRenderNode(node)
    return true
  }
}
