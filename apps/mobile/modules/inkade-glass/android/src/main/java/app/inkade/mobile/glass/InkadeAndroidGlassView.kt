package app.inkade.mobile.glass

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.Build
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.view.View.MeasureSpec
import android.view.ViewTreeObserver
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * GPU-only Android glass view (API 31+). Captures the live sibling blur target (or the auto
 * window-content backdrop) into a downsampled `RenderNode`, then draws:
 *
 * 1. GPU Gaussian blur (`RenderEffect.createBlurEffect`, `SCALE = 2f` -> 1/4 pixels)
 * 2. Rec.709 saturation lift (`ColorMatrixColorFilter`)
 * 3. Optional API 33+ AGSL liquid-glass refraction/rim (`RuntimeShader`)
 *
 * React children are laid out above the backdrop and never intercepted for touches.
 */
class InkadeAndroidGlassView(
  context: Context,
  appContext: AppContext,
) : ExpoView(context, appContext) {
  private var blurTargetId: Int? = null
  private var blurRadiusDp = 18f
  private var saturationField = 1.65f
  private var tintArgbField = Color.TRANSPARENT
  private var isDarkField = false
  private var cornerRadiusDp = 20f
  private var refractionEnabledField = true
  private var interactiveField = false

  private val clipPath = Path()
  private val clipRect = RectF()
  private val fallbackFillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val fallbackRimPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private var backdropRenderer: InkadeGlassBackdropRenderer? = null
  private var observedTreeObserver: ViewTreeObserver? = null
  private var selfInvalidatePending = false

  private val preDrawListener = ViewTreeObserver.OnPreDrawListener {
    if (isAttachedToWindow && isShown && width > 0 && height > 0) {
      val renderer = backdropRenderer
      if (renderer != null && renderer.needsRecapture(this) && !selfInvalidatePending) {
        renderer.markDirty()
        selfInvalidatePending = true
        invalidate()
      }
    }
    true
  }

  init {
    setWillNotDraw(false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      backdropRenderer = InkadeApi31BackdropRenderer(this)
    }
  }

  fun setBlurTargetId(value: Int?) {
    if (blurTargetId == value) return
    blurTargetId = value
    markDirty()
  }

  fun setBlurRadiusDp(value: Float) {
    val clamped = value.coerceIn(0f, 40f)
    if (blurRadiusDp == clamped) return
    blurRadiusDp = clamped
    markDirty()
  }

  fun setSaturation(value: Float) {
    val clamped = value.coerceIn(1f, 2.2f)
    if (saturationField == clamped) return
    saturationField = clamped
    markDirty()
  }

  fun setTintColor(value: Int?) {
    val resolved = value ?: Color.TRANSPARENT
    if (tintArgbField == resolved) return
    tintArgbField = resolved
    markDirty()
  }

  fun setDark(value: Boolean) {
    if (isDarkField == value) return
    isDarkField = value
    markDirty()
  }

  fun setCornerRadiusDp(value: Float) {
    val clamped = value.coerceIn(0f, 1000f)
    if (cornerRadiusDp == clamped) return
    cornerRadiusDp = clamped
    markDirty()
  }

  fun setRefractionEnabled(value: Boolean) {
    if (refractionEnabledField == value) return
    refractionEnabledField = value
    markDirty()
  }

  fun setInteractiveMode(value: Boolean) {
    interactiveField = value
    if (!value) {
      animate().cancel()
      scaleX = 1f
      scaleY = 1f
    }
  }

  internal val blurRadiusPx: Float
    get() = dpToPx(blurRadiusDp)

  internal val saturationValue: Float
    get() = saturationField

  internal val tintArgb: Int
    get() = tintArgbField

  internal val isDarkMode: Boolean
    get() = isDarkField

  internal val cornerRadiusPx: Float
    get() = dpToPx(cornerRadiusDp)

  internal val edgeBandPx: Float
    get() = dpToPx(14f)

  internal val refractionStrengthPx: Float
    get() = dpToPx(5.8f)

  internal val refractionEnabled: Boolean
    get() = refractionEnabledField

  internal val rimStrokeWidthPx: Float
    get() = maxOf(1f, dpToPx(0.75f))

  internal val outerContourStrokeWidthPx: Float
    get() = maxOf(1f, dpToPx(0.6f))

  internal fun dpToPx(value: Float): Float =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, resources.displayMetrics)

  internal fun resolveBackdropTarget(): View? {
    val targetId = blurTargetId ?: return null
    val explicit = try {
      appContext.findView<View>(targetId)
    } catch (_: Throwable) {
      null
    }
    if (explicit == null || explicit === this) return null
    // Never capture an ancestor that contains this glass view: that would record
    // drawRenderNode(glassNode) into backdropNode while glassNode records drawRenderNode(backdropNode),
    // creating a RenderNode cycle that overflows HWUI RenderNode::prepareTreeImpl.
    var ancestor = parent
    while (ancestor is View) {
      if (ancestor === explicit) return null
      ancestor = ancestor.parent
    }
    return explicit
  }

  private fun markDirty() {
    backdropRenderer?.markDirty()
    selfInvalidatePending = true
    invalidate()
  }

  private fun ensureClipPath(): Path {
    val widthPx = width.toFloat()
    val heightPx = height.toFloat()
    val radius = cornerRadiusPx.coerceAtMost(minOf(widthPx, heightPx) * 0.5f)
    clipPath.reset()
    clipRect.set(0f, 0f, widthPx, heightPx)
    if (radius <= 0f) {
      clipPath.addRect(clipRect, Path.Direction.CW)
    } else {
      clipPath.addRoundRect(clipRect, radius, radius, Path.Direction.CW)
    }
    return clipPath
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val observer = viewTreeObserver
    if (observer.isAlive) {
      observer.addOnPreDrawListener(preDrawListener)
      observedTreeObserver = observer
    }
    markDirty()
  }

  override fun onDetachedFromWindow() {
    val observer = observedTreeObserver
    if (observer != null && observer.isAlive) {
      observer.removeOnPreDrawListener(preDrawListener)
    }
    observedTreeObserver = null
    selfInvalidatePending = false
    backdropRenderer?.release()
    super.onDetachedFromWindow()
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
    // LinearLayout whose default onLayout would otherwise re-shuffle or drop glass children.
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    markDirty()
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (interactiveField) {
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> animatePressScale(0.985f)
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> animatePressScale(1f)
      }
    }
    return super.dispatchTouchEvent(event)
  }

  private fun animatePressScale(target: Float) {
    animate().cancel()
    animate()
      .scaleX(target)
      .scaleY(target)
      .setDuration(120L)
      .start()
  }

  override fun draw(canvas: Canvas) {
    if (captureGuard.get() == true) return
    super.draw(canvas)
  }

  override fun dispatchDraw(canvas: Canvas) {
    if (captureGuard.get() == true) return
    selfInvalidatePending = false
    val widthPx = width
    val heightPx = height
    val hasSize = widthPx > 0 && heightPx > 0
    val renderer = backdropRenderer
    if (hasSize) {
      if (renderer != null && isAttachedToWindow && isShown) {
        val clip = ensureClipPath()
        canvas.save()
        canvas.clipPath(clip)
        renderer.drawBackdrop(canvas, this)
        canvas.restore()
      } else {
        drawFallbackBackground(canvas, widthPx.toFloat(), heightPx.toFloat())
      }
    }
    if (hasSize && renderer != null && isAttachedToWindow && isShown) {
      canvas.save()
      canvas.clipPath(ensureClipPath())
      super.dispatchDraw(canvas)
      canvas.restore()
    } else {
      super.dispatchDraw(canvas)
    }
    if (hasSize) {
      if (renderer != null) {
        renderer.drawRim(canvas, this)
      } else {
        val radius = cornerRadiusPx.coerceAtMost(minOf(widthPx.toFloat(), heightPx.toFloat()) * 0.5f)
        drawInkadeGlassRim(
          canvas,
          widthPx.toFloat(),
          heightPx.toFloat(),
          radius,
          isDarkField,
          rimStrokeWidthPx,
          outerContourStrokeWidthPx,
          fallbackRimPaint,
        )
      }
    }
  }

  private fun drawFallbackBackground(canvas: Canvas, widthPx: Float, heightPx: Float) {
    val tint = tintArgbField
    if (Color.alpha(tint) <= 0) return
    val radius = cornerRadiusPx.coerceAtMost(minOf(widthPx, heightPx) * 0.5f)
    fallbackFillPaint.color = tint
    canvas.drawRoundRect(0f, 0f, widthPx, heightPx, radius, radius, fallbackFillPaint)
  }

  companion object {
    internal val captureGuard: ThreadLocal<Boolean> = object : ThreadLocal<Boolean>() {
      override fun initialValue(): Boolean = false
    }
  }
}
