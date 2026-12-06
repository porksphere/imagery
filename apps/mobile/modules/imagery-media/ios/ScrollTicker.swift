import ExpoModulesCore
import UIKit

public class ImageryScrollTickerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImageryScrollTicker")

    View(ScrollTickerView.self) {
      Prop("step") { (view: ScrollTickerView, value: Double) in
        view.step = CGFloat(value)
      }
    }
  }
}

/// A tick for every step a scroll view passes under the finger, or coasting after it: the
/// filmstrip's, one per photo, and the editor's rulers', one per mark. It watches the scroll view it is in from the UI thread, where the
/// scroll happens, so no tick waits on JavaScript or is dropped while it is busy with the photo.
final class ScrollTickerView: ExpoView {
  var step: CGFloat = 0
  private weak var scrollView: UIScrollView?
  private var observation: NSKeyValueObservation?
  private var last: Int?
  private let feedback = UIImpactFeedbackGenerator(style: .light)

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    observation = nil
    guard window != nil else {
      return
    }
    var view = superview
    while let current = view, !(current is UIScrollView) {
      view = current.superview
    }
    guard let found = view as? UIScrollView else {
      return
    }
    scrollView = found
    last = nil
    observation = found.observe(\.contentOffset, options: [.new]) { [weak self] scroll, _ in
      self?.moved(scroll)
    }
  }

  private func moved(_ scroll: UIScrollView) {
    guard step > 0 else {
      return
    }
    // Along whichever way it scrolls: the other is always 0.
    let index = Int(((scroll.contentOffset.x + scroll.contentOffset.y) / step).rounded())
    defer {
      last = index
    }
    // Only a scroll the reader is making: the strip moving along with the viewer stays quiet.
    guard let last, index != last, scroll.isTracking || scroll.isDragging || scroll.isDecelerating else {
      return
    }
    feedback.impactOccurred(intensity: 0.9)
    feedback.prepare()
  }
}
