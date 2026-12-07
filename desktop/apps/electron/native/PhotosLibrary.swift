import AppKit
import ImageIO
import Photos
import UniformTypeIdentifiers

// The system photo library, for the window to browse in place and to save Live Photos into.
//
// The Electron main process starts this helper and writes one JSON request per
// line to stdin: {"id":1,"cmd":"assets","args":{"album":"…"}}. Each answer is
// one line on stdout, {"id":1,"ok":…} or {"id":1,"error":"…"}, and a long
// request may first write {"id":1,"event":"progress","data":…}. It is the same
// protocol as the Rust engine. The helper exits when stdin closes.
//
// Everything goes through PhotoKit. The library package on disk is never read
// or written directly: its layout is private, and changing it corrupts Photos.

struct Failure: Error { let message: String }

// macOS decides Photos access for the "responsible" process, which a child inherits from
// whatever started it. Left alone, this helper would answer for the app that launched Still
// Bird: a terminal in development, with whatever that terminal was allowed or denied before.
// So before anything else the helper starts itself again as its own responsible process.
// Access then belongs to this helper's bundle, which is named Still Bird and says why it asks,
// however the app was started. The call is the one Chromium and Qt Creator use for the same
// purpose; it is looked up by name so a system without it runs the helper as before.
func becomeOwnPrivacyClient() {
    let marker = "STILL_PHOTOS_OWN_CLIENT"
    guard getenv(marker) == nil else { return }
    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim"),
          let path = Bundle.main.executablePath else { return }
    let disclaim = unsafeBitCast(symbol, to: Disclaim.self)
    var attributes: posix_spawnattr_t?
    guard posix_spawnattr_init(&attributes) == 0 else { return }
    defer { posix_spawnattr_destroy(&attributes) }
    // Replace this process instead of starting a second one: same pid, same stdin and stdout.
    guard posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC)) == 0, disclaim(&attributes, 1) == 0 else { return }
    var arguments: [UnsafeMutablePointer<CChar>?] = CommandLine.arguments.map { strdup($0) }
    arguments.append(nil)
    var environment: [UnsafeMutablePointer<CChar>?] = ProcessInfo.processInfo.environment
        .filter { $0.key != marker }.map { strdup("\($0.key)=\($0.value)") }
    environment.append(strdup("\(marker)=1"))
    environment.append(nil)
    var pid: pid_t = 0
    // Returns only when it failed; the helper then carries on under the launching app.
    _ = posix_spawn(&pid, path, nil, &attributes, arguments, environment)
}

/// stdout is shared by every request thread.
enum Output {
    static let lock = NSLock()

    static func write(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([0x0A]))
    }
}

/// Listings in flight stop when the window gives up on its scan.
enum Listings {
    static let lock = NSLock()
    static var generation = 0

    static func current() -> Int { lock.lock(); defer { lock.unlock() }; return generation }
    static func cancelAll() { lock.lock(); generation += 1; lock.unlock() }
}

func authorizationName(_ status: PHAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "authorized"
    case .limited: return "limited"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "denied"
    }
}

/// The access a request is about: `"add"` is leave to add new items only, which is all that
/// saving into Photos needs and a smaller thing to ask for; anything else is the whole library.
func accessLevel(_ args: [String: Any]) -> PHAccessLevel {
    return args["access"] as? String == "add" ? .addOnly : .readWrite
}

func requireAccess(_ level: PHAccessLevel = .readWrite) throws {
    let status = PHPhotoLibrary.authorizationStatus(for: level)
    guard status == .authorized || status == .limited else {
        throw Failure(message: "Still Bird isn't allowed to use Photos.")
    }
}

/// A listing narrowed to the items taken, or changed in Photos, from `from` up to but not including `to`.
struct TimeFilter {
    /// `creationDate` or `modificationDate`, the two dates Photos can search by.
    let key: String
    let from: Date?
    let to: Date?
}

