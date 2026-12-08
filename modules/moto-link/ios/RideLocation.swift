import CoreLocation
import UIKit

/// GPS for the ride, with updates that keep coming while the phone is locked
/// or another app (Waze) is in front.
///
/// expo-location's `watchPositionAsync` sets `allowsBackgroundLocationUpdates`
/// to false, so iOS stops its fixes as soon as MotoLink leaves the screen.
/// This manager is started in the foreground, like a navigation app, and turns
/// background updates on only while a ride is active. "When In Use"
/// permission is enough; iOS shows the blue location pill while it runs in
/// the background.
///
/// A running background location session also keeps the app alive, so the
/// dash link survives when the silent audio is interrupted (a call, Siri).
///
/// All methods must be called on the main thread.
final class RideLocation: NSObject, CLLocationManagerDelegate {
  /// Called with each usable fix.
  var onFix: ([String: Any]) -> Void = { _ in }
  /// Called with a short English status line for the app log.
  var onStatus: (String) -> Void = { _ in }

  /// A fix older than this is a cached one iOS replays on start.
  private static let maxAgeSec: TimeInterval = 15

  private let manager = CLLocationManager()
  private var wanted = false
  private var running = false
  private var background = false

  override init() {
    super.init()
    manager.delegate = self
    manager.activityType = .automotiveNavigation
    manager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
    manager.distanceFilter = kCLDistanceFilterNone
    // The default (true) lets iOS stop updates at a long red light and only
    // resume them once the app is in front again.
    manager.pausesLocationUpdatesAutomatically = false
  }

  /// Info.plist lists the location background mode. Setting
  /// `allowsBackgroundLocationUpdates` without it crashes the app.
  static var hasBackgroundMode: Bool {
    let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] ?? []
    return modes.contains("location")
  }

  /// Starts GPS. Call while the app is in the foreground: with "When In Use"
  /// permission, iOS does not let an app start location from the background.
  func start() {
    wanted = true
    startIfAllowed()
  }

  func stop() {
    wanted = false
    running = false
    manager.stopUpdatingLocation()
    applyBackground(false)
  }

  /// Turns background updates on for a ride and off after it. The updates
  /// themselves keep running in the foreground either way.
  func setBackground(_ enabled: Bool) {
    background = enabled
    guard running else { return }
    applyBackground(enabled)
  }

  private func startIfAllowed() {
    guard wanted, !running else { return }
    switch manager.authorizationStatus {
    case .authorizedWhenInUse, .authorizedAlways:
      break
    case .notDetermined:
      // The JavaScript side asks for permission; the delegate starts us once granted.
      return
    default:
      onStatus("GPS: location access is off for MotoLink")
      return
    }
    if UIApplication.shared.applicationState == .background, !background {
      // Starting now would give no fixes until the app is in front again.
      onStatus("GPS: waiting for the app to come to the front")
      return
    }
    running = true
    applyBackground(background)
    manager.startUpdatingLocation()
    onStatus("GPS: started")
  }

  private func applyBackground(_ enabled: Bool) {
    guard RideLocation.hasBackgroundMode else {
      if enabled { onStatus("GPS: background location mode missing from Info.plist") }
      return
    }
    guard manager.allowsBackgroundLocationUpdates != enabled else { return }
    manager.allowsBackgroundLocationUpdates = enabled
    manager.showsBackgroundLocationIndicator = enabled
    onStatus(enabled ? "GPS: background updates on" : "GPS: background updates off")
  }

  /// Retries a start that waited for the foreground.
  func appBecameActive() {
    startIfAllowed()
  }

  // MARK: CLLocationManagerDelegate

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    switch manager.authorizationStatus {
    case .authorizedWhenInUse, .authorizedAlways:
      startIfAllowed()
    case .denied, .restricted:
      if running {
        running = false
        manager.stopUpdatingLocation()
        applyBackground(false)
        onStatus("GPS: location access was turned off")
      }
    default:
      break
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard running,
      let fix = locations.last(where: {
        $0.horizontalAccuracy >= 0 && abs($0.timestamp.timeIntervalSinceNow) < RideLocation.maxAgeSec
      })
    else { return }
    var payload: [String: Any] = [
      "timestamp": fix.timestamp.timeIntervalSince1970 * 1000,
      "latitude": fix.coordinate.latitude,
      "longitude": fix.coordinate.longitude,
      "accuracy": fix.horizontalAccuracy,
    ]
    // iOS reports a negative value when speed, course or altitude is unknown.
    if fix.speed >= 0 { payload["speed"] = fix.speed }
    if fix.course >= 0 { payload["course"] = fix.course }
    if fix.verticalAccuracy >= 0 { payload["altitude"] = fix.altitude }
    onFix(payload)
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    guard running else { return }
    // locationUnknown is temporary; iOS keeps trying by itself.
    if (error as? CLError)?.code == .locationUnknown { return }
    onStatus("GPS: \(error.localizedDescription)")
  }
}
