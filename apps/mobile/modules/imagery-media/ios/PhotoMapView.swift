import ExpoModulesCore
import MapKit
import UIKit

public class ImageryPhotoMapModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImageryPhotoMap")

    View(PhotoMapView.self) {
      Events("onOpen", "onArea")

      Prop("ids") { (view: PhotoMapView, value: [String]) in
        view.ids = value
      }
      Prop("latitudes") { (view: PhotoMapView, value: [Double]) in
        view.latitudes = value
      }
      Prop("longitudes") { (view: PhotoMapView, value: [Double]) in
        view.longitudes = value
      }
      Prop("serverUrl") { (view: PhotoMapView, value: String?) in
        view.server = (value, view.server.token)
      }
      Prop("serverToken") { (view: PhotoMapView, value: String?) in
        view.server = (view.server.url, value)
      }

      OnViewDidUpdateProps { (view: PhotoMapView) in
        view.apply()
      }
    }
  }
}

/// One photo on the map, where it was taken. `order` is its place in the list, newest first, so a
/// cluster can show its newest photo, as Photos' map does.
final class PhotoAnnotation: NSObject, MKAnnotation {
  let id: String
  let order: Int
  let coordinate: CLLocationCoordinate2D

  init(id: String, order: Int, coordinate: CLLocationCoordinate2D) {
    self.id = id
    self.order = order
    self.coordinate = coordinate
  }
}

/// A pin as Photos draws them: the photo itself, square and rounded, on a white mount, with how many
/// it stands for when it stands for more than one.
final class PhotoPinView: MKAnnotationView {
  static let side: CGFloat = 58
  private let picture = UIImageView()
  private let count = UILabel()
  private var request: GridRequest?
  private weak var thumbnails: GridThumbnails?
  private(set) var shownID: String?

  override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
    super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
    frame = CGRect(x: 0, y: 0, width: Self.side, height: Self.side)
    centerOffset = CGPoint(x: 0, y: -Self.side / 2)
    backgroundColor = .white
    layer.cornerRadius = 10
    layer.cornerCurve = .continuous
    layer.shadowColor = UIColor.black.cgColor
    layer.shadowOpacity = 0.28
    layer.shadowRadius = 5
    layer.shadowOffset = CGSize(width: 0, height: 2)
    picture.frame = bounds.insetBy(dx: 2.5, dy: 2.5)
    picture.contentMode = .scaleAspectFill
    picture.clipsToBounds = true
    picture.layer.cornerRadius = 8
    picture.layer.cornerCurve = .continuous
    picture.backgroundColor = .secondarySystemFill
    addSubview(picture)
    count.font = .systemFont(ofSize: 12, weight: .semibold)
    count.textColor = .white
    count.textAlignment = .center
    count.backgroundColor = .systemBlue
    count.layer.cornerRadius = 10
    count.layer.masksToBounds = true
    count.isHidden = true
    addSubview(count)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    if let request {
      thumbnails?.cancel(request)
    }
    request = nil
    shownID = nil
    picture.image = nil
  }

  func show(_ id: String, members: Int, thumbnails: GridThumbnails) {
    count.isHidden = members < 2
    if members >= 2 {
      count.text = members > 999 ? "999+" : "\(members)"
      count.sizeToFit()
      let width = max(20, count.bounds.width + 12)
      count.frame = CGRect(x: Self.side - width + 6, y: -6, width: width, height: 20)
    }
    guard shownID != id else {
      return
    }
    if let request {
      thumbnails.cancel(request)
    }
    shownID = id
    self.thumbnails = thumbnails
    picture.image = thumbnails.cached(id)
    let pixels = Self.side * UIScreen.main.scale
    request = thumbnails.request(id, pixels: pixels) { [weak self] image, _ in
      guard let self, self.shownID == id, let image else {
        return
      }
      self.picture.image = image
    }
  }
}

/// Photos' Places: every photo that says where it was taken, on the system's map, gathered into the
/// newest of each cluster as the map zooms out. Tapping one photo opens it; tapping a cluster opens
/// the photos in the area it covers.
final class PhotoMapView: ExpoView, MKMapViewDelegate {
  var ids: [String] = []
  var latitudes: [Double] = []
  var longitudes: [Double] = []
  var server: (url: String?, token: String?) = (nil, nil)

  let onOpen = EventDispatcher()
  let onArea = EventDispatcher()