/// The `filter` of an `assets` request: {"field":"captured"|"modified","fromUnixMs":…,"toExclusiveUnixMs":…}.
/// Photos keeps an item's capture date (which it calls the creation date) and the date the item
/// last changed in Photos. It has no date for when a file was created on disk, so that is refused
/// instead of answered with something else.
func timeFilter(_ args: [String: Any]) throws -> TimeFilter? {
    guard let raw = args["filter"], !(raw is NSNull) else { return nil }
    guard let filter = raw as? [String: Any] else { throw Failure(message: "Invalid arguments: filter") }
    let key: String
    switch filter["field"] as? String {
    case "captured": key = "creationDate"
    case "modified": key = "modificationDate"
    case "created":
        throw Failure(message: "Photos keeps no separate file creation date. Filter by capture date or modification date.")
    default: throw Failure(message: "Invalid arguments: filter.field")
    }
    func instant(_ name: String) throws -> Date? {
        guard let value = filter[name], !(value is NSNull) else { return nil }
        // JSON true and false also arrive as numbers.
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite else {
            throw Failure(message: "Invalid arguments: filter.\(name)")
        }
        return Date(timeIntervalSince1970: number.doubleValue / 1000.0)
    }
    let from = try instant("fromUnixMs")
    let to = try instant("toExclusiveUnixMs")
    if let from = from, let to = to, from >= to { throw Failure(message: "Invalid arguments: filter starts after it ends") }
    if from == nil && to == nil { return nil }
    return TimeFilter(key: key, from: from, to: to)
}

/// Photos and videos, between the filter's dates when there is one. Photos applies the dates
/// itself, before any item is described, so a narrowed listing of a large library is short work.
func mediaPredicate(_ filter: TimeFilter?) -> NSPredicate {
    var conditions = [NSPredicate(format: "mediaType == %d OR mediaType == %d",
                                  PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)]
    if let from = filter?.from { conditions.append(NSPredicate(format: "%K >= %@", filter!.key, from as NSDate)) }
    if let to = filter?.to { conditions.append(NSPredicate(format: "%K < %@", filter!.key, to as NSDate)) }
    return conditions.count == 1 ? conditions[0] : NSCompoundPredicate(andPredicateWithSubpredicates: conditions)
}

/// Photos and videos. Hidden items stay hidden, as in Photos.
func mediaOptions(sorted: Bool, filter: TimeFilter? = nil) -> PHFetchOptions {
    let options = PHFetchOptions()
    options.predicate = mediaPredicate(filter)
    if sorted { options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)] }
    return options
}

func album(_ identifier: String) throws -> PHAssetCollection {
    guard let found = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [identifier], options: nil).firstObject else {
        throw Failure(message: "This album is no longer in Photos.")
    }
    return found
}

func assets(_ identifiers: [String]) -> [PHAsset] {
    let result = PHAsset.fetchAssets(withLocalIdentifiers: identifiers, options: nil)
    let fetched = (0..<result.count).lazy.map { result.object(at: $0) }
    return assetsInIdentifierOrder(identifiers, fetched: fetched, id: \.localIdentifier)
}

func asset(_ identifier: String) throws -> PHAsset {
    guard let found = assets([identifier]).first else { throw Failure(message: "This photo is no longer in Photos.") }
    return found
}

// MARK: Albums

