package app.inkade.mobile.glass

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrixColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RecordingCanvas
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import android.util.Log
import android.view.View
import androidx.annotation.RequiresApi
import kotlin.math.ceil

internal interface InkadeGlassBackdropRenderer {
  fun drawBackdrop(canvas: Canvas, view: InkadeAndroidGlassView)
  fun drawRim(canvas: Canvas, view: InkadeAndroidGlassView)
  fun markDirty()
  fun needsRecapture(view: InkadeAndroidGlassView): Boolean
  fun release()
}

internal fun drawInkadeGlassRim(
  canvas: Canvas,
  width: Float,
  height: Float,
  radius: Float,
  isDark: Boolean,
  strokeWidth: Float,
  outerContourStrokeWidth: Float,
  paint: Paint,
) {
  if (width <= 0f || height <= 0f) return
  if (!isDark) {
    // Light surfaces get a crisp hairline outer cut so white glass separates from white canvases.
    val outerInset = outerContourStrokeWidth * 0.5f
    val outerRadius = (radius - outerInset).coerceAtLeast(0f)
    paint.shader = null
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = outerContourStrokeWidth
    paint.color = Color.argb(24, 15, 23, 42)
    canvas.drawRoundRect(
      outerInset,
      outerInset,
      width - outerInset,
      height - outerInset,
      outerRadius,
      outerRadius,
      paint,
    )
  }
  val inset = strokeWidth * 0.5f
  val innerRadius = (radius - inset).coerceAtLeast(0f)
  val topColor = if (isDark) Color.argb(122, 255, 255, 255) else Color.argb(205, 255, 255, 255)
  val midColor = if (isDark) Color.argb(26, 255, 255, 255) else Color.argb(18, 15, 23, 42)
  val bottomColor = if (isDark) Color.argb(64, 0, 0, 0) else Color.argb(34, 15, 23, 42)
  paint.style = Paint.Style.STROKE
  paint.strokeWidth = strokeWidth
  paint.shader = LinearGradient(
    0f,
    0f,
    0f,
    height,
    intArrayOf(topColor, midColor, bottomColor),
    floatArrayOf(0f, 0.45f, 1f),
    Shader.TileMode.CLAMP,
  )
  canvas.drawRoundRect(inset, inset, width - inset, height - inset, innerRadius, innerRadius, paint)
}

