import ExpoModulesCore
import QuartzCore
import UIKit

/// Progressive scroll-edge blur backed exclusively by public UIKit / QuartzCore APIs:
/// a `UIVisualEffectView` masked by a white-to-clear `CAGradientLayer`.
public final class InkadeScrollEdgeBlurView: ExpoView {
  private let blurView = UIVisualEffectView(effect: nil)
  private let gradientMask = CAGradientLayer()
  private var edge = "bottom"
  private var isDark = false
  private var falloff: CGFloat = 0.45
  private var enabled = true

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    blurView.isUserInteractionEnabled = false
    blurView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(blurView)
    blurView.layer.mask = gradientMask
    applyConfiguration()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    blurView.frame = bounds
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    gradientMask.frame = bounds
    updateMaskGeometry()
    CATransaction.commit()
  }

  public func setEdge(_ next: String) {
    let normalized = next == "top" ? "top" : "bottom"
    guard normalized != edge else { return }
    edge = normalized
    applyConfiguration()
  }

  public func setIsDark(_ next: Bool) {
    guard next != isDark else { return }
    isDark = next
    applyConfiguration()
  }

  public func setFalloff(_ next: CGFloat) {
    let clamped = max(0.05, min(next, 0.95))
    guard clamped != falloff else { return }
    falloff = clamped
    applyConfiguration()
  }

  public func setEnabled(_ next: Bool) {
    guard next != enabled else { return }
    enabled = next
    applyConfiguration()
  }

  private func applyConfiguration() {
    let style: UIBlurEffect.Style = isDark ? .systemThinMaterialDark : .systemThinMaterialLight
    blurView.effect = UIBlurEffect(style: style)
    blurView.isHidden = !enabled
    gradientMask.isHidden = !enabled
    updateMaskGeometry()
  }

  private func updateMaskGeometry() {
    let clear = UIColor.clear.cgColor
    let visible = UIColor.white.cgColor
    if edge == "top" {
      gradientMask.startPoint = CGPoint(x: 0.5, y: 0.0)
      gradientMask.endPoint = CGPoint(x: 0.5, y: 1.0)
    } else {
      gradientMask.startPoint = CGPoint(x: 0.5, y: 1.0)
      gradientMask.endPoint = CGPoint(x: 0.5, y: 0.0)
    }
    gradientMask.colors = [visible, clear, clear]
    gradientMask.locations = [
      NSNumber(value: 0.0),
      NSNumber(value: Double(falloff)),
      NSNumber(value: 1.0),
    ]
  }
}

public final class InkadeGlassModule: Module {
  public func definition() -> ModuleDefinition {
    Name("InkadeGlassModule")

    View(InkadeScrollEdgeBlurView.self) {
      ViewName("InkadeScrollEdgeBlurView")

      Prop("edge", "bottom") { (view, edge: String) in
        view.setEdge(edge)
      }

      Prop("isDark", false) { (view, isDark: Bool) in
        view.setIsDark(isDark)
      }

      Prop("falloff", 0.45) { (view, falloff: Double) in
        view.setFalloff(CGFloat(falloff))
      }

      Prop("enabled", true) { (view, enabled: Bool) in
        view.setEnabled(enabled)
      }
    }
  }
}