func listAlbums() -> [[String: Any]] {
    var list: [[String: Any]] = []
    func entry(_ collection: PHAssetCollection, kind: String, role: String?, folder: [String]) -> [String: Any] {
        var item: [String: Any] = [
            "id": collection.localIdentifier,
            "title": collection.localizedTitle ?? "",
            "kind": kind,
            "count": PHAsset.fetchAssets(in: collection, options: mediaOptions(sorted: false)).count,
        ]
        if let role = role { item["role"] = role }
        if !folder.isEmpty { item["folder"] = folder.joined(separator: " / ") }
        return item
    }
    let smart: [(PHAssetCollectionSubtype, String)] = [
        (.smartAlbumUserLibrary, "library"),
        (.smartAlbumFavorites, "favorites"),
        (.smartAlbumRecentlyAdded, "recentlyAdded"),
        (.smartAlbumBursts, "bursts"),
        (.smartAlbumVideos, "videos"),
    ]
    for (subtype, role) in smart {
        if let collection = PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: subtype, options: nil).firstObject {
            list.append(entry(collection, kind: "smart", role: role, folder: []))
        }
    }
    func walk(_ collections: PHFetchResult<PHCollection>, _ folder: [String]) {
        collections.enumerateObjects { collection, _, _ in
            if let album = collection as? PHAssetCollection {
                list.append(entry(album, kind: "album", role: nil, folder: folder))
            } else if let inner = collection as? PHCollectionList {
                walk(PHCollection.fetchCollections(in: inner, options: nil), folder + [inner.localizedTitle ?? ""])
            }
        }
    }
    walk(PHCollectionList.fetchTopLevelUserCollections(with: nil), [])
    return list
}

// MARK: Assets

/// The version Photos shows: the edited rendering when there is one, else the original.
func currentResource(_ asset: PHAsset, _ resources: [PHAssetResource]) -> PHAssetResource? {
    func first(_ type: PHAssetResourceType) -> PHAssetResource? { resources.first { $0.type == type } }
    if asset.mediaType == .video { return first(.fullSizeVideo) ?? first(.video) }
    return first(.fullSizePhoto) ?? first(.photo) ?? first(.alternatePhoto)
}

/// The original, whose filename names the asset however it is edited later.
func originalResource(_ asset: PHAsset, _ resources: [PHAssetResource]) -> PHAssetResource? {
    func first(_ type: PHAssetResourceType) -> PHAssetResource? { resources.first { $0.type == type } }
    if asset.mediaType == .video { return first(.video) ?? first(.fullSizeVideo) }
    return first(.photo) ?? first(.alternatePhoto) ?? first(.fullSizePhoto)
}

/// PhotoKit has no public size for a resource. The key has been stable since
/// macOS 10.15; without it the size is reported as 0.
func resourceBytes(_ resource: PHAssetResource) -> UInt64 {
    guard resource.responds(to: NSSelectorFromString("fileSize")),
          let size = resource.value(forKey: "fileSize") as? NSNumber, size.int64Value > 0 else { return 0 }
    return size.uint64Value
}

/// Capture time as the window reads it from EXIF: local time with its UTC offset.
let captureFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss.SSSxxx"
    return formatter
}()

func describe(_ asset: PHAsset) -> [String: Any]? {
    let resources = PHAssetResource.assetResources(for: asset)
    guard let current = currentResource(asset, resources), let original = originalResource(asset, resources) else { return nil }
    let name = original.originalFilename
    guard !name.isEmpty, !name.contains("/") else { return nil }
    let created = asset.creationDate
    var item: [String: Any] = [
        "id": asset.localIdentifier,
        "name": name,
        "media": asset.mediaType == .video ? "video" : "photo",
        "width": asset.pixelWidth,
        "height": asset.pixelHeight,
        "bytes": resourceBytes(current),
        "createdUnixMs": UInt64(max(0, (created?.timeIntervalSince1970 ?? 0) * 1000)),
        "favorite": asset.isFavorite,
    ]
    if let created = created { item["capturedAt"] = captureFormatter.string(from: created) }
    // When the item last changed in Photos: an edit, but also a favorite or a caption.
    if let modified = asset.modificationDate { item["modifiedUnixMs"] = UInt64(max(0, modified.timeIntervalSince1970 * 1000)) }
    if let place = asset.location?.coordinate, CLLocationCoordinate2DIsValid(place), !(place.latitude == 0 && place.longitude == 0) {
        item["latitude"] = place.latitude
        item["longitude"] = place.longitude
    }
    if asset.mediaType == .video, asset.duration > 0 { item["duration"] = asset.duration }
    return item
}

