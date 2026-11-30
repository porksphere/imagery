import ExpoModulesCore

public class NavBarTitleModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NavBarTitle")

    View(NavBarTitleView.self) {
      Prop("subtitle") { (view: NavBarTitleView, subtitle: String?) in
        view.subtitle = subtitle
      }

      Prop("dark") { (view: NavBarTitleView, dark: Bool?) in
        view.dark = dark ?? false
      }

      Prop("inline") { (view: NavBarTitleView, inline: Bool?) in
        view.inline = inline ?? true
      }

      OnViewDidUpdateProps { (view: NavBarTitleView) in
        view.apply()
      }
    }
  }
}

/// react-native-screens sets the large title mode (`always` or `never`) and the title on every
/// header update, and knows nothing of a subtitle, so this view sets what it asks for on the
/// screen's navigation item and sets the mode again whenever the library puts its own back.
///
/// The bar is one per tab, shared by every screen in its stack, so its style is claimed: each
/// view on screen claims the bar, the newest claim wins, and a view leaving the window gives its
/// claim up. A pushed screen enters the window before the one under it leaves, and a cancelled
/// swipe back puts the one under it in and out again while the top one stays, which is why the
/// claims are a list and not one owner.
final class NavBarTitleView: ExpoView {
  var subtitle: String?
  var dark = false
  var inline = true

  private weak var navigationItem: UINavigationItem?
  private weak var bar: UINavigationBar?
  private var modeObservation: NSKeyValueObservation?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      BarClaims.release(self)
      return
    }
    attach()
    apply()
  }

  private func attach() {
    guard let controller = owningController(of: self) else {
      return
    }
    bar = controller.navigationController?.navigationBar
    let item = controller.navigationItem
    if item === navigationItem {
      return
    }
    navigationItem = item
    modeObservation = item.observe(\.largeTitleDisplayMode, options: [.new]) { [weak self] _, _ in
      self?.apply()
    }
  }

  func apply() {
    guard let navigationItem else {
      return
    }
    if inline {
      if let bar, !bar.prefersLargeTitles {
        bar.prefersLargeTitles = true
      }
      if navigationItem.largeTitleDisplayMode != .inline {
        navigationItem.largeTitleDisplayMode = .inline
      }
    }
    let wanted = subtitle?.isEmpty == false ? subtitle : nil
    if navigationItem.subtitle != wanted {
      navigationItem.subtitle = wanted
    }
    if window != nil, let bar {
      BarClaims.claim(bar, by: self)
    }
  }
}

private enum BarClaims {
  private struct Claim {
    weak var bar: UINavigationBar?
    weak var view: NavBarTitleView?
  }

  private static var claims: [Claim] = []

  static func claim(_ bar: UINavigationBar, by view: NavBarTitleView) {
    claims.removeAll { $0.view == nil || $0.view === view }
    claims.append(Claim(bar: bar, view: view))
    restyle(bar)
  }

  static func release(_ view: NavBarTitleView) {
    let bars = claims.filter { $0.view === view }.compactMap(\.bar)
    claims.removeAll { $0.view == nil || $0.bar == nil || $0.view === view }
    for bar in bars {
      restyle(bar)
    }
  }

  private static func restyle(_ bar: UINavigationBar) {
    let dark = claims.last { $0.bar === bar }?.view?.dark ?? false
    let style: UIUserInterfaceStyle = dark ? .dark : .unspecified
    if bar.overrideUserInterfaceStyle != style {
      bar.overrideUserInterfaceStyle = style
    }
  }
}

private func owningController(of view: UIView) -> UIViewController? {
  var responder: UIResponder? = view
  while let next = responder?.next {
    if let controller = next as? UIViewController {
      return controller
    }
    responder = next
  }
  return nil
}
