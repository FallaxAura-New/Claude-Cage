import Cocoa

private struct MenuBarIconTestFailure: Error, CustomStringConvertible {
    let description: String
}

@main
enum MenuBarIconTests {
    static func check(_ condition: Bool, _ message: String, line: UInt = #line) throws {
        if !condition {
            throw MenuBarIconTestFailure(description: "MenuBarIconTests failed at line \(line): \(message)")
        }
    }

    static func render(_ image: NSImage, scale: Int) throws -> NSBitmapImageRep {
        let width = Int(CageMenuBarIcon.pointSize.width) * scale
        let height = Int(CageMenuBarIcon.pointSize.height) * scale
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: width,
            pixelsHigh: height,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            throw MenuBarIconTestFailure(description: "failed to allocate bitmap")
        }
        rep.size = CageMenuBarIcon.pointSize
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(origin: .zero, size: CageMenuBarIcon.pointSize))
        NSGraphicsContext.restoreGraphicsState()
        return rep
    }

    static func alphaAt(_ rep: NSBitmapImageRep, px: Int, py: Int) -> CGFloat {
        // NSBitmapImageRep.colorAt(x:y:) uses top-left origin.
        return rep.colorAt(x: px, y: py)?.alphaComponent ?? 0
    }

    static func main() throws {
        let icon = CageMenuBarIcon.image()
        try check(icon.isTemplate, "menu bar icon must be marked as a macOS template image")
        try check(icon.size == NSSize(width: 18, height: 18), "menu bar icon logical size must be 18x18 pt")

        for scale in [1, 2] {
            let rep = try render(icon, scale: scale)
            let w = rep.pixelsWide
            let h = rep.pixelsHigh
            var opaquePixels = 0
            var transparentPixels = 0

            for y in 0..<h {
                for x in 0..<w {
                    guard let color = rep.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else {
                        throw MenuBarIconTestFailure(description: "missing color at (\(x),\(y))")
                    }
                    if color.alphaComponent > 0.05 {
                        opaquePixels += 1
                        // Template artwork must remain monochrome black (RGB channels near 0).
                        try check(
                            color.redComponent <= 0.05 && color.greenComponent <= 0.05 && color.blueComponent <= 0.05,
                            "non-monochrome pixel at (\(x),\(y)) scale=\(scale): r=\(color.redComponent) g=\(color.greenComponent) b=\(color.blueComponent)"
                        )
                    } else {
                        transparentPixels += 1
                    }
                }
            }

            try check(opaquePixels > 0, "rendered icon at @\(scale)x has no foreground pixels")
            try check(transparentPixels > 0, "rendered icon at @\(scale)x has no transparent background")

            // Optical padding: corners must remain transparent.
            for (x, y) in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)] {
                try check(alphaAt(rep, px: x, py: y) < 0.05, "corner (\(x),\(y)) at @\(scale)x should be transparent")
            }

            // Key landmarks at @2x (36x36 px) to ensure bars, creature, and eye cutouts remain distinct.
            if scale == 2 {
                // Vertical bars at x=5.5 pt (px 10-11) and x=12.5 pt (px 24-25), y=9.0 pt (px 18).
                try check(alphaAt(rep, px: 10, py: 18) > 0.9, "left vertical bar missing at @2x")
                try check(alphaAt(rep, px: 24, py: 18) > 0.9, "right vertical bar missing at @2x")
                // Cutout gap between left bar and creature center at x=6.25 pt (px 12), y=18.
                try check(alphaAt(rep, px: 12, py: 18) < 0.1, "cutout gap next to left bar missing at @2x")
                // Transparent eyes at x=8.0 pt (px 15-16) and x=10.0 pt (px 19-20), y=8.0 pt (px 15-16).
                try check(alphaAt(rep, px: 15, py: 15) < 0.1, "left eye cutout missing at @2x")
                try check(alphaAt(rep, px: 19, py: 15) < 0.1, "right eye cutout missing at @2x")
                // Solid creature center between eyes at x=9.0 pt (px 17-18), y=8.0 pt (px 15-16).
                try check(alphaAt(rep, px: 17, py: 15) > 0.9, "creature body center missing at @2x")
            }
        }
        print("PASS MenuBarIconTests")
    }
}