func listAssets(request id: Int, album identifier: String, filter: TimeFilter?) throws -> [String: Any] {
    let collection = try album(identifier)
    let found = PHAsset.fetchAssets(in: collection, options: mediaOptions(sorted: true, filter: filter))
    let total = found.count
    var list: [[String: Any]] = []
    list.reserveCapacity(total)
    var stopped = false
    let generation = Listings.current()
    Output.write(["id": id, "event": "progress", "data": ["done": 0, "total": total]])
    found.enumerateObjects { asset, index, stop in
        if index % 100 == 0 {
            if Listings.current() != generation { stopped = true; stop.pointee = true; return }
            if index > 0 { Output.write(["id": id, "event": "progress", "data": ["done": index, "total": total]]) }
        }
        // Reading an asset's resources is the slow part; keep its memory per asset.
        autoreleasepool { if let item = describe(asset) { list.append(item) } }
    }
    if stopped { throw Failure(message: "the scan was cancelled") }
    return ["title": collection.localizedTitle ?? "", "assets": list]
}

// MARK: Pictures

func jpeg(_ image: CGImage, edge: Int) -> (Data, Int, Int)? {
    var picture = image
    let longest = max(image.width, image.height)
    if longest > edge, let space = CGColorSpace(name: CGColorSpace.sRGB) {
        let scale = Double(edge) / Double(longest)
        let width = max(1, Int((Double(image.width) * scale).rounded()))
        let height = max(1, Int((Double(image.height) * scale).rounded()))
        if let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                   bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) {
            context.interpolationQuality = .high
            context.setFillColor(CGColor(gray: 1, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            if let scaled = context.makeImage() { picture = scaled }
        }
    }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, picture, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return (data as Data, picture.width, picture.height)
}

/// A JPEG of the photo as Photos shows it, or a video's poster frame. Photos
/// keeps these sizes ready, so a grid of them does not read the originals.
func picture(_ identifier: String, edge: Int, reply: @escaping (Result<[String: Any], Failure>) -> Void) {
    let item: PHAsset
    do { item = try asset(identifier) } catch { reply(.failure(error as? Failure ?? Failure(message: "\(error)"))); return }
    let options = PHImageRequestOptions()
    options.deliveryMode = .highQualityFormat
    options.resizeMode = .fast
    options.version = .current
    options.isNetworkAccessAllowed = true
    options.isSynchronous = false
    let size = CGSize(width: edge, height: edge)
    PHImageManager.default().requestImage(for: item, targetSize: size, contentMode: .aspectFit, options: options) { image, info in
        if let image = image, let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
           let (data, width, height) = jpeg(cgImage, edge: edge) {
            reply(.success(["jpegBase64": data.base64EncodedString(), "width": width, "height": height]))
            return
        }
        let reason = (info?[PHImageErrorKey] as? Error)?.localizedDescription
        reply(.failure(Failure(message: reason ?? "Photos has no picture of this item yet.")))
    }
}

// MARK: Originals

var exportCount = 0
let exportLock = NSLock()

/// Write the current version of an asset to `destination`. With `network`,
/// Photos downloads it from iCloud first when this Mac keeps only a smaller
/// copy; without, such an asset fails instead of downloading.
func export(request id: Int, _ identifier: String, to destination: String, network: Bool, reply: @escaping (Result<[String: Any], Failure>) -> Void) {
    do {
        let item = try asset(identifier)
        guard let resource = currentResource(item, PHAssetResource.assetResources(for: item)) else {
            throw Failure(message: "Photos has no original for this item.")
        }
        let target = URL(fileURLWithPath: destination)
        try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        exportLock.lock()
        exportCount += 1
        let number = exportCount
        exportLock.unlock()
        let temporary = target.deletingLastPathComponent()
            .appendingPathComponent(".part-\(ProcessInfo.processInfo.processIdentifier)-\(number)")
        try? FileManager.default.removeItem(at: temporary)
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = network
        options.progressHandler = { fraction in
            Output.write(["id": id, "event": "progress", "data": ["fraction": fraction]])
        }
        PHAssetResourceManager.default().writeData(for: resource, toFile: temporary, options: options) { error in
            if let error = error {
                try? FileManager.default.removeItem(at: temporary)
                reply(.failure(Failure(message: error.localizedDescription)))
                return
            }
            do {
                try? FileManager.default.removeItem(at: target)
                try FileManager.default.moveItem(at: temporary, to: target)
                let size = (try FileManager.default.attributesOfItem(atPath: target.path)[.size] as? NSNumber)?.uint64Value ?? 0
                reply(.success(["bytes": size]))
            } catch {
                try? FileManager.default.removeItem(at: temporary)
                reply(.failure(Failure(message: error.localizedDescription)))
            }
        }
    } catch {
        reply(.failure(error as? Failure ?? Failure(message: error.localizedDescription)))
    }
}

// MARK: Changes

func change(_ work: @escaping () -> Void) throws {
    do { try PHPhotoLibrary.shared().performChangesAndWait(work) } catch {
        throw Failure(message: error.localizedDescription)
    }
}

func setFavorite(_ identifier: String, _ value: Bool) throws {
    let item = try asset(identifier)
    guard item.canPerform(.properties) else { throw Failure(message: "Photos doesn't allow changing this item.") }
    try change { PHAssetChangeRequest(for: item).isFavorite = value }
}

/// Move assets to Recently Deleted. macOS asks the person to confirm, once for the batch.
func deleteAssets(_ identifiers: [String]) throws -> [String: Any] {
    let found = assets(identifiers)
    guard !found.isEmpty else { return ["deleted": [String](), "cancelled": false] }
    do {
        try PHPhotoLibrary.shared().performChangesAndWait {
            PHAssetChangeRequest.deleteAssets(found as NSArray)
        }
    } catch {
        if (error as? PHPhotosError)?.code == .userCancelled { return ["deleted": [String](), "cancelled": true] }
        throw Failure(message: error.localizedDescription)
    }
    return ["deleted": found.map(\.localIdentifier), "cancelled": false]
}

func topLevelFolder(_ title: String) -> PHCollectionList? {
    var found: PHCollectionList?
    PHCollectionList.fetchTopLevelUserCollections(with: nil).enumerateObjects { collection, _, stop in
        if let list = collection as? PHCollectionList, list.localizedTitle == title { found = list; stop.pointee = true }
    }
    return found
}

/// A folder on the way to an album: one Photos already has, or one `organize` makes.
/// Photos lets two things in a folder share a name, so the first of each kind is used.
final class OrganizeFolder {
    let title: String
    let depth: Int
    let parent: OrganizeFolder?
    let existing: PHCollectionList?
    var inner: [String: OrganizeFolder] = [:]
    var placeholder: PHObjectPlaceholder?
    private var request: PHCollectionListChangeRequest?
    private var contents: (albums: [String: PHAssetCollection], folders: [String: PHCollectionList])?

    init(title: String, depth: Int, parent: OrganizeFolder?, existing: PHCollectionList?) {
        self.title = title
        self.depth = depth
        self.parent = parent
        self.existing = existing
    }

    private func read() -> (albums: [String: PHAssetCollection], folders: [String: PHCollectionList]) {
        if let contents = contents { return contents }
        var albums: [String: PHAssetCollection] = [:]
        var folders: [String: PHCollectionList] = [:]
        if let existing = existing {
            PHCollection.fetchCollections(in: existing, options: nil).enumerateObjects { collection, _, _ in
                guard let title = collection.localizedTitle else { return }
                if let album = collection as? PHAssetCollection { if albums[title] == nil { albums[title] = album } }
                else if let list = collection as? PHCollectionList, folders[title] == nil { folders[title] = list }
            }
        }
        contents = (albums, folders)
        return (albums, folders)
    }

    func album(_ title: String) -> PHAssetCollection? { read().albums[title] }

    /// The folder of this name inside, noting each one that has to be made in `made`.
    func folder(_ title: String, made: inout [OrganizeFolder]) -> OrganizeFolder {
        if let known = inner[title] { return known }
        let next = OrganizeFolder(title: title, depth: depth + 1, parent: self, existing: read().folders[title])
        inner[title] = next
        if next.existing == nil { made.append(next) }
        return next
    }

    /// Inside a change block: the request that puts things in this folder, making the folder first when it is new.
    func changes() -> PHCollectionListChangeRequest? {
        if let request = request { return request }
        if let existing = existing {
            request = PHCollectionListChangeRequest(for: existing)
        } else {
            let creation = PHCollectionListChangeRequest.creationRequestForCollectionList(withTitle: title)
            placeholder = creation.placeholderForCreatedCollectionList
            // A new folder without a parent is made at the top level.
            parent?.changes()?.addChildCollections([creation.placeholderForCreatedCollectionList] as NSArray)
            request = creation
        }
        return request
    }
}

/// Add assets to albums inside one top-level folder, creating what is missing.
/// A group's `path` names the folders between that folder and its album.
/// An asset can be in any number of albums, so nothing is moved or copied.
/// The answer records what this call created and added, for Undo.
func organize(folder title: String, groups: [(title: String, path: [String], ids: [String])]) throws -> [String: Any] {
    let root = OrganizeFolder(title: title, depth: 0, parent: nil, existing: topLevelFolder(title))
    var made: [OrganizeFolder] = []
    var results: [[String: Any]] = []
    var created: [(index: Int, placeholder: PHObjectPlaceholder)] = []
    var planned: [(folder: OrganizeFolder, album: PHAssetCollection?, title: String, items: [PHAsset])] = []
    for group in groups {
        let items = assets(group.ids)
        guard !items.isEmpty else { continue }
        var folder = root
        for name in group.path { folder = folder.folder(name, made: &made) }
        if let album = folder.album(group.title) {
            var present = Set<String>()
            PHAsset.fetchAssets(in: album, options: nil).enumerateObjects { asset, _, _ in present.insert(asset.localIdentifier) }
            let missing = items.filter { !present.contains($0.localIdentifier) }
            planned.append((folder, album, group.title, missing))
        } else {
            planned.append((folder, nil, group.title, items))
        }
    }
    try change {
        // The top folder is made even when nothing joins an album, as it always was.
        _ = root.changes()
        for plan in planned {
            let added = plan.items.map(\.localIdentifier)
            if let album = plan.album {
                if !plan.items.isEmpty { PHAssetCollectionChangeRequest(for: album)?.addAssets(plan.items as NSArray) }
                results.append(["id": album.localIdentifier, "title": plan.title, "created": false, "added": added])
            } else {
                let request = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: plan.title)
                request.addAssets(plan.items as NSArray)
                plan.folder.changes()?.addChildCollections([request.placeholderForCreatedAssetCollection] as NSArray)
                created.append((results.count, request.placeholderForCreatedAssetCollection))
                results.append(["id": "", "title": plan.title, "created": true, "added": added])
            }
        }
    }
    for item in created { results[item.index]["id"] = item.placeholder.localIdentifier }
    var folder: [String: Any] = ["title": title, "created": root.existing == nil]
    folder["id"] = root.existing?.localIdentifier ?? root.placeholder?.localIdentifier ?? ""
    // Only folders that were needed got a request, and so a placeholder.
    let folders: [[String: Any]] = made.compactMap { item in
        item.placeholder.map { ["id": $0.localIdentifier, "title": item.title, "depth": item.depth] }
    }
    return ["folder": folder, "folders": folders, "albums": results]
}

