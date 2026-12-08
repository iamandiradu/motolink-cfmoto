import AVFoundation
import ExpoModulesCore
import NetworkExtension
import ReplayKit
import UIKit
import UserNotifications

/// Thin native transport for the dash link. Protocol decisions live in
/// TypeScript (src/protocol); this side owns what JavaScript cannot do well:
/// sockets, the video encoder, the RSA key, Wi-Fi join and button capture.
public class MotoLinkModule: Module {
  private let frames = FrameQueue()
  private lazy var server = LinkServer(frames: frames) { [weak self] event in
    self?.forward(event)
  }
  private lazy var capturer = FrameCapturer(frames: frames)
  /// Drawn card (probe, turn card) that replaces the React Native picture.
  private lazy var cards = CardSource(frames: frames)
  /// Main thread only.
  private var cardActive = false
  private var mirrorFramesIn = 0
  private lazy var buttons = ButtonBridge { [weak self] payload in
    self?.sendEvent("onButton", payload)
  }
  private lazy var location: RideLocation = {
    let location = RideLocation()
    location.onFix = { [weak self] fix in self?.sendEvent("onLocation", fix) }
    location.onStatus = { [weak self] message in self?.sendEvent("onLog", ["message": message]) }
    return location
  }()
  private var activeObserver: NSObjectProtocol?
  private let navigation = NavigationService()
  private var encoder: VideoEncoder?
  private var identity: RsaIdentity?
  private var statsTimer: Timer?
  /// Screen mirroring: the broadcast extension delivers ready-made frames.
  private let mirror = MirrorReceiver()
  private let mirrorLock = NSLock()
  private var mirrorActive = false
  private var isMirroring: Bool {
    mirrorLock.lock()
    defer { mirrorLock.unlock() }
    return mirrorActive
  }
  private var lastStats = FrameQueue.Stats()