  private let map = MKMapView()
  private let thumbnails = GridThumbnails()
  private var shown: [String] = []
  private var framed = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    map.delegate = self
    map.pointOfInterestFilter = .excludingAll
    map.showsCompass = true
    map.register(PhotoPinView.self, forAnnotationViewWithReuseIdentifier: "photo")
    map.register(PhotoPinView.self, forAnnotationViewWithReuseIdentifier: "cluster")
    addSubview(map)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    map.frame = bounds
    if !framed && bounds.width > 0 && !map.annotations.isEmpty {
      frameAll(animated: false)
    }
  }

  func apply() {
    if let url = server.url, let token = server.token {
      thumbnails.server = (url: url, token: token)
    } else {
      thumbnails.server = nil
    }
    let next = Array(ids.prefix(min(latitudes.count, longitudes.count)))
    guard next != shown else {
      return
    }
    shown = next
    map.removeAnnotations(map.annotations)
    var annotations: [PhotoAnnotation] = []
    annotations.reserveCapacity(next.count)
    for (i, id) in next.enumerated() {
      let coordinate = CLLocationCoordinate2D(latitude: latitudes[i], longitude: longitudes[i])
      guard CLLocationCoordinate2DIsValid(coordinate) else {
        continue
      }
      // The thumbnails know a photo on this iPhone by its bare local identifier, as the grid's do.
      annotations.append(PhotoAnnotation(id: id.hasPrefix("ph://") ? String(id.dropFirst(5)) : id, order: i, coordinate: coordinate))
    }
    map.addAnnotations(annotations)
    if !framed && bounds.width > 0 {
      frameAll(animated: false)
    }
  }

  /// Opens on the newest photos' part of the world, the way Photos' map opens on where you have been lately.
  private func frameAll(animated: Bool) {
    let photos = map.annotations.compactMap { $0 as? PhotoAnnotation }.sorted { $0.order < $1.order }
    guard !photos.isEmpty else {
      return
    }
    framed = true
    let recent = Array(photos.prefix(200))
    var rect = MKMapRect.null
    for photo in recent {
      let point = MKMapPoint(photo.coordinate)
      rect = rect.union(MKMapRect(x: point.x, y: point.y, width: 0, height: 0))
    }
    let padding = UIEdgeInsets(top: 120, left: 60, bottom: 120, right: 60)
    if rect.size.width < 1 && rect.size.height < 1 {
      map.setRegion(MKCoordinateRegion(center: recent[0].coordinate, latitudinalMeters: 4000, longitudinalMeters: 4000), animated: animated)
    } else {
      map.setVisibleMapRect(rect, edgePadding: padding, animated: animated)
    }
  }

  func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
    if let cluster = annotation as? MKClusterAnnotation {
      let view = mapView.dequeueReusableAnnotationView(withIdentifier: "cluster", for: cluster) as! PhotoPinView
      let members = cluster.memberAnnotations.compactMap { $0 as? PhotoAnnotation }
      if let newest = members.min(by: { $0.order < $1.order }) {
        view.show(newest.id, members: members.count, thumbnails: thumbnails)
      }
      view.displayPriority = .required
      return view
    }
    guard let photo = annotation as? PhotoAnnotation else {
      return nil
    }
    let view = mapView.dequeueReusableAnnotationView(withIdentifier: "photo", for: photo) as! PhotoPinView
    view.clusteringIdentifier = "photos"
    // The newest stays on top where pins crowd.
    view.displayPriority = .defaultHigh
    view.zPriority = MKAnnotationViewZPriority(rawValue: Float(max(0, 1000 - min(photo.order, 1000))))
    view.show(photo.id, members: 1, thumbnails: thumbnails)
    return view
  }

  func mapView(_ mapView: MKMapView, didSelect annotation: MKAnnotation) {
    mapView.deselectAnnotation(annotation, animated: false)
    if let photo = annotation as? PhotoAnnotation {
      onOpen(["id": GridThumbnails.isRemote(photo.id) ? photo.id : "ph://\(photo.id)"])
      return
    }
    guard let cluster = annotation as? MKClusterAnnotation else {
      return
    }
    let members = cluster.memberAnnotations.map(\.coordinate)
    guard let first = members.first else {
      return
    }
    var south = first.latitude, north = first.latitude, west = first.longitude, east = first.longitude
    for c in members {
      south = min(south, c.latitude)
      north = max(north, c.latitude)
      west = min(west, c.longitude)
      east = max(east, c.longitude)
    }
    // A hair wider than the photos themselves, so a rounded coordinate isn't left at the edge.
    let pad = 0.0005
    onArea([
      "south": south - pad,
      "west": west - pad,
      "north": north + pad,
      "east": east + pad,
      "latitude": cluster.coordinate.latitude,
      "longitude": cluster.coordinate.longitude,
      "count": members.count,
    ])
  }
}
