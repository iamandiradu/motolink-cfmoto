import CoreGraphics
import CoreText
import CoreVideo
import Foundation

/// A full-screen dash picture drawn with Core Graphics only: no UIKit views,
/// so it can be drawn while the phone is locked or another app is in front.
///
/// Used for the lock-screen probe and the navigation turn card, in the app and
/// in the broadcast extension. Compiled into both targets; keep it free of
/// UIKit so it also builds on macOS.
struct DashCard: Equatable {
  enum Arrow: Equatable {
    /// Signed turn angle in degrees: 0 straight on, negative left, positive right.
    case turn(Double)
    case uturn(left: Bool)
    case arrive
  }

  var arrow: Arrow?
  /// Large text: distance to the turn, or the speed for the probe.
  var big = ""
  /// Street or instruction.
  var line1 = ""
  /// Second line: ETA, remaining distance.
  var line2 = ""
  /// Small grey text at the bottom. The renderer adds its own clock after it.
  var footer = ""
  /// 0xRRGGBB.
  var accent: UInt32 = 0xFF3D97
  /// Probe cards get a red frame so they cannot be mistaken for real pages.
  var probe = false
}

enum CardRenderer {
  /// Draws `card` over the whole context. `clock` is drawn natively, so a
  /// moving clock proves frames are still being made even when JavaScript is
  /// paused.
  static func draw(_ card: DashCard, clock: String, width: Int, height: Int, on cg: CGContext) {
    let bounds = CGRect(x: 0, y: 0, width: width, height: height)
    let w = CGFloat(width)
    let h = CGFloat(height)
    cg.saveGState()
    defer { cg.restoreGState() }

    cg.setFillColor(color(0x0B0B0F))
    cg.fill(bounds)
    if card.probe {
      cg.setStrokeColor(color(0xE0242B))
      cg.setLineWidth(max(4, h * 0.02))
      cg.stroke(bounds.insetBy(dx: h * 0.01, dy: h * 0.01))
    }

    // Bitmap contexts over pixel memory have their origin at the bottom left.
    let footerHeight = (h * 0.13).rounded()
    let content = CGRect(x: 0, y: footerHeight, width: w, height: h - footerHeight)
    let hasArrow = card.arrow != nil
    let arrowBox = CGRect(x: 0, y: content.minY, width: hasArrow ? content.height : 0, height: content.height)
    if let arrow = card.arrow {
      drawArrow(arrow, in: arrowBox.insetBy(dx: content.height * 0.12, dy: content.height * 0.12), accent: color(card.accent), on: cg)
    }

    let textLeft = arrowBox.maxX + h * 0.06
    let textWidth = w - textLeft - h * 0.06
    let bigSize = (content.height * 0.36).rounded()
    let lineSize = (content.height * 0.15).rounded()
    var y = content.maxY - content.height * 0.1 - bigSize * 0.8
    drawText(card.big, size: bigSize, bold: true, color: color(0xFFFFFF), at: CGPoint(x: textLeft, y: y), maxWidth: textWidth, on: cg)
    y -= lineSize * 1.6
    // Street names are long: shrink to 60 % before cutting the end off.
    drawText(
      card.line1, size: lineSize, bold: true, color: color(0xE8E8EE), at: CGPoint(x: textLeft, y: y),
      maxWidth: textWidth, minScale: 0.6, on: cg)
    y -= lineSize * 1.4
    drawText(card.line2, size: lineSize * 0.85, bold: false, color: color(card.accent), at: CGPoint(x: textLeft, y: y), maxWidth: textWidth, on: cg)

    let footerSize = (footerHeight * 0.5).rounded()
    let footer = card.footer.isEmpty ? clock : "\(card.footer)  ·  \(clock)"
    drawText(
      footer, size: footerSize, bold: false, color: color(0x8A8A96),
      at: CGPoint(x: h * 0.04, y: (footerHeight - footerSize) / 2 + footerSize * 0.15),
      maxWidth: w - h * 0.08, on: cg)
  }

  static func color(_ rgb: UInt32) -> CGColor {
    CGColor(
      colorSpace: CGColorSpaceCreateDeviceRGB(),
      components: [
        CGFloat((rgb >> 16) & 0xFF) / 255, CGFloat((rgb >> 8) & 0xFF) / 255, CGFloat(rgb & 0xFF) / 255, 1,
      ]
    ) ?? CGColor(gray: 0, alpha: 1)
  }

