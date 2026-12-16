import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  InkadeAndroidGlassTargetView,
  InkadeAndroidGlassView,
  InkadeScrollEdgeBlurView,
  isAndroidAgslRefractionAvailable,
  isAndroidNativeGlassAvailable,
  resolveGlassOpticalParams,
} from "../../../modules/inkade-glass/index.ts";

async function readModuleFile(relativePath: string): Promise<string> {
  return Bun.file(join(import.meta.dir, "../../../modules/inkade-glass", relativePath)).text();
}

describe("inkade-glass local Expo module contracts", () => {
  test("resolveGlassOpticalParams returns calibrated light/dark regular/strong optics", () => {
    expect(resolveGlassOpticalParams({ isDark: false, strong: false })).toEqual({
      blurRadius: 12,
      saturation: 1.65,
      tintColor: "rgba(255, 255, 255, 0.24)",
      tintArgb: 0x3dffffff,
    });
    expect(resolveGlassOpticalParams({ isDark: false, strong: true })).toEqual({
      blurRadius: 15,
      saturation: 1.65,
      tintColor: "rgba(255, 255, 255, 0.32)",
      tintArgb: 0x52ffffff,
    });
    expect(resolveGlassOpticalParams({ isDark: true, strong: false })).toEqual({
      blurRadius: 12,
      saturation: 1.55,
      tintColor: "rgba(26, 28, 36, 0.3)",
      tintArgb: 0x4d1a1c24,
    });
    expect(resolveGlassOpticalParams({ isDark: true, strong: true })).toEqual({
      blurRadius: 15,
      saturation: 1.55,
      tintColor: "rgba(26, 28, 36, 0.4)",
      tintArgb: 0x661a1c24,
    });
  });

  test("availability resolvers stay Bun-safe, require Android, and honor native SDK constants", () => {
    expect(isAndroidNativeGlassAvailable()).toBe(false);
    expect(isAndroidAgslRefractionAvailable()).toBe(false);
    expect(InkadeAndroidGlassTargetView).toBeNull();
    expect(InkadeAndroidGlassView).toBeNull();
    expect(InkadeScrollEdgeBlurView).toBeNull();

    expect(isAndroidNativeGlassAvailable({ isNativeGlassSupported: true }, "android")).toBe(true);
    expect(isAndroidNativeGlassAvailable({ isNativeGlassSupported: false }, "android")).toBe(false);
    expect(isAndroidNativeGlassAvailable({ isNativeGlassSupported: true }, "ios")).toBe(false);
    expect(isAndroidNativeGlassAvailable(null, "android")).toBe(false);

    expect(isAndroidAgslRefractionAvailable({ isAgslRefractionSupported: true }, "android")).toBe(true);
    expect(isAndroidAgslRefractionAvailable({ isAgslRefractionSupported: false }, "android")).toBe(false);
    expect(isAndroidAgslRefractionAvailable({ isAgslRefractionSupported: true }, "ios")).toBe(false);
  });

  test("Expo module config, manifest, podspec, and Android module registration stay aligned", async () => {
    const moduleConfig = JSON.parse(await readModuleFile("expo-module.config.json")) as {
      readonly platforms: readonly string[];
      readonly apple: { readonly modules: readonly string[] };
      readonly android: { readonly modules: readonly string[] };
    };
    expect(moduleConfig.platforms).toEqual(["apple", "android"]);
    expect(moduleConfig.apple.modules).toEqual(["InkadeGlassModule"]);
    expect(moduleConfig.android.modules).toEqual(["app.inkade.mobile.glass.InkadeGlassModule"]);

    const manifest = (await readModuleFile("android/src/main/AndroidManifest.xml")).trim();
    expect(manifest).toBe("<manifest />");

    const podspec = await readModuleFile("ios/InkadeGlass.podspec");
    expect(podspec).toContain("s.dependency 'ExpoModulesCore'");
    expect(podspec).toContain("s.frameworks     = 'UIKit', 'QuartzCore'");
    expect(podspec).toContain(":ios => '15.1'");

    const buildGradle = await readModuleFile("android/build.gradle");
    expect(buildGradle).toContain("id 'com.android.library'");
    expect(buildGradle).toContain("id 'expo-module-gradle-plugin'");
    expect(buildGradle).toContain('namespace "app.inkade.mobile.glass"');
    expect(buildGradle).not.toContain("implementation");

    const moduleKotlin = await readModuleFile(
      "android/src/main/java/app/inkade/mobile/glass/InkadeGlassModule.kt",
    );
    expect(moduleKotlin).toContain('Name("InkadeGlassModule")');
    expect(moduleKotlin).toContain('Constant("isNativeGlassSupported")');
    expect(moduleKotlin).toContain('Constant("isAgslRefractionSupported")');
    expect(moduleKotlin).toContain("Build.VERSION.SDK_INT >= Build.VERSION_CODES.S");
    expect(moduleKotlin).toContain("Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU");
    expect(moduleKotlin).toContain('Name("InkadeAndroidGlassTargetView")');
    expect(moduleKotlin).toContain('Name("InkadeAndroidGlassView")');
    for (const propName of [
      "blurTargetId",
      "blurRadius",
      "saturation",
      "tintColor",
      "isDark",
      "cornerRadius",
      "refractionEnabled",
      "interactive",
    ]) {
      expect(moduleKotlin).toContain(`Prop("${propName}")`);
    }
  });

  test("Android target host records its subtree once into a reusable RenderNode display list", async () => {
    const targetKotlin = await readModuleFile(
      "android/src/main/java/app/inkade/mobile/glass/InkadeAndroidGlassTargetView.kt",
    );
    expect(targetKotlin).toContain("class InkadeAndroidGlassTargetView(");
    expect(targetKotlin).toContain(": ExpoView(context, appContext)");
    expect(targetKotlin).toContain("override fun onMeasure");
    expect(targetKotlin).toContain("MeasureSpec.getSize");
    expect(targetKotlin).toContain("override fun onLayout");
    expect(targetKotlin).toContain('RenderNode("InkadeGlassHost")');
    expect(targetKotlin).toContain("@Volatile");
    expect(targetKotlin).toContain("internal var frameVersion: Long = 0L");
    expect(targetKotlin).toContain("override fun dispatchDraw(canvas: Canvas)");
    expect(targetKotlin).toContain("node.beginRecording()");
    expect(targetKotlin).toContain("super.dispatchDraw(recording)");
    expect(targetKotlin).toContain("node.endRecording()");
    expect(targetKotlin).toContain("frameVersion += 1L");
    expect(targetKotlin).toContain("canvas.drawRenderNode(node)");
  });

  test("Android GPU pipeline uses RenderNode capture, Rec.709 RGB saturation, and AGSL refraction", async () => {
    const viewKotlin = await readModuleFile(
      "android/src/main/java/app/inkade/mobile/glass/InkadeAndroidGlassView.kt",
    );
    expect(viewKotlin).toContain("RenderNode");
    expect(viewKotlin).toContain("InkadeApi31BackdropRenderer");
    expect(viewKotlin).toContain("ViewTreeObserver.OnPreDrawListener");
    expect(viewKotlin).toContain("dispatchTouchEvent");
    expect(viewKotlin).toContain("captureGuard");
    expect(viewKotlin).toContain("override fun draw(canvas: Canvas)");
    expect(viewKotlin).toContain("override fun onLayout");
    expect(viewKotlin).toContain("override fun onMeasure");
    expect(viewKotlin).toContain("addRoundRect");
    expect(viewKotlin).toContain("clipPath");
    expect(viewKotlin).toContain("resolveBackdropTarget");
    expect(viewKotlin).toContain("needsRecapture(this)");
    expect(viewKotlin).toContain("renderer != null && renderer.needsRecapture(this) && !selfInvalidatePending");
    expect(viewKotlin).toContain("dpToPx(14f)");
    expect(viewKotlin).toContain("dpToPx(5.8f)");
    expect(viewKotlin).toContain("dpToPx(0.6f)");
    expect(viewKotlin).not.toContain("android.R.id.content");

    const rendererKotlin = await readModuleFile(
      "android/src/main/java/app/inkade/mobile/glass/InkadeAndroidGlassRenderer.kt",
    );
    expect(rendererKotlin).toContain("RenderNode(\"InkadeGlassBackdrop\")");
    expect(rendererKotlin).toContain("const val SCALE = 2f");
    expect(rendererKotlin).toContain("backdropNode.beginRecording");
    expect(rendererKotlin).toContain("backdropNode.endRecording");
    expect(rendererKotlin).toContain("override fun needsRecapture(view: InkadeAndroidGlassView): Boolean");
    expect(rendererKotlin).toContain("as? InkadeAndroidGlassTargetView");
    expect(rendererKotlin).toContain("sourceNode.hasDisplayList()");
    expect(rendererKotlin).toContain("recordingCanvas.drawRenderNode(sourceNode)");
    expect(rendererKotlin).toContain("lastCapturedFrameVersion = target.frameVersion");
    expect(rendererKotlin).not.toContain("target.draw(recordingCanvas)");
    expect(rendererKotlin).not.toContain("target.draw(");
    expect(rendererKotlin).not.toContain("PorterDuff.Mode.CLEAR");
    expect(rendererKotlin).toContain("Color.rgb(20, 21, 24)");
    expect(rendererKotlin).toContain("recordingCanvas.drawColor(baseColor)");
    expect(rendererKotlin).toContain("RenderEffect.createBlurEffect");
    expect(rendererKotlin).toContain("RenderEffect.createOffsetEffect(0f, 0f)");
    expect(rendererKotlin).toContain("Shader.TileMode.CLAMP");
    expect(rendererKotlin).toContain("ColorMatrixColorFilter(buildRec709SaturationMatrix");
    expect(rendererKotlin).toContain("RenderEffect.createColorFilterEffect");
    expect(rendererKotlin).toContain("Build.VERSION_CODES.TIRAMISU");
    expect(rendererKotlin).toContain("InkadeGlassShaderEffect");
    expect(rendererKotlin).toContain("drawFallbackTint");
    expect(rendererKotlin).toContain("drawInkadeGlassRim");
    expect(rendererKotlin).toContain("Color.argb(24, 15, 23, 42)");
    expect(rendererKotlin).toContain("Color.argb(205, 255, 255, 255)");
    expect(rendererKotlin).toContain("Color.argb(18, 15, 23, 42)");
    expect(rendererKotlin).toContain("Color.argb(34, 15, 23, 42)");
    expect(rendererKotlin).toContain("Color.argb(122, 255, 255, 255)");
    expect(rendererKotlin).toContain("Color.argb(26, 255, 255, 255)");
    expect(rendererKotlin).toContain("Color.argb(64, 0, 0, 0)");

    const shaderKotlin = await readModuleFile(
      "android/src/main/java/app/inkade/mobile/glass/InkadeGlassShader.kt",
    );
    expect(shaderKotlin).toContain("0.2126f");
    expect(shaderKotlin).toContain("0.7152f");
    expect(shaderKotlin).toContain("0.0722f");
    expect(shaderKotlin).toContain("RuntimeShader");
    expect(shaderKotlin).toContain("createRuntimeShaderEffect");
    expect(shaderKotlin).toContain("createChainEffect");
    expect(shaderKotlin).toContain("uniform shader content;");
    expect(shaderKotlin).toContain("float sdRoundedBox");
    expect(shaderKotlin).toContain("smoothstep");
    expect(shaderKotlin).toContain("clamp(samplePos");
    expect(shaderKotlin).toContain("tintColor");
    expect(shaderKotlin).toContain("isDark");
    expect(shaderKotlin).toContain('shader.setFloatUniform("dispersion", 0.85f)');
  });

  test("iOS scroll edge blur uses only public UIKit/QuartzCore APIs and never intercepts touches", async () => {
    const swift = await readModuleFile("ios/InkadeGlassModule.swift");
    expect(swift).toContain("UIVisualEffectView");
    expect(swift).toContain("UIBlurEffect");
    expect(swift).toContain("CAGradientLayer");
    expect(swift).toContain("isUserInteractionEnabled = false");
    expect(swift).toContain("systemThinMaterialDark");
    expect(swift).toContain("systemThinMaterialLight");
    expect(swift).toContain('ViewName("InkadeScrollEdgeBlurView")');
    expect(swift).not.toContain("CAFilter");
    expect(swift).not.toContain("Selector(");
    expect(swift).not.toContain("reversed");
  });
});
