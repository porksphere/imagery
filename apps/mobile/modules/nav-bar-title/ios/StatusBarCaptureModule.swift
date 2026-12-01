import ExpoModulesCore

public class StatusBarCaptureModule: Module {
  public func definition() -> ModuleDefinition {
    Name("StatusBarCapture")

    View(StatusBarCaptureView.self) {}
  }
}

/// Hands the status bar to the modal this view is in. UIKit asks a modal that isn't full screen
/// nothing about the status bar unless it captures its appearance, and react-native-screens looks
/// no further than the screen that presented it, so without this a page in the photo viewer could
/// never hide the status bar with its `statusBarHidden`.
final class StatusBarCaptureView: ExpoView {
  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil, var controller = owningController else {
      return
    }
    while let parent = controller.parent {
      controller = parent
    }
    guard controller.presentingViewController != nil, !controller.modalPresentationCapturesStatusBarAppearance else {
      return
    }
    controller.modalPresentationCapturesStatusBarAppearance = true
    controller.setNeedsStatusBarAppearanceUpdate()
  }

  private var owningController: UIViewController? {
    var responder: UIResponder? = self
    while let next = responder?.next {
      if let controller = next as? UIViewController {
        return controller
      }
      responder = next
    }
    return nil
  }
}
