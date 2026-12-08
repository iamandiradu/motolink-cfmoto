import CoreLocation
import Foundation
import MapKit

/// Place search and driving directions through MapKit, returned as plain
/// dictionaries so the Expo module can hand them straight to JS.
///
/// Kept free of ExpoModulesCore so it can be type-checked on its own.
/// All completions run on the main queue.
final class NavigationService {
  enum NavigationError: LocalizedError {
    case invalidCoordinate
    case noRoute

    var errorDescription: String? {
      switch self {
      case .invalidCoordinate: return "Invalid coordinate"
      case .noRoute: return "No route found"
      }
    }
  }

  /// Search results are capped so the picker list stays short.
  static let maxSearchResults = 10
  /// Half-width of the search region around the rider (about 50 km each way).
  static let searchRadiusMeters: CLLocationDistance = 50_000
  /// Upper bound for the route polyline sent to JS; the engine walks it at 1 Hz.
  static let maxRoutePoints = 2000

  // Held so a new request can cancel a stale one (search runs as the user types).
  private var activeSearch: MKLocalSearch?
  private var activeDirections: MKDirections?

  func search(
    query: String,
    latitude: Double?,
    longitude: Double?,
    completion: @escaping (Result<[[String: Any]], Error>) -> Void
  ) {
    activeSearch?.cancel()

    let request = MKLocalSearch.Request()
    request.naturalLanguageQuery = query
    request.resultTypes = [.address, .pointOfInterest]
    if let latitude, let longitude {
      let center = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
      if CLLocationCoordinate2DIsValid(center) {
        request.region = MKCoordinateRegion(
          center: center,
          latitudinalMeters: Self.searchRadiusMeters * 2,
          longitudinalMeters: Self.searchRadiusMeters * 2
        )
      }
    }

    let search = MKLocalSearch(request: request)
    activeSearch = search
    search.start { [weak self] response, error in
      DispatchQueue.main.async {
        if self?.activeSearch === search { self?.activeSearch = nil }
        if let error {
          completion(.failure(error))
          return
        }
        let items = (response?.mapItems ?? []).prefix(Self.maxSearchResults)
        let results: [[String: Any]] = items.map { item in
          let coordinate = Self.coordinate(of: item)
          return [
            "name": item.name ?? "",
            "address": Self.oneLineAddress(of: item),
            "latitude": coordinate.latitude,
            "longitude": coordinate.longitude,
          ]
        }
        completion(.success(results))
      }
    }
  }

  /// Plans a driving route and returns the first one MapKit offers.
  ///
  /// Steps: MapKit's step 0 is normally a "start" step with empty instructions and
  /// (almost) no length. When step 0 has empty instructions it is dropped and its
  /// points and distance are folded into the following step, so the returned
  /// `steps[k]` is MapKit's step `k + 1`. Otherwise every step is returned as is.
  /// Either way the returned steps cover the route end to end, in order.
  func route(
    fromLat: Double,
    fromLon: Double,
    toLat: Double,
    toLon: Double,
    completion: @escaping (Result<[String: Any], Error>) -> Void
  ) {
    let from = CLLocationCoordinate2D(latitude: fromLat, longitude: fromLon)
    let to = CLLocationCoordinate2D(latitude: toLat, longitude: toLon)
    guard CLLocationCoordinate2DIsValid(from), CLLocationCoordinate2DIsValid(to) else {
      DispatchQueue.main.async { completion(.failure(NavigationError.invalidCoordinate)) }
      return
    }

    activeDirections?.cancel()

    let request = MKDirections.Request()
    request.source = Self.mapItem(at: from)
    request.destination = Self.mapItem(at: to)
    request.transportType = .automobile
    request.requestsAlternateRoutes = false

    let directions = MKDirections(request: request)
    activeDirections = directions
    directions.calculate { [weak self] response, error in
      DispatchQueue.main.async {
        if self?.activeDirections === directions { self?.activeDirections = nil }
        if let error {
          completion(.failure(error))
          return
        }
        guard let route = response?.routes.first else {
          completion(.failure(NavigationError.noRoute))
          return
        }
        completion(.success(Self.dictionary(for: route)))
      }
    }
  }

