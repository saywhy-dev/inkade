package app.inkade.mobile.glass

import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * Rec.709 luminance saturation matrix. Pure grays stay exactly gray (row sums equal 1.0) while
 * chromatic content (space dots, code tokens, Mermaid accents, tags) recovers iOS-like vividness.
 */
internal fun buildRec709SaturationMatrix(saturation: Float): ColorMatrix {
  val s = saturation.coerceIn(1f, 2.2f)
  val lumR = 0.2126f
  val lumG = 0.7152f
  val lumB = 0.0722f
  val inverse = 1f - s
  val values = FloatArray(20)
  values[0] = lumR * inverse + s
  values[1] = lumG * inverse
  values[2] = lumB * inverse
  values[3] = 0f
  values[4] = 0f
  values[5] = lumR * inverse
  values[6] = lumG * inverse + s
  values[7] = lumB * inverse
  values[8] = 0f
  values[9] = 0f
  values[10] = lumR * inverse
  values[11] = lumG * inverse
  values[12] = lumB * inverse + s
  values[13] = 0f
  values[14] = 0f
  values[15] = 0f
  values[16] = 0f
  values[17] = 0f
  values[18] = 1f
  values[19] = 0f
  return ColorMatrix(values)
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal class InkadeGlassShaderEffect {
  private val shader = RuntimeShader(SHADER_SOURCE)

  fun wrap(
    input: RenderEffect,
    nodeWidth: Float,
    nodeHeight: Float,
    cornerRadius: Float,
    edgeBand: Float,
    refractionStrength: Float,
    tintArgb: Int,
    isDark: Boolean,
  ): RenderEffect {
    val width = maxOf(nodeWidth, 1f)
    val height = maxOf(nodeHeight, 1f)
    shader.setFloatUniform("nodeSize", width, height)
    shader.setFloatUniform("cornerRadius", cornerRadius.coerceAtLeast(0f))
    shader.setFloatUniform("edgeBand", edgeBand.coerceAtLeast(0.5f))
    shader.setFloatUniform("refractionStrength", refractionStrength.coerceIn(0f, 16f))
    shader.setFloatUniform("dispersion", 0.85f)
    shader.setFloatUniform(
      "tintColor",
      Color.red(tintArgb) / 255f,
      Color.green(tintArgb) / 255f,
      Color.blue(tintArgb) / 255f,
      Color.alpha(tintArgb) / 255f,
    )
    shader.setFloatUniform("isDark", if (isDark) 1f else 0f)
    val runtimeEffect = RenderEffect.createRuntimeShaderEffect(shader, "content")
    return RenderEffect.createChainEffect(runtimeEffect, input)
  }
}

private const val SHADER_SOURCE = """
uniform shader content;
uniform float2 nodeSize;
uniform float cornerRadius;
uniform float edgeBand;
uniform float refractionStrength;
uniform float dispersion;
uniform float4 tintColor;
uniform float isDark;

float sdRoundedBox(float2 p, float2 halfSize, float radius) {
  float2 q = abs(p) - halfSize + radius;
  return min(max(q.x, q.y), 0.0) + length(max(q, float2(0.0))) - radius;
}

float2 sdRoundedBoxGradient(float2 p, float2 halfSize, float radius) {
  float2 q = abs(p) - halfSize + radius;
  float2 s = float2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
  if (q.x > 0.0 && q.y > 0.0) {
    float2 outside = max(q, float2(0.0));
    float len = length(outside);
    if (len < 0.0001) {
      return float2(0.0);
    }
    return s * outside / len;
  }
  if (q.x > q.y) {
    return float2(s.x, 0.0);
  }
  return float2(0.0, s.y);
}

vec4 main(vec2 fragCoord) {
  float2 size = max(nodeSize, float2(4.0));
  float2 center = size * 0.5;
  float2 p = fragCoord - center;
  float halfMin = min(center.x, center.y);
  float r = clamp(cornerRadius, 0.0, max(halfMin - 1.0, 0.0));
  float d = sdRoundedBox(p, center, r);
  float insideDistance = max(-d, 0.0);
  float band = max(edgeBand, 0.5);
  float edgeFactor = 1.0 - smoothstep(0.0, band, insideDistance);
  float2 grad = sdRoundedBoxGradient(p, center, r);
  float bend = edgeFactor * edgeFactor * refractionStrength;
  float2 samplePos = fragCoord - grad * bend;
  float2 minCoord = float2(1.0);
  float2 maxCoord = max(size - float2(1.0), minCoord);
  float2 baseCoord = clamp(samplePos, minCoord, maxCoord);
  float dispersionAmount = dispersion * edgeFactor;
  float2 redCoord = clamp(samplePos + grad * dispersionAmount, minCoord, maxCoord);
  float2 blueCoord = clamp(samplePos - grad * dispersionAmount, minCoord, maxCoord);
  vec4 baseSample = content.eval(baseCoord);
  float redChannel = content.eval(redCoord).r;
  float blueChannel = content.eval(blueCoord).b;
  vec4 lens = vec4(redChannel, baseSample.g, blueChannel, baseSample.a);

  float alpha = lens.a;
  vec3 straight = lens.rgb / max(alpha, 0.001);
  float tintAlpha = clamp(tintColor.a, 0.0, 1.0);
  vec3 tinted = mix(straight, tintColor.rgb, tintAlpha);

  float vertical = 1.0 - clamp(fragCoord.y / size.y, 0.0, 1.0);
  float topWeight = pow(vertical, 4.0);
  float bottomWeight = pow(1.0 - vertical, 5.0);
  float rimStrength = isDark > 0.5 ? 0.20 : 0.30;
  float shadeStrength = isDark > 0.5 ? 0.16 : 0.08;
  float allAroundRim = edgeFactor * (isDark > 0.5 ? 0.05 : 0.07);
  float topRim = topWeight * edgeFactor * rimStrength + allAroundRim;
  float bottomFold = bottomWeight * edgeFactor * shadeStrength;
  tinted = tinted + vec3(topRim) * (1.0 - tinted * 0.35);
  tinted = tinted * (1.0 - bottomFold);
  tinted = clamp(tinted, vec3(0.0), vec3(1.0));

  float outAlpha = max(alpha, tintAlpha);
  return vec4(tinted * outAlpha, outAlpha);
}
"""
