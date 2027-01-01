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

            // The lighter body continues behind both bars and out to the hands.
            // Sample each pixel from the outside edge on both halves of the symmetric icon.
            func alpha(_ x: Int, _ y: Int) -> CGFloat {
                alphaAt(rep, px: x * scale + (x >= 9 ? scale - 1 : 0), py: y * scale)
            }
            for x in [2, 4, 6, 9, 11, 13, 15] {
                try check((0.45...0.65).contains(alpha(x, 9)), "broken silhouette at x=\(x), @\(scale)x")
            }
            for x in [5, 12] {
                try check(alpha(x, 4) > 0.9 && alpha(x, 9) > 0.9, "missing bar at @\(scale)x")
            }
            for x in [7, 10] {
                try check(alpha(x, 7) > 0.9 && alpha(x, 13) > 0.45, "missing eye or foot at @\(scale)x")
            }
            try check(alpha(9, 13) < 0.1, "feet merged at @\(scale)x")
        }
        print("PASS MenuBarIconTests")
    }
}
