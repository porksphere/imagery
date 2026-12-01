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

      Prop("topEdge") { (view: NavBarTitleView, topEdge: String?) in
        view.topEdge = topEdge
      }

      Prop("keepBar") { (view: NavBarTitleView, keepBar: Bool?) in
        view.keepBar = keepBar ?? false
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
/// The list's top edge effect is set here too, on the list itself: react-native-screens looks for
/// it only down the first subview of each view, which this view, ahead of the list, cuts short.
/// The list is also handed to UIKit as the screen's content scroll view, since a list under
/// wrappers goes unfound and the bar then never pairs with it. Without a style asked for, UIKit's
/// automatic one is the hard band where the window is regular width (a Duo with its side column).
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
  var topEdge: String?
  /// The bar stays put as the page scrolls, never minimizing (iOS 27), as Photos keeps its grid's.
  var keepBar = false

  private weak var navigationItem: UINavigationItem?
  private weak var bar: UINavigationBar?
  private var modeObservation: NSKeyValueObservation?
  private var edgeAttempts = 0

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
      // react-native-screens sets the bar's minimization after the mode in the same update.
      DispatchQueue.main.async { [weak self] in
        self?.applyMinimization()
      }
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
    // Over photos the count is white and set as Photos sets it; elsewhere it is the system's.
    if dark, let wanted {
      var styled = AttributedString(wanted)
      styled.uiKit.foregroundColor = .white
      styled.uiKit.font = UIFont.preferredFont(forTextStyle: .headline)
      if navigationItem.attributedSubtitle != styled {
        navigationItem.subtitle = nil
        navigationItem.attributedSubtitle = styled
        navigationItem.largeAttributedSubtitle = styled
      }
    } else {
      if navigationItem.attributedSubtitle != nil || navigationItem.largeAttributedSubtitle != nil {
        navigationItem.attributedSubtitle = nil
        navigationItem.largeAttributedSubtitle = nil
      }
      if navigationItem.subtitle != wanted {
        navigationItem.subtitle = wanted
      }
    }
    applyMinimization()
    if window != nil, let bar {
      BarClaims.claim(bar, by: self)
    }
    edgeAttempts = 0
    applyTopEdge()
  }

  /// react-native-screens lets a transparent bar minimize as the page scrolls, and puts that back on
  /// every header update. Minimized over the grid, the bar came back when a pinch moved the list a
  /// long way up at once, and UIKit then scrolled the list to its top.
  private func applyMinimization() {
    guard keepBar, let navigationItem else {
      return
    }
    if #available(iOS 27.0, *) {
      // Read by key: whether the item's own may be nil isn't a question for this to answer.
      let current = navigationItem.value(forKey: "navigationBarMinimization") as? UIBarMinimization
      if current?.minimizationBehavior != .never {
        let minimization = UIBarMinimization()
        minimization.minimizationBehavior = .never
        navigationItem.navigationBarMinimization = minimization
      }
    }
  }

  /// The list mounts once the page has measured its width, which can be after the last props
  /// update, so a page without its list yet looks again a few times.
  private func applyTopEdge() {
    guard let topEdge, window != nil, let controller = owningController(of: self) else {
      return
    }
    guard let scroll = contentScrollView(in: controller.view) else {
      edgeAttempts += 1
      if edgeAttempts <= 20 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
          self?.applyTopEdge()
        }
      }
      return
    }
    if controller.contentScrollView(for: .top) !== scroll {
      controller.setContentScrollView(scroll, for: .top)
    }
    // Set only where it differs: the subtitle comes through here as the grid scrolls.
    let effect = scroll.topEdgeEffect
    let hidden = topEdge == "hidden"
    if effect.isHidden != hidden {
      effect.isHidden = hidden
    }
    guard !hidden else {
      return
    }
    switch topEdge {
    case "hard":
      if effect.style != .hard {
        effect.style = .hard
      }
    case "soft":
      if effect.style != .soft {
        effect.style = .soft
      }
    default:
      if effect.style != .automatic {
        effect.style = .automatic
      }
    }
  }
}

/// The outermost scroll view that fills most of the page: the page's list, not a row inside it.
private func contentScrollView(in root: UIView) -> UIScrollView? {
  var queue = [root]
  while !queue.isEmpty {
    let view = queue.removeFirst()
    if let scroll = view as? UIScrollView,
      scroll.bounds.width >= root.bounds.width / 2,
      scroll.bounds.height >= root.bounds.height / 2
    {
      return scroll
    }
    queue.append(contentsOf: view.subviews)
  }
  return nil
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