@RequiresApi(Build.VERSION_CODES.S)
internal class InkadeApi31BackdropRenderer(
  private val view: InkadeAndroidGlassView,
) : InkadeGlassBackdropRenderer {
  private val backdropNode = RenderNode("InkadeGlassBackdrop")
  private val selfLocation = IntArray(2)
  private val targetLocation = IntArray(2)
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val rimPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private var nodeWidth = 0
  private var nodeHeight = 0
  private var dirty = true
  private var capturedOnce = false
  private var lastCapturedFrameVersion = 0L
  private var lastOffsetX = 0f
  private var lastOffsetY = 0f
  private var lastTargetId = 0
  private var shaderApplied = false
  private var shaderActiveLogged = false
  private var shaderFailureLogged = false
  private var refractionHolder: Any? = null

  override fun markDirty() {
    dirty = true
  }

  override fun needsRecapture(view: InkadeAndroidGlassView): Boolean {
    if (view.width <= 0 || view.height <= 0 || !view.isAttachedToWindow || !view.isShown) {
      return false
    }
    val targetWidth = ceil(view.width / SCALE).toInt().coerceAtLeast(1)
    val targetHeight = ceil(view.height / SCALE).toInt().coerceAtLeast(1)
    if (targetWidth != nodeWidth || targetHeight != nodeHeight) return true
    val target = view.resolveBackdropTarget() as? InkadeAndroidGlassTargetView ?: return false
    if (target.width <= 0 || target.height <= 0) return false
    if (target.frameVersion <= 0L) return false
    if (dirty || !capturedOnce) return true
    if (target.frameVersion != lastCapturedFrameVersion) return true
    if (System.identityHashCode(target) != lastTargetId) return true
    view.getLocationInWindow(selfLocation)
    target.getLocationInWindow(targetLocation)
    val offsetX = (targetLocation[0] - selfLocation[0]).toFloat()
    val offsetY = (targetLocation[1] - selfLocation[1]).toFloat()
    return offsetX != lastOffsetX || offsetY != lastOffsetY
  }

  override fun release() {
    refractionHolder = null
    shaderApplied = false
    dirty = true
    capturedOnce = false
    try {
      backdropNode.setRenderEffect(null)
    } catch (_: Throwable) {
      // Best-effort GPU RenderEffect cleanup during detach.
    }
    try {
      backdropNode.discardDisplayList()
    } catch (_: Throwable) {
      // Best-effort RenderNode display list release during detach.
    }
  }

  override fun drawBackdrop(canvas: Canvas, view: InkadeAndroidGlassView) {
    val width = view.width
    val height = view.height
    if (width <= 0 || height <= 0 || !view.isAttachedToWindow || !view.isShown) return
    val targetWidth = ceil(width / SCALE).toInt().coerceAtLeast(1)
    val targetHeight = ceil(height / SCALE).toInt().coerceAtLeast(1)
    if (targetWidth != nodeWidth || targetHeight != nodeHeight) {
      nodeWidth = targetWidth
      nodeHeight = targetHeight
      dirty = true
    }
    if (dirty) {
      if (captureBackdrop(view, targetWidth, targetHeight)) {
        applyRenderEffect(view, targetWidth, targetHeight)
        dirty = false
        capturedOnce = true
      }
    }
    if (capturedOnce && canvas.isHardwareAccelerated == true) {
      canvas.save()
      canvas.scale(SCALE, SCALE)
      canvas.drawRenderNode(backdropNode)
      canvas.restore()
    }
    if (!shaderApplied) {
      drawFallbackTint(canvas, view, width.toFloat(), height.toFloat())
    }
  }

  override fun drawRim(canvas: Canvas, view: InkadeAndroidGlassView) {
    val width = view.width.toFloat()
    val height = view.height.toFloat()
    if (width <= 0f || height <= 0f) return
    val radius = view.cornerRadiusPx.coerceAtMost(minOf(width, height) * 0.5f)
    drawInkadeGlassRim(
      canvas,
      width,
      height,
      radius,
      view.isDarkMode,
      view.rimStrokeWidthPx,
      view.outerContourStrokeWidthPx,
      rimPaint,
    )
  }

  private fun captureBackdrop(
    view: InkadeAndroidGlassView,
    targetWidth: Int,
    targetHeight: Int,
  ): Boolean {
    if (view.width <= 0 || view.height <= 0 || !view.isAttachedToWindow || !view.isShown) {
      return false
    }
    // Only the single-draw host node is a valid backdrop source. Any other target (legacy
    // expo-blur fallback, etc.) is ignored so no code path can re-run View.draw()/WebView.onDraw().
    val target = view.resolveBackdropTarget() as? InkadeAndroidGlassTargetView ?: return false
    if (target.width <= 0 || target.height <= 0) return false
    val sourceNode = target.hostNode ?: return false
    if (target.frameVersion <= 0L || !sourceNode.hasDisplayList()) return false
    if (InkadeAndroidGlassView.captureGuard.get() == true) return false
    InkadeAndroidGlassView.captureGuard.set(true)
    var recording: RecordingCanvas? = null
    return try {
      backdropNode.setPosition(0, 0, targetWidth, targetHeight)
      val recordingCanvas = backdropNode.beginRecording(targetWidth, targetHeight)
      recording = recordingCanvas
      // Opaque base clear so transparent padding edges never turn into black holes or grey fringes.
      val baseColor = if (view.isDarkMode) Color.rgb(20, 21, 24) else Color.WHITE
      recordingCanvas.drawColor(baseColor)
      view.getLocationInWindow(selfLocation)
      target.getLocationInWindow(targetLocation)
      val offsetX = (targetLocation[0] - selfLocation[0]).toFloat()
      val offsetY = (targetLocation[1] - selfLocation[1]).toFloat()
      recordingCanvas.save()
      recordingCanvas.scale(1f / SCALE, 1f / SCALE)
      recordingCanvas.translate(offsetX, offsetY)
      // Zero-redraw replay: hostNode already holds the single recorded draw of the content
      // subtree, so every sibling glass samples the GPU display list instead of redrawing it.
      recordingCanvas.drawRenderNode(sourceNode)
      recordingCanvas.restore()
      lastCapturedFrameVersion = target.frameVersion
      lastOffsetX = offsetX
      lastOffsetY = offsetY
      lastTargetId = System.identityHashCode(target)
      true
    } catch (_: Throwable) {
      false
    } finally {
      if (recording != null) {
        try {
          backdropNode.endRecording()
        } catch (_: Throwable) {
          // Even if the GPU recording surface was torn down mid-frame the guard must still release.
        }
      }
      InkadeAndroidGlassView.captureGuard.set(false)
    }
  }

  private fun applyRenderEffect(view: InkadeAndroidGlassView, width: Int, height: Int) {
    val blurRadiusPx = view.blurRadiusPx
    val nodeRadius = (blurRadiusPx / SCALE).coerceAtLeast(0.01f)
    val blurEffect = if (blurRadiusPx > 0.01f) {
      RenderEffect.createBlurEffect(nodeRadius, nodeRadius, Shader.TileMode.CLAMP)
    } else {
      RenderEffect.createOffsetEffect(0f, 0f)
    }
    val saturation = view.saturationValue.coerceIn(1f, 2.2f)
    var effect = RenderEffect.createColorFilterEffect(
      ColorMatrixColorFilter(buildRec709SaturationMatrix(saturation)),
      blurEffect,
    )
    shaderApplied = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && view.refractionEnabled) {
      try {
        val shaderEffect = (refractionHolder as? InkadeGlassShaderEffect)
          ?: InkadeGlassShaderEffect().also { refractionHolder = it }
        effect = shaderEffect.wrap(
          input = effect,
          nodeWidth = width.toFloat(),
          nodeHeight = height.toFloat(),
          cornerRadius = view.cornerRadiusPx / SCALE,
          edgeBand = view.edgeBandPx / SCALE,
          refractionStrength = view.refractionStrengthPx / SCALE,
          tintArgb = view.tintArgb,
          isDark = view.isDarkMode,
        )
        shaderApplied = true
        if (!shaderActiveLogged) {
          shaderActiveLogged = true
          Log.i(TAG, "AGSL liquid glass shader active")
        }
      } catch (error: Throwable) {
        refractionHolder = null
        shaderApplied = false
        if (!shaderFailureLogged) {
          shaderFailureLogged = true
          Log.w(TAG, "AGSL liquid glass shader unavailable; using blur+saturation pipeline", error)
        }
      }
    }
    try {
      backdropNode.setRenderEffect(effect)
    } catch (_: Throwable) {
      shaderApplied = false
      refractionHolder = null
      try {
        backdropNode.setRenderEffect(null)
      } catch (_: Throwable) {
        // RenderEffect unsupported by the current GPU driver; Canvas tint + rim still draws.
      }
    }
  }

  private fun drawFallbackTint(canvas: Canvas, view: InkadeAndroidGlassView, width: Float, height: Float) {
    val tint = view.tintArgb
    if (Color.alpha(tint) <= 0) return
    val radius = view.cornerRadiusPx.coerceAtMost(minOf(width, height) * 0.5f)
    fillPaint.color = tint
    canvas.drawRoundRect(0f, 0f, width, height, radius, radius, fillPaint)
  }

  companion object {
    private const val TAG = "InkadeGlass"
    const val SCALE = 2f
  }
}