/// Undo `organize`: delete the albums it created, take its additions out of
/// the albums that already existed, and remove its folders once they are empty.
/// Albums are lists; no photo is deleted.
func undoOrganize(_ record: [String: Any]) throws -> [String: Any] {
    let entries = record["albums"] as? [[String: Any]] ?? []
    var deleting: [PHAssetCollection] = []
    var removing: [(PHAssetCollection, [PHAsset])] = []
    var undone = 0
    for entry in entries {
        guard let id = entry["id"] as? String, !id.isEmpty,
              let album = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [id], options: nil).firstObject else { continue }
        let added = assets(entry["added"] as? [String] ?? [])
        if entry["created"] as? Bool == true {
            // Keep an album someone has since added other photos to.
            let addedIds = Set(added.map(\.localIdentifier))
            var others = false
            PHAsset.fetchAssets(in: album, options: nil).enumerateObjects { asset, _, stop in
                if !addedIds.contains(asset.localIdentifier) { others = true; stop.pointee = true }
            }
            if others { removing.append((album, added)) } else { deleting.append(album) }
        } else if !added.isEmpty {
            removing.append((album, added))
        }
        undone += added.count
    }
    if !deleting.isEmpty || !removing.isEmpty {
        try change {
            for (album, items) in removing { PHAssetCollectionChangeRequest(for: album)?.removeAssets(items as NSArray) }
            if !deleting.isEmpty { PHAssetCollectionChangeRequest.deleteAssetCollections(deleting as NSArray) }
        }
    }
    // The folders it made, innermost first: emptying one level can empty the one above.
    // A folder that has since been given something else stays, and so does everything above it.
    var levels: [Int: [String]] = [:]
    for entry in record["folders"] as? [[String: Any]] ?? [] {
        guard let id = entry["id"] as? String, !id.isEmpty, let depth = entry["depth"] as? Int, depth > 0 else { continue }
        levels[depth, default: []].append(id)
    }
    if let folder = record["folder"] as? [String: Any], folder["created"] as? Bool == true, let id = folder["id"] as? String, !id.isEmpty {
        levels[0] = [id]
    }
    for depth in levels.keys.sorted(by: >) {
        var empty: [PHCollectionList] = []
        PHCollectionList.fetchCollectionLists(withLocalIdentifiers: levels[depth] ?? [], options: nil).enumerateObjects { list, _, _ in
            if PHCollection.fetchCollections(in: list, options: nil).count == 0 { empty.append(list) }
        }
        if !empty.isEmpty { try change { PHCollectionListChangeRequest.deleteCollectionLists(empty as NSArray) } }
    }
    return ["removed": undone]
}