  // MARK: - Conversion

  private static func dictionary(for route: MKRoute) -> [String: Any] {
    let routeCoords = coordinates(of: route.polyline)
    // One stride for the whole route so the step polylines are thinned at the
    // same density as the overview line.
    let stride = max(1, Int((Double(routeCoords.count) / Double(maxRoutePoints)).rounded(.up)))

    var steps: [[String: Any]] = []
    var carryCoords: [CLLocationCoordinate2D] = []
    var carryDistance: CLLocationDistance = 0
    for (index, step) in route.steps.enumerated() {
      let stepCoords = coordinates(of: step.polyline)
      let trimmed = step.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
      if index == 0 && trimmed.isEmpty && route.steps.count > 1 {
        carryCoords = stepCoords
        carryDistance = step.distance
        continue
      }
      var merged = carryCoords
      // Avoid a duplicate vertex where the carried start step meets this one.
      if let last = merged.last, let first = stepCoords.first,
         last.latitude == first.latitude, last.longitude == first.longitude {
        merged.removeLast()
      }
      merged.append(contentsOf: stepCoords)
      var entry: [String: Any] = [
        "instructions": step.instructions,
        "distance": step.distance + carryDistance,
        "points": flatten(decimate(merged, stride: stride)),
      ]
      if let notice = step.notice, !notice.isEmpty {
        entry["notice"] = notice
      }
      steps.append(entry)
      carryCoords = []
      carryDistance = 0
    }

    return [
      "distance": route.distance,
      "expectedTravelTime": route.expectedTravelTime,
      "points": flatten(decimate(routeCoords, stride: stride)),
      "steps": steps,
    ]
  }

  private static func coordinates(of polyline: MKPolyline) -> [CLLocationCoordinate2D] {
    let count = polyline.pointCount
    guard count > 0 else { return [] }
    var coords = [CLLocationCoordinate2D](repeating: kCLLocationCoordinate2DInvalid, count: count)
    polyline.getCoordinates(&coords, range: NSRange(location: 0, length: count))
    return coords
  }

  /// Keeps every `stride`-th point plus the last one, so ends stay exact.
  private static func decimate(_ coords: [CLLocationCoordinate2D], stride: Int) -> [CLLocationCoordinate2D] {
    guard stride > 1, coords.count > 2 else { return coords }
    var out: [CLLocationCoordinate2D] = []
    out.reserveCapacity(coords.count / stride + 2)
    var i = 0
    while i < coords.count {
      out.append(coords[i])
      i += stride
    }
    if let last = coords.last, (coords.count - 1) % stride != 0 {
      out.append(last)
    }
    return out
  }

  private static func flatten(_ coords: [CLLocationCoordinate2D]) -> [Double] {
    var flat: [Double] = []
    flat.reserveCapacity(coords.count * 2)
    for c in coords {
      flat.append(c.latitude)
      flat.append(c.longitude)
    }
    return flat
  }

  // MARK: - Map item helpers (MKPlacemark is deprecated from iOS 26)

  private static func mapItem(at coordinate: CLLocationCoordinate2D) -> MKMapItem {
    if #available(iOS 26.0, *) {
      let location = CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude)
      return MKMapItem(location: location, address: nil)
    }
    return MKMapItem(placemark: MKPlacemark(coordinate: coordinate))
  }

  private static func coordinate(of item: MKMapItem) -> CLLocationCoordinate2D {
    if #available(iOS 26.0, *) {
      return item.location.coordinate
    }
    return item.placemark.coordinate
  }

  private static func oneLineAddress(of item: MKMapItem) -> String {
    if #available(iOS 26.0, *) {
      if let line = item.address?.shortAddress ?? item.address?.fullAddress {
        return line.replacingOccurrences(of: "\n", with: ", ")
      }
      return ""
    }
    let p = item.placemark
    let street = [p.subThoroughfare, p.thoroughfare].compactMap { $0 }.joined(separator: " ")
    let parts = [street, p.locality ?? "", p.administrativeArea ?? "", p.country ?? ""]
      .filter { !$0.isEmpty }
    return parts.joined(separator: ", ")
  }
}
