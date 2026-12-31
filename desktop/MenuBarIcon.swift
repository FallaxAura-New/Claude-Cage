import Cocoa

// Monochrome template silhouette for the macOS menu bar NSStatusItem (#2161).
// Drawn with vector geometry on an 18x18 pt grid aligned to 0.5 pt steps so
// @1x and @2x displays stay crisp while AppKit adapts tinting for light/dark
// menu bars, wallpaper translucency, highlight, and inactive displays.
enum CageMenuBarIcon {
    static let pointSize = NSSize(width: 18, height: 18)

    static func image() -> NSImage {
        let image = NSImage(size: pointSize, flipped: true) { rect in
            draw(in: rect)
            return true
        }
        image.isTemplate = true
        return image
    }

    static func draw(in rect: NSRect) {
        guard let context = NSGraphicsContext.current else { return }
        context.saveGraphicsState()
        defer { context.restoreGraphicsState() }

        let scaleX = rect.width / pointSize.width
        let scaleY = rect.height / pointSize.height
        let transform = NSAffineTransform()
        transform.translateX(by: rect.minX, yBy: rect.minY)
        transform.scaleX(by: scaleX, yBy: scaleY)
        transform.concat()

        NSColor.black.setFill()
        NSColor.black.setStroke()

        // 1. Creature silhouette inside the cage (body, side arms, four legs).
        let creature = NSBezierPath()
        creature.appendRect(NSRect(x: 3.5, y: 5.5, width: 11.0, height: 6.0))
        creature.appendRect(NSRect(x: 3.0, y: 8.0, width: 0.5, height: 2.0))
        creature.appendRect(NSRect(x: 14.5, y: 8.0, width: 0.5, height: 2.0))
        creature.appendRect(NSRect(x: 3.5, y: 11.5, width: 1.0, height: 2.0))
        creature.appendRect(NSRect(x: 7.0, y: 11.5, width: 1.0, height: 2.0))
        creature.appendRect(NSRect(x: 10.0, y: 11.5, width: 1.0, height: 2.0))
        creature.appendRect(NSRect(x: 13.5, y: 11.5, width: 1.0, height: 2.0))
        creature.fill()

        // 2. Transparent cutouts for eyes and subtle bar separation gaps so the
        // bars stay distinct from the creature in monochrome template rendering.
        context.compositingOperation = .clear
        NSRect(x: 7.5, y: 7.0, width: 1.0, height: 2.0).fill()
        NSRect(x: 9.5, y: 7.0, width: 1.0, height: 2.0).fill()
        NSRect(x: 4.5, y: 5.0, width: 2.0, height: 8.5).fill()
        NSRect(x: 11.5, y: 5.0, width: 2.0, height: 8.5).fill()

        // 3. Outer cage frame and two vertical bars.
        context.compositingOperation = .sourceOver
        NSColor.black.setFill()
        NSColor.black.setStroke()

        let framePath = NSBezierPath(
            roundedRect: NSRect(x: 1.75, y: 2.75, width: 14.5, height: 12.5),
            xRadius: 1.5,
            yRadius: 1.5
        )
        framePath.lineWidth = 1.5
        framePath.stroke()

        NSRect(x: 5.0, y: 2.75, width: 1.0, height: 12.5).fill()
        NSRect(x: 12.0, y: 2.75, width: 1.0, height: 12.5).fill()
    }
}
