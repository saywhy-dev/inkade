package app.inkade.mobile.glass

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class InkadeGlassModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("InkadeGlassModule")

    Constant("isNativeGlassSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    }
    Constant("isAgslRefractionSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
    }

    View(InkadeAndroidGlassTargetView::class) {
      Name("InkadeAndroidGlassTargetView")
    }

    View(InkadeAndroidGlassView::class) {
      Name("InkadeAndroidGlassView")

      Prop("blurTargetId") { view: InkadeAndroidGlassView, value: Int? ->
        view.setBlurTargetId(value)
      }

      Prop("blurRadius") { view: InkadeAndroidGlassView, value: Float ->
        view.setBlurRadiusDp(value)
      }

      Prop("saturation") { view: InkadeAndroidGlassView, value: Float ->
        view.setSaturation(value)
      }

      Prop("tintColor") { view: InkadeAndroidGlassView, value: Int? ->
        view.setTintColor(value)
      }

      Prop("isDark") { view: InkadeAndroidGlassView, value: Boolean ->
        view.setDark(value)
      }

      Prop("cornerRadius") { view: InkadeAndroidGlassView, value: Float ->
        view.setCornerRadiusDp(value)
      }

      Prop("refractionEnabled") { view: InkadeAndroidGlassView, value: Boolean ->
        view.setRefractionEnabled(value)
      }

      Prop("interactive") { view: InkadeAndroidGlassView, value: Boolean ->
        view.setInteractiveMode(value)
      }
    }
  }
}
