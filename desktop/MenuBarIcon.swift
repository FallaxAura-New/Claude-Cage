import Cocoa

// Map the two ink colors of logo.png to opacities of the system menu bar tint.
enum CageMenuBarIcon {
    static let pointSize = NSSize(width: 18, height: 18)

    static func image() -> NSImage {
        let image = NSImage(size: pointSize, flipped: true) { _ in
            // Keep the arms, body and four feet connected behind the two bars.
            // At 1x a half-point offset blurs the eyes into the bars.
            let inset: CGFloat = NSGraphicsContext.current?.cgContext.ctm.a == 1 ? 7 : 6.5
            let character = NSBezierPath(rect: NSRect(x: 3.25, y: 5, width: 11.5, height: 7.5))
            character.appendRect(NSRect(x: 1.75, y: 8.5, width: 14.5, height: 2))
            for x: CGFloat in [4, inset, 17 - inset, 13] {
                character.appendRect(NSRect(x: x, y: 12, width: 1, height: 2))
            }
            NSColor.black.withAlphaComponent(0.55).setFill()
            character.fill()

            NSColor.black.setFill()
            let frame = NSBezierPath(rect: NSRect(x: 0, y: 1, width: 18, height: 16))
            frame.windingRule = .evenOdd
            frame.appendRect(NSRect(x: 1.5, y: 2.5, width: 15, height: 13))
            frame.fill()
            for x: CGFloat in [5, 12] {
                NSRect(x: x, y: 2, width: 1, height: 14).fill()
            }
            for x: CGFloat in [inset, 17 - inset] {
                NSRect(x: x, y: inset, width: 1, height: 2).fill()
            }
            return true
        }
        image.isTemplate = true
        return image
    }
}
