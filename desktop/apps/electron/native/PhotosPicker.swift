import AppKit
import MapKit
import PhotosUI
import UniformTypeIdentifiers

// PHPicker grants access only to selections; no full-library authorization or
// private Photos database access is needed. The parent owns the destination.
final class PickerApp: NSObject, NSApplicationDelegate, NSWindowDelegate, PHPickerViewControllerDelegate {
    let destination = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let chinese = CommandLine.arguments.contains("zh-Hans")
    var window: NSWindow!
    var results: [PHPickerResult] = []
    var imported = 0
    var failed = 0
    var status: NSTextField!
    var progress: Progress?

    func applicationDidFinishLaunching(_ notification: Notification) {
        var configuration = PHPickerConfiguration()
        configuration.selectionLimit = 0
        configuration.filter = .any(of: [.images, .videos])
        configuration.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = self
        let pickerSize = NSSize(width: 1000, height: 720)
        // Installing a content controller can resize the window to its view's
        // initial frame. Give the native picker its intended size first.
        picker.view.setFrameSize(pickerSize)
        window = NSWindow(contentRect: NSRect(origin: .zero, size: pickerSize),
                          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = chinese ? "从系统相册导入副本" : "Import copies from Photos"
        window.delegate = self
        window.contentViewController = picker
        window.contentMinSize = NSSize(width: 820, height: 620)
        window.setContentSize(pickerSize)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { cancel(); return false }
    @objc func cancel() { progress?.cancel(); finish(cancelled: true) }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        guard !results.isEmpty else { finish(cancelled: true); return }
        self.results = results
        let controller = NSViewController()
        controller.view = NSView(frame: NSRect(x: 0, y: 0, width: 820, height: 620))
        status = NSTextField(labelWithString: "")
        status.frame = NSRect(x: 40, y: 320, width: 740, height: 60)
        status.maximumNumberOfLines = 3
        controller.view.addSubview(status)
        let cancel = NSButton(title: chinese ? "取消" : "Cancel", target: self, action: #selector(cancel))
        cancel.frame = NSRect(x: 350, y: 260, width: 120, height: 32)
        controller.view.addSubview(cancel)
        window.contentViewController = controller
        importNext(0)
    }

    func importNext(_ index: Int) {
        guard index < results.count else { finish(cancelled: false); return }
        status.stringValue = chinese
            ? "正在导入 \(index + 1)/\(results.count)… iCloud 项目可能需要下载。原件保持不变。"
            : "Importing \(index + 1)/\(results.count)… iCloud items may need to download. Originals stay unchanged."
        let provider = results[index].itemProvider
        guard let identifier = provider.registeredTypeIdentifiers.first(where: {
            guard let type = UTType($0) else { return false }
            return type.conforms(to: .image) || type.conforms(to: .movie)
        }) else { failed += 1; importNext(index + 1); return }
        progress = provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, error in
            var success = false
            if let url = url, error == nil {
                // The provider deletes its temporary file on return. Copy now,
                // using a unique prefix so identical source filenames cannot collide.
                let name = "\(UUID().uuidString)-\(url.lastPathComponent)"
                let target = self.destination.appendingPathComponent(name)
                do {
                    try FileManager.default.copyItem(at: url, to: target)
                    success = true
                } catch { try? FileManager.default.removeItem(at: target) }
            }
            let copied = success
            DispatchQueue.main.async {
                if copied { self.imported += 1 } else { self.failed += 1 }
                self.importNext(index + 1)
            }
        }
    }

    func finish(cancelled: Bool) {
        let reply: [String: Any] = ["cancelled": cancelled, "imported": imported, "failed": failed]
        let data = try! JSONSerialization.data(withJSONObject: reply)
        FileHandle.standardOutput.write(data)
        exit(0)
    }
}

/// `--map-snapshot <latitude> <longitude> <width> <height> <light|dark>` writes a
/// JPEG of Apple Maps centered on the point to stdout, at the screen's scale, for
/// the inspector's capture location. Map labels follow `-AppleLanguages`.
enum MapSnapshot {
    /// About 6 km across, the scale of the OpenStreetMap view on Windows: the
    /// neighborhood, with reserve and park names.
    static let span: Double = 6_000

    static func run(_ arguments: [String]) -> Never {
        guard arguments.count >= 5,
              let latitude = Double(arguments[0]), let longitude = Double(arguments[1]),
              let width = Double(arguments[2]), let height = Double(arguments[3]),
              abs(latitude) <= 90, abs(longitude) <= 180,
              (16...1024).contains(width), (16...1024).contains(height) else { fail("Invalid map request.") }
        let dark = arguments[4] == "dark"
        let options = MKMapSnapshotter.Options()
        options.region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: latitude, longitude: longitude),
                                            latitudinalMeters: span * height / width, longitudinalMeters: span)
        options.size = NSSize(width: width, height: height)
        options.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        MKMapSnapshotter(options: options).start(with: .global(qos: .userInitiated)) { snapshot, error in
            var rect = NSRect(origin: .zero, size: options.size)
            guard let image = snapshot?.image.cgImage(forProposedRect: &rect, context: nil, hints: nil),
                  let jpeg = encode(image, dark: dark) else {
                fail(error?.localizedDescription ?? "The map could not be drawn.")
            }
            FileHandle.standardOutput.write(jpeg)
            exit(0)
        }
        dispatchMain()
    }

    /// MapKit draws 16 bits per channel; 8-bit JPEG keeps the text sharp at a fifth of the size.
    static func encode(_ image: CGImage, dark: Bool) -> Data? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setFillColor(dark ? CGColor(gray: 0.1, alpha: 1) : CGColor(gray: 0.95, alpha: 1))
        context.fill(bounds)
        context.draw(image, in: bounds)
        guard let flat = context.makeImage() else { return nil }
        return NSBitmapImageRep(cgImage: flat).representation(using: .jpeg, properties: [.compressionFactor: 0.85])
    }

    static func fail(_ message: String) -> Never {
        FileHandle.standardError.write(Data((message + "\n").utf8))
        exit(1)
    }
}

if CommandLine.arguments.count > 1, CommandLine.arguments[1] == "--map-snapshot" {
    MapSnapshot.run(Array(CommandLine.arguments.dropFirst(2)))
}

let app = NSApplication.shared
let delegate = PickerApp()
app.setActivationPolicy(.accessory)
app.delegate = delegate
app.run()