  public func definition() -> ModuleDefinition {
    Name("MotoLink")

    Events("onConnectionOpen", "onConnectionData", "onConnectionClose", "onVideoStats", "onButton", "onLog", "onMirrorState", "onAudioRoute", "onLocation")

    OnCreate {
      self.frames.onNeedKeyframe = { [weak self] in
        guard let self else { return }
        // Whoever produces the picture right now must restart it.
        if self.isMirroring {
          self.mirror.requestKeyframe()
        } else {
          self.encoder?.requestKeyframe()
        }
      }
      self.mirror.onFrame = { [weak self] data, isKeyframe in
        guard let self else { return }
        self.mirrorLock.lock()
        self.mirrorFramesIn += 1
        self.mirrorLock.unlock()
        self.frames.push(data, isKeyframe: isKeyframe)
      }
      self.mirror.onConnected = { [weak self] in
        self?.setMirroring(true)
      }
      self.mirror.onDisconnected = { [weak self] in
        self?.setMirroring(false)
      }
      self.mirror.start()
      // The bike's Bluetooth shows up as an audio output; that is the cue to offer mirroring.
      self.routeObserver = NotificationCenter.default.addObserver(
        forName: AVAudioSession.routeChangeNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.sendEvent("onAudioRoute", ["outputs": MotoLinkModule.bluetoothOutputs()])
      }
      // A GPS start that came while the app was in the background waits for this.
      self.activeObserver = NotificationCenter.default.addObserver(
        forName: UIApplication.didBecomeActiveNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.location.appBecameActive()
      }
    }

    OnDestroy {
      self.teardownVideo()
      self.server.stop()
      self.buttons.stop()
      self.mirror.stop()
      if let observer = self.routeObserver {
        NotificationCenter.default.removeObserver(observer)
      }
      if let observer = self.activeObserver {
        NotificationCenter.default.removeObserver(observer)
      }
      DispatchQueue.main.async { self.location.stop() }
    }

    // MARK: Network

    Function("getNetworkInfo") { () -> [String: String] in
      // Empty when Wi-Fi has no IPv4 address.
      guard let info = WifiAddress.current() else { return [:] }
      return ["ip": info.ip, "gateway": info.gateway]
    }

    AsyncFunction("joinWifi") { (ssid: String, password: String, promise: Promise) in
      let configuration = NEHotspotConfiguration(ssid: ssid, passphrase: password, isWEP: false)
      // Keep the network configured so iOS rejoins it by itself after an ignition cycle.
      configuration.joinOnce = false
      NEHotspotConfigurationManager.shared.apply(configuration) { error in
        if let error = error as NSError? {
          if error.domain == NEHotspotConfigurationErrorDomain,
            error.code == NEHotspotConfigurationError.alreadyAssociated.rawValue
          {
            promise.resolve(nil)
          } else {
            promise.reject("ERR_WIFI_JOIN", error.localizedDescription)
          }
        } else {
          promise.resolve(nil)
        }
      }
    }

    AsyncFunction("startServers") {
      try self.server.start()
    }

    AsyncFunction("stopServers") {
      self.server.stop()
    }

    AsyncFunction("probe") { (host: String, port: Int, dataBase64: String, timeoutMs: Int, promise: Promise) in
      guard let payload = Data(base64Encoded: dataBase64) else {
        promise.reject("ERR_PROBE", "bad payload")
        return
      }
      self.server.probe(
        host: host,
        port: UInt16(clamping: port),
        payload: payload,
        timeout: Double(timeoutMs) / 1000
      ) { result in
        switch result {
        case .success(let reply):
          promise.resolve(reply.base64EncodedString())
        case .failure(let error):
          promise.reject("ERR_PROBE", String(describing: error))
        }
      }
    }

    Function("send") { (id: String, dataBase64: String) in
      guard let data = Data(base64Encoded: dataBase64) else { return }
      self.server.send(id: id, data: data)
    }

    Function("closeConnection") { (id: String) in
      self.server.close(id: id)
    }

    // MARK: Identity

    AsyncFunction("createIdentity") { () -> String in
      let identity = try RsaIdentity()
      self.identity = identity
      return try identity.publicKeyBase64()
    }

    AsyncFunction("signHuid") { (huid: String) -> String in
      guard let identity = self.identity else {
        throw Exception(name: "ERR_IDENTITY", description: "createIdentity was not called")
      }
      return try identity.sign(huid: huid)
    }

    // MARK: Video

    AsyncFunction("configureVideo") { (config: [String: Int]) in
      let wanted = VideoEncoder.Config(
        width: config["width"] ?? 800,
        height: config["height"] ?? 384,
        fps: config["fps"] ?? 20,
        bitrate: config["bitrate"] ?? 1_500_000,
        keyframeIntervalSec: config["keyframeIntervalSec"] ?? 5
      )
      self.mirror.setConfig(
        MirrorWire.Config(
          width: wanted.width,
          height: wanted.height,
          fps: wanted.fps,
          bitrate: wanted.bitrate,
          keyframeIntervalSec: wanted.keyframeIntervalSec
        ))
      if self.encoder?.config == wanted { return }
      self.teardownVideo()
      let encoder = try VideoEncoder(config: wanted) { [weak self] data, isKeyframe in
        // While the phone screen is mirrored, the app's own picture stays out of the stream.
        guard let self, !self.isMirroring else { return }
        self.frames.push(data, isKeyframe: isKeyframe)
      }
      self.encoder = encoder
      self.frames.reset()
      self.cards.setEncoder(encoder)
      DispatchQueue.main.async {
        self.capturer.start(encoder: encoder)
        self.capturer.paused = self.isMirroring || self.cardActive
        self.startStats()
      }
    }

    AsyncFunction("restartStream") {
      self.frames.reset()
    }

    AsyncFunction("stopVideo") {
      self.teardownVideo()
    }

    // MARK: Buttons

    AsyncFunction("startButtonCapture") { (mode: String, pinVolume: Bool) in
      try self.buttons.start(mode: ButtonBridge.Mode(rawValue: mode) ?? .volume, pinVolume: pinVolume)
    }.runOnQueue(.main)

    AsyncFunction("stopButtonCapture") {
      self.buttons.stop()
    }.runOnQueue(.main)

    AsyncFunction("reannounceButtons") {
      self.buttons.reannounce()
    }.runOnQueue(.main)

    // MARK: Lab (lock-screen probe, turn card)

    /// Replaces the dash pages with a drawn card, or goes back with null.
    Function("setDashCard") { (raw: [String: Any]?) -> Void in
      DispatchQueue.main.async { self.applyCard(raw) }
    }

    /// Tells the broadcast extension to draw a card when the screen goes quiet.
    Function("setMirrorLab") { (fillWhenQuiet: Bool) -> Void in
      self.mirror.setLab(fillWhenQuiet: fillWhenQuiet)
    }

    /// Counters for the probe report.
    Function("getLabStats") { () -> [String: Any] in
      self.labStats()
    }

    // MARK: Navigation (MapKit)

    AsyncFunction("searchPlaces") { (query: String, lat: Double?, lon: Double?, promise: Promise) -> Void in
      self.navigation.search(query: query, latitude: lat, longitude: lon) { result in
        switch result {
        case .success(let places): promise.resolve(places)
        case .failure(let error): promise.reject("ERR_SEARCH", error.localizedDescription)
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("planRoute") { (fromLat: Double, fromLon: Double, toLat: Double, toLon: Double, promise: Promise) -> Void in
      self.navigation.route(fromLat: fromLat, fromLon: fromLon, toLat: toLat, toLon: toLon) { result in
        switch result {
        case .success(let route): promise.resolve(route)
        case .failure(let error): promise.reject("ERR_ROUTE", error.localizedDescription)
        }
      }
    }.runOnQueue(.main)

    // MARK: Ride GPS

    /// Starts GPS fixes (onLocation). Location permission must already be granted.
    AsyncFunction("startLocation") {
      self.location.start()
    }.runOnQueue(.main)

    AsyncFunction("stopLocation") {
      self.location.stop()
    }.runOnQueue(.main)

    /// Keeps GPS running while the phone is locked or another app is in front.
    AsyncFunction("setBackgroundLocation") { (enabled: Bool) in
      self.location.setBackground(enabled)
    }.runOnQueue(.main)

    // MARK: Bike Bluetooth and notifications

    /// Names of the Bluetooth audio devices the phone is playing to right now.
    Function("getBluetoothOutputs") { () -> [String] in
      MotoLinkModule.bluetoothOutputs()
    }

    AsyncFunction("requestNotificationPermission") { (promise: Promise) in
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
        promise.resolve(granted)
      }
    }

    /// Shows a notification now. Used when the bike connects while the app is in the background.
    AsyncFunction("notify") { (title: String, body: String) in
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      content.sound = .default
      let request = UNNotificationRequest(identifier: "motolink.bike", content: content, trigger: nil)
      try await UNUserNotificationCenter.current().add(request)
    }

    // MARK: Live Activity (lock screen and Dynamic Island)

    /// Starts or refreshes the ride Live Activity. iOS only lets it start while
    /// the app is in front; later updates work from the background.
    Function("updateLiveActivity") { (state: [String: Any]) -> Bool in
      if LiveActivityController.update(state: state) { return true }
      return LiveActivityController.start(state: state)
    }

    Function("endLiveActivity") {
      LiveActivityController.end()
    }

    // MARK: Screen mirroring

    Function("isMirroring") { () -> Bool in
      self.isMirroring
    }

    /// Crop, zoom and fit of the mirrored picture; thousandths, see MirrorWire.View.
    Function("setMirrorView") { (view: [String: Int]) in
      self.mirror.setView(
        MirrorWire.View(
          zoom: view["zoom"] ?? 1000,
          trimTop: view["trimTop"] ?? 0,
          trimBottom: view["trimBottom"] ?? 0,
          trimLeft: view["trimLeft"] ?? 0,
          trimRight: view["trimRight"] ?? 0,
          fit: MirrorWire.View.Fit(rawValue: UInt32(clamping: view["fit"] ?? 0)) ?? .auto
        ))
    }

    /// Info strip drawn beside the mirrored picture: three short texts.
    /// Colours are 0xRRGGBB numbers.
    Function("setMirrorStrip") { (strip: [String: Any]) in
      func colour(_ key: String, _ fallback: Int) -> MirrorWire.Strip.Color {
        let value = (strip[key] as? NSNumber)?.intValue ?? fallback
        return .init(red: UInt8((value >> 16) & 0xFF), green: UInt8((value >> 8) & 0xFF), blue: UInt8(value & 0xFF))
      }
      self.mirror.setStrip(
        MirrorWire.Strip(
          enabled: (strip["enabled"] as? Bool) ?? false,
          edge: (strip["edge"] as? String) == "top" ? .top : .bottom,
          height: (strip["height"] as? NSNumber)?.intValue ?? 150,
          left: (strip["left"] as? String) ?? "",
          center: (strip["center"] as? String) ?? "",
          right: (strip["right"] as? String) ?? "",
          background: colour("background", 0x000000),
          text: colour("text", 0xFFFFFF),
          accent: colour("accent", 0xFF3D97)
        ))
    }

    /// Opens the iOS "Screen Broadcast" sheet with this app's extension preselected.
    AsyncFunction("showBroadcastPicker") {
      let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
      picker.preferredExtension = (Bundle.main.bundleIdentifier ?? "") + ".broadcast"
      picker.showsMicrophoneButton = false
      // The picker is a button with no public "press" call; tapping its inner
      // button is the established way to open the sheet from our own control.
      for case let button as UIButton in picker.subviews {
        button.sendActions(for: .touchUpInside)
      }
    }.runOnQueue(.main)

    View(MotoLinkView.self) {
      Prop("label") { (view: MotoLinkView, value: String) in
        view.accessibilityLabel = value
      }
    }
  }

  private var routeObserver: NSObjectProtocol?

  /// Main thread.
  private func applyCard(_ raw: [String: Any]?) {
    var card: DashCard?
    if let raw { card = MotoLinkModule.card(from: raw) }
    cards.setCard(card)
    cardActive = card != nil
    capturer.paused = isMirroring || cardActive
  }

  private func labStats() -> [String: Any] {
    let stats = cards.stats()
    mirrorLock.lock()
    let mirrorFrames = mirrorFramesIn
    mirrorLock.unlock()
    var out: [String: Any] = [:]
    out["background"] = stats.background
    out["cardFrames"] = stats.drawn
    out["submitted"] = stats.encoder.submitted
    out["encoded"] = stats.encoder.encoded
    out["failed"] = stats.encoder.failed
    out["rebuilt"] = stats.encoder.rebuilt
    out["lastError"] = Int(stats.encoder.lastError)
    out["mirrorFrames"] = mirrorFrames
    out["framesSent"] = frames.snapshot().sent
    return out
  }

  private static func card(from raw: [String: Any]) -> DashCard {
    var card = DashCard()
    let angle = (raw["angle"] as? NSNumber)?.doubleValue ?? 0
    switch raw["arrow"] as? String {
    case "turn": card.arrow = .turn(angle)
    case "uturnLeft": card.arrow = .uturn(left: true)
    case "uturnRight": card.arrow = .uturn(left: false)
    case "arrive": card.arrow = .arrive
    default: card.arrow = nil
    }
    card.big = raw["big"] as? String ?? ""
    card.line1 = raw["line1"] as? String ?? ""
    card.line2 = raw["line2"] as? String ?? ""
    card.footer = raw["footer"] as? String ?? ""
    card.accent = UInt32(clamping: (raw["accent"] as? NSNumber)?.intValue ?? 0xFF3D97)
    card.probe = raw["probe"] as? Bool ?? false
    return card
  }

  private static func bluetoothOutputs() -> [String] {
    let bluetooth: Set<AVAudioSession.Port> = [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE]
    return AVAudioSession.sharedInstance().currentRoute.outputs
      .filter { bluetooth.contains($0.portType) }
      .map { $0.portName }
  }

  private func setMirroring(_ active: Bool) {
    mirrorLock.lock()
    let changed = mirrorActive != active
    mirrorActive = active
    mirrorLock.unlock()
    guard changed else { return }
    // Switching source mid-stream: the dash needs a fresh keyframe from the new one.
    frames.reset()
    cards.setPaused(active)
    DispatchQueue.main.async {
      self.capturer.paused = active || self.cardActive
    }
    sendEvent("onMirrorState", ["active": active])
  }

  private func teardownVideo() {
    let old = encoder
    encoder = nil
    cards.setEncoder(nil)
    DispatchQueue.main.async {
      self.capturer.stop()
      self.statsTimer?.invalidate()
      self.statsTimer = nil
      old?.invalidate()
    }
  }

  private func startStats() {
    statsTimer?.invalidate()
    statsTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      guard let self else { return }
      let stats = self.frames.snapshot()
      guard stats.sent != self.lastStats.sent || stats.dropped != self.lastStats.dropped else { return }
      self.lastStats = stats
      self.sendEvent("onVideoStats", ["framesSent": stats.sent, "framesDropped": stats.dropped])
    }
  }

  private func forward(_ event: LinkServer.Event) {
    switch event {
    case .open(let id, let port):
      sendEvent("onConnectionOpen", ["id": id, "port": Int(port)])
    case .data(let id, let port, let bytes):
      sendEvent("onConnectionData", ["id": id, "port": Int(port), "data": bytes.base64EncodedString()])
    case .close(let id, let port):
      sendEvent("onConnectionClose", ["id": id, "port": Int(port)])
    case .log(let message):
      sendEvent("onLog", ["message": message])
    }
  }
}