  private static func drawText(
    _ text: String, size wanted: CGFloat, bold: Bool, color: CGColor, at point: CGPoint, maxWidth: CGFloat,
    minScale: CGFloat = 1, on cg: CGContext
  ) {
    guard !text.isEmpty, wanted > 0, maxWidth > 0 else { return }
    var size = wanted
    if minScale < 1 {
      let probe = CTFontCreateUIFontForLanguage(bold ? .emphasizedSystem : .system, wanted, nil)
        ?? CTFontCreateWithName("Helvetica" as CFString, wanted, nil)
      let measured = CTLineCreateWithAttributedString(
        NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): probe]))
      let natural = CGFloat(CTLineGetTypographicBounds(measured, nil, nil, nil))
      if natural > maxWidth { size = max(wanted * minScale, (wanted * maxWidth / natural).rounded(.down)) }
    }
    let font =
      CTFontCreateUIFontForLanguage(bold ? .emphasizedSystem : .system, size, nil)
      ?? CTFontCreateWithName((bold ? "Helvetica-Bold" : "Helvetica") as CFString, size, nil)
    let attributes: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): font,
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): color,
    ]
    var line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
    if CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)) > maxWidth {
      let ellipsis = CTLineCreateWithAttributedString(NSAttributedString(string: "\u{2026}", attributes: attributes))
      if let cut = CTLineCreateTruncatedLine(line, Double(maxWidth), .end, ellipsis) { line = cut }
    }
    cg.setShouldAntialias(true)
    cg.textPosition = point
    CTLineDraw(line, cg)
  }

  /// A thick road arrow: a stem coming up from the bottom, then a leg in the
  /// turn direction ending in a head.
  private static func drawArrow(_ arrow: DashCard.Arrow, in box: CGRect, accent: CGColor, on cg: CGContext) {
    let size = min(box.width, box.height)
    let center = CGPoint(x: box.midX, y: box.midY)
    let stroke = size * 0.14
    cg.saveGState()
    defer { cg.restoreGState() }
    cg.setStrokeColor(CGColor(gray: 1, alpha: 1))
    cg.setFillColor(CGColor(gray: 1, alpha: 1))
    cg.setLineWidth(stroke)
    cg.setLineCap(.butt)
    cg.setLineJoin(.round)

    switch arrow {
    case .arrive:
      // A target: ring plus dot.
      cg.setStrokeColor(accent)
      cg.strokeEllipse(in: CGRect(x: center.x - size * 0.38, y: center.y - size * 0.38, width: size * 0.76, height: size * 0.76))
      cg.setFillColor(accent)
      cg.fillEllipse(in: CGRect(x: center.x - size * 0.14, y: center.y - size * 0.14, width: size * 0.28, height: size * 0.28))
    case .uturn(let left):
      let side: CGFloat = left ? -1 : 1
      let radius = size * 0.2
      let start = CGPoint(x: center.x - side * radius, y: box.minY + size * 0.05)
      let top = center.y + size * 0.15
      let path = CGMutablePath()
      path.move(to: start)
      path.addLine(to: CGPoint(x: start.x, y: top))
      path.addArc(
        center: CGPoint(x: center.x, y: top), radius: radius, startAngle: left ? 0 : .pi, endAngle: left ? .pi : 0,
        clockwise: !left)
      let end = CGPoint(x: center.x + side * radius, y: center.y - size * 0.1)
      path.addLine(to: end)
      cg.addPath(path)
      cg.strokePath()
      head(at: end, direction: -.pi / 2, size: size, on: cg)
    case .turn(let degrees):
      let clamped = max(-150, min(150, degrees))
      // 0 points up; positive angles turn clockwise (right).
      let angle = CGFloat(.pi / 2 - clamped * .pi / 180)
      let base = CGPoint(x: center.x, y: box.minY + size * 0.05)
      let bend = CGPoint(x: center.x, y: center.y - size * 0.02)
      let leg = size * 0.36
      let end = CGPoint(x: bend.x + cos(angle) * leg, y: bend.y + sin(angle) * leg)
      let path = CGMutablePath()
      path.move(to: base)
      path.addLine(to: bend)
      path.addLine(to: end)
      cg.addPath(path)
      cg.strokePath()
      head(at: end, direction: angle, size: size, on: cg)
    }
  }

  private static func head(at tip: CGPoint, direction: CGFloat, size: CGFloat, on cg: CGContext) {
    let length = size * 0.26
    let half = size * 0.2
    // Push the tip forward so the head covers the stroke's square end.
    let point = CGPoint(x: tip.x + cos(direction) * length * 0.6, y: tip.y + sin(direction) * length * 0.6)
    let back = CGPoint(x: point.x - cos(direction) * length, y: point.y - sin(direction) * length)
    let normal = direction + .pi / 2
    let path = CGMutablePath()
    path.move(to: point)
    path.addLine(to: CGPoint(x: back.x + cos(normal) * half, y: back.y + sin(normal) * half))
    path.addLine(to: CGPoint(x: back.x - cos(normal) * half, y: back.y - sin(normal) * half))
    path.closeSubpath()
    cg.addPath(path)
    cg.fillPath()
  }

  /// Draws into a BGRA pixel buffer. False when the buffer has no memory to draw on.
  static func render(_ card: DashCard, clock: String, buffer: CVPixelBuffer) -> Bool {
    CVPixelBufferLockBaseAddress(buffer, [])
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    guard let base = CVPixelBufferGetBaseAddress(buffer),
      let cg = CGContext(
        data: base,
        width: CVPixelBufferGetWidth(buffer),
        height: CVPixelBufferGetHeight(buffer),
        bitsPerComponent: 8,
        bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
      )
    else { return false }
    draw(card, clock: clock, width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer), on: cg)
    return true
  }

  /// HH:mm:ss in local time, without DateFormatter's locale cost each frame.
  static func clock(_ date: Date = Date()) -> String {
    let parts = Calendar.current.dateComponents([.hour, .minute, .second], from: date)
    return String(format: "%02d:%02d:%02d", parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0)
  }
}
