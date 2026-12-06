import ExpoModulesCore
import UIKit

public class ImageryScrollTickerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImageryScrollTicker")

    View(ScrollTickerView.self) {
      Prop("step") { (view: ScrollTickerView, value: Double) in
        view.step = CGFloat(value)
      }
      Prop("marks") { (view: ScrollTickerView, value: Bool) in
        view.marks = value
      }
    }
  }
}

/// A tick for every step a scroll view passes under the finger, or coasting after it: the
/// filmstrip's, one per photo, and the editor's rulers', one per mark. It watches the scroll view
/// it is in from the UI thread, where the scroll happens, so no tick waits on JavaScript or is
/// dropped while it is busy with the photo.
final class ScrollTickerView: ExpoView {
  var step: CGFloat = 0
  /// Tick as each multiple of `step` goes by, a ruler's marks under its line. Otherwise it is as
  /// the nearest multiple becomes another, half a step on: a strip's choice moving to the next.
  var marks = false
  private weak var scrollView: UIScrollView?
  private var observation: NSKeyValueObservation?
  private var last: CGFloat?
  /// The step last ticked for: a finger resting across a mark doesn't tick for it again and again.
  private var ticked: Int?
  private var prepared: CFTimeInterval = 0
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
    ticked = nil
    observation = found.observe(\.contentOffset, options: [.new]) { [weak self] scroll, _ in
      self?.moved(scroll)
    }
  }

  private func moved(_ scroll: UIScrollView) {
    guard step > 0 else {
      return
    }
    // Along whichever way it scrolls: the other is always 0.
    var offset = scroll.contentOffset.x + scroll.contentOffset.y
    if marks {
      // No marks past the ends, where a pull stretches it.
      let end = max(scroll.contentSize.width - scroll.bounds.width, scroll.contentSize.height - scroll.bounds.height, 0)
      offset = min(max(offset, 0), end)
    }
    defer {
      last = offset
    }
    guard let last else {
      return
    }
    // Only a scroll the reader is making: the strip moving along with the viewer stays quiet.
    guard scroll.isTracking || scroll.isDragging || scroll.isDecelerating else {
      ticked = nil
      return
    }
    // The engine goes back to sleep in a second or two, and a tick that has to wake it comes late or not at all.
    let now = CACurrentMediaTime()
    if now - prepared > 1 {
      feedback.prepare()
      prepared = now
    }
    let index: Int
    if marks {
      let before = (last / step).rounded(.down)
      let after = (offset / step).rounded(.down)
      guard before != after else {
        return
      }
      // The mark gone by: going up the one now behind, going down the one just left.
      index = Int(after > before ? after : after + 1)
    } else {
      index = Int((offset / step).rounded())
      if ticked == nil {
        ticked = Int((last / step).rounded())
      }
    }
    guard index != ticked else {
      return
    }
    ticked = index
    feedback.impactOccurred(intensity: 0.9)
    feedback.prepare()
    prepared = now
  }
}