/// Add a picture file to the library as a new item, and to `album` when that is an album people can add to.
func importFile(_ path: String, album identifier: String?) throws -> [String: Any] {
    let url = URL(fileURLWithPath: path)
    guard FileManager.default.fileExists(atPath: path) else { throw Failure(message: "The file to add could not be read.") }
    let target = identifier.flatMap { PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [$0], options: nil).firstObject }
        .flatMap { $0.canPerform(.addContent) ? $0 : nil }
    var placeholder: PHObjectPlaceholder?
    try change {
        let request = PHAssetCreationRequest.forAsset()
        request.addResource(with: .photo, fileURL: url, options: nil)
        placeholder = request.placeholderForCreatedAsset
        if let target = target, let created = request.placeholderForCreatedAsset {
            PHAssetCollectionChangeRequest(for: target)?.addAssets([created] as NSArray)
        }
    }
    guard let id = placeholder?.localIdentifier else { throw Failure(message: "Photos did not add the file.") }
    return ["id": id, "inAlbum": target != nil]
}

/// Add a photo and the movie that plays it to the library as one Live Photo. Photos joins the
/// two by the content identifier both carry, and refuses a pair that doesn't share one, so
/// what is added is never a still with a stray video beside it.
func importLivePhoto(photo: String, video: String) throws -> [String: Any] {
    guard FileManager.default.isReadableFile(atPath: photo), FileManager.default.isReadableFile(atPath: video) else {
        throw Failure(message: "The Live Photo to add could not be read.")
    }
    var placeholder: PHObjectPlaceholder?
    try change {
        let request = PHAssetCreationRequest.forAsset()
        request.addResource(with: .photo, fileURL: URL(fileURLWithPath: photo), options: nil)
        request.addResource(with: .pairedVideo, fileURL: URL(fileURLWithPath: video), options: nil)
        placeholder = request.placeholderForCreatedAsset
    }
    guard let id = placeholder?.localIdentifier else { throw Failure(message: "Photos did not add the Live Photo.") }
    return ["id": id]
}

