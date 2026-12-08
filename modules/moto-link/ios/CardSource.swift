import CoreVideo
import UIKit

/// The app's own dash picture as a drawn card (lock-screen probe, turn card)
/// instead of a snapshot of the React Native view.
///
/// FrameCapturer runs on CADisplayLink and snapshots UIKit views, and both
/// stop once the phone is locked. This draws with Core Graphics on a plain
/// timer, so it keeps producing frames as long as iOS keeps the app running
/// (background GPS during a ride). Whether the hardware encoder still accepts
/// them while locked is what the probe is for.
final class CardSource {
  struct Stats {
    var drawn = 0
    var encoder = VideoEncoder.Counts()
    var background = false
  }

  private let queue = DispatchQueue(label: "motolink.card")
  private let frames: FrameQueue
  private var timer: DispatchSourceTimer?
  private var encoder: VideoEncoder?
  private var card: DashCard?
  private var paused = false
  private var drawn = 0
  private var lastDraw: CFAbsoluteTime = 0
  /// Read on the main thread, used on the card queue.
  private var background = false
  private var stateObservers: [NSObjectProtocol] = []

  init(frames: FrameQueue) {
    self.frames = frames
    let center = NotificationCenter.default
    for (name, value) in [
      (UIApplication.didEnterBackgroundNotification, true), (UIApplication.willEnterForegroundNotification, false),
    ] {
      stateObservers.append(
        center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
          self?.queue.async { self?.background = value }
        })
    }
  }

  deinit {
    for observer in stateObservers { NotificationCenter.default.removeObserver(observer) }
  }

  /// True while a card replaces the React Native picture.
  var isActive: Bool {
    queue.sync { card != nil }
  }

  func setEncoder(_ encoder: VideoEncoder?) {
    queue.async {
      self.encoder = encoder
      self.restartTimer()
    }
  }

  /// nil goes back to the normal dash pages.
  func setCard(_ card: DashCard?) {
    queue.async {
      let wasActive = self.card != nil
      self.card = card
      if wasActive != (card != nil) {
        // The dash needs a keyframe from the new source.
        self.encoder?.requestKeyframe()
        self.restartTimer()
      }
    }
  }

  /// While mirroring, the extension's picture goes out instead.
  func setPaused(_ paused: Bool) {
    queue.async { self.paused = paused }
  }

  func stats() -> Stats {
    queue.sync { Stats(drawn: drawn, encoder: encoder?.snapshot() ?? .init(), background: background) }
  }

  /// Caller is on `queue`.
  private func restartTimer() {
    timer?.cancel()
    timer = nil
    guard card != nil, encoder != nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: 0.05)
    timer.setEventHandler { [weak self] in self?.tick() }
    timer.resume()
    self.timer = timer
  }

  private func tick() {
    guard !paused, let card, let encoder else { return }
    // Text changes slowly: 10 fps while the dash pulls, a trickle otherwise.
    let interval = frames.isBeingPulled() ? 0.1 : 0.5
    let now = CFAbsoluteTimeGetCurrent()
    guard now - lastDraw >= interval, let buffer = encoder.makePixelBuffer() else { return }
    lastDraw = now
    drawn += 1
    var shown = card
    if card.probe {
      let counts = encoder.snapshot()
      let state = background ? "BG" : "FG"
      shown.footer = "APP \(state) · frame \(drawn) · ok \(counts.encoded) · err \(counts.failed)"
    }
    guard CardRenderer.render(shown, clock: CardRenderer.clock(), buffer: buffer) else { return }
    encoder.encode(buffer)
  }
}
