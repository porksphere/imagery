import ExpoModulesCore
import UIKit

public class ImageryEditorModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImageryEditor")

    AsyncFunction("saveEdit") { (localID: String, edit: [String: Any]) async throws -> Bool in
      try await EditSource.save(localID, edit: edit)
    }

    AsyncFunction("revertEdit") { (localID: String) async throws -> Bool in
      try await EditSource.revert(localID)
    }

    View(EditCanvasView.self) {
      Events("onReady", "onCrop", "onFail")

      Prop("assetId") { (view: EditCanvasView, value: String?) in
        view.canvas.assetID = value
      }
      Prop("edit") { (view: EditCanvasView, value: [String: Any]?) in
        view.canvas.wantedEdit = value.map { PhotoEdit($0) }
      }
      Prop("cropToken") { (view: EditCanvasView, value: Int) in
        view.canvas.cropToken = value
      }
      Prop("mode") { (view: EditCanvasView, value: String) in
        view.canvas.mode = EditCanvas.Mode(rawValue: value) ?? .adjust
      }
      Prop("aspect") { (view: EditCanvasView, value: Double) in
        view.canvas.aspect = CGFloat(value)
      }
      Prop("insets") { (view: EditCanvasView, value: [Double]) in
        if value.count == 4 {
          view.canvas.insets = UIEdgeInsets(top: CGFloat(value[0]), left: CGFloat(value[1]), bottom: CGFloat(value[2]), right: CGFloat(value[3]))
        }
      }

      OnViewDidUpdateProps { (view: EditCanvasView) in
        view.canvas.apply()
      }
    }
  }
}

/// The editor's canvas as React Native mounts it. Everything it does is `EditCanvas`, which knows
/// nothing of Expo, so it can be compiled and checked on its own.
final class EditCanvasView: ExpoView {
  let onReady = EventDispatcher()
  let onCrop = EventDispatcher()
  let onFail = EventDispatcher()
  let canvas = EditCanvas()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    canvas.onReady = { [weak self] payload in
      self?.onReady(payload)
    }
    canvas.onCrop = { [weak self] payload in
      self?.onCrop(payload)
    }
    canvas.onFail = { [weak self] message in
      self?.onFail(["message": message])
    }
    addSubview(canvas)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    canvas.frame = bounds
  }
}