// MARK: Requests

func text(_ args: [String: Any], _ key: String) throws -> String {
    guard let value = args[key] as? String, !value.isEmpty else { throw Failure(message: "Invalid arguments: \(key)") }
    return value
}

func handle(id: Int, cmd: String, args: [String: Any]) {
    func ok(_ value: Any) { Output.write(["id": id, "ok": value]) }
    func fail(_ message: String) { Output.write(["id": id, "error": message]) }
    func finish(_ result: Result<[String: Any], Failure>) {
        switch result {
        case .success(let value): ok(value)
        case .failure(let failure): fail(failure.message)
        }
    }
    do {
        switch cmd {
        case "status":
            ok(["authorization": authorizationName(PHPhotoLibrary.authorizationStatus(for: accessLevel(args)))])
        case "authorize":
            PHPhotoLibrary.requestAuthorization(for: accessLevel(args)) { status in ok(["authorization": authorizationName(status)]) }
        case "cancel":
            Listings.cancelAll()
            ok(NSNull())
        case "albums":
            try requireAccess()
            ok(["albums": listAlbums()])
        case "assets":
            // Read before asking for access, so a filter Photos can't apply is reported as that.
            let filter = try timeFilter(args)
            try requireAccess()
            ok(try listAssets(request: id, album: try text(args, "album"), filter: filter))
        case "picture":
            try requireAccess()
            let edge = min(max(args["edge"] as? Int ?? 600, 64), 4096)
            picture(try text(args, "id"), edge: edge, reply: finish)
        case "export":
            try requireAccess()
            export(request: id, try text(args, "id"), to: try text(args, "destination"), network: args["network"] as? Bool ?? true, reply: finish)
        case "favorite":
            try requireAccess()
            guard let value = args["value"] as? Bool else { throw Failure(message: "Invalid arguments: value") }
            try setFavorite(try text(args, "id"), value)
            ok(NSNull())
        case "delete":
            try requireAccess()
            ok(try deleteAssets(args["ids"] as? [String] ?? []))
        case "organize":
            try requireAccess()
            let groups = (args["albums"] as? [[String: Any]] ?? []).compactMap { group -> (title: String, path: [String], ids: [String])? in
                guard let title = group["title"] as? String, !title.isEmpty, let ids = group["ids"] as? [String] else { return nil }
                let path = group["path"] as? [String] ?? []
                guard !path.contains(where: \.isEmpty) else { return nil }
                return (title, path, ids)
            }
            ok(try organize(folder: try text(args, "folder"), groups: groups))
        case "undoOrganize":
            try requireAccess()
            ok(try undoOrganize(args))
        case "import":
            try requireAccess()
            ok(try importFile(try text(args, "file"), album: args["album"] as? String))
        case "importLivePhoto":
            try requireAccess(.addOnly)
            ok(try importLivePhoto(photo: try text(args, "photo"), video: try text(args, "video")))
        default:
            fail("Unknown Photos command: \(cmd)")
        }
    } catch let failure as Failure {
        fail(failure.message)
    } catch {
        fail(error.localizedDescription)
    }
}

@main
enum PhotosLibraryHelper {
    static func main() {
        becomeOwnPrivacyClient()
        let requests = DispatchQueue(label: "still.photos.requests", attributes: .concurrent)
        Thread.detachNewThread {
            while let line = readLine(strippingNewline: true) {
                guard let data = line.data(using: .utf8),
                      let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let id = request["id"] as? Int, let cmd = request["cmd"] as? String else { continue }
                let args = request["args"] as? [String: Any] ?? [:]
                // Cancelling has to overtake the listing it stops.
                if cmd == "cancel" { handle(id: id, cmd: cmd, args: args) } else { requests.async { handle(id: id, cmd: cmd, args: args) } }
            }
            // Let the requests already running answer before leaving.
            requests.sync(flags: .barrier) {}
            exit(0)
        }

        // An app with a run loop, not a bare tool: PhotoKit answers picture requests on the main queue.
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.run()
    }
}
