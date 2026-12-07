import CoreGraphics
import CoreML
import Foundation
import Vision

/// Runs a compiled Still bird model on raw RGB files.
///
/// coremltools cannot open the .mlmodelc bundles the app loads, so the gate
/// uses the same MLModel API as BirdIdentifier. Each job is an 8-bit RGB file
/// that is already the network's input size.
///
///     coreml_predict BirdDetector.mlmodelc jobs.json
///
/// jobs.json is a list of {id, raw, width, height, scaling}. scaling is
/// scaleFill or centerCrop. JSON of the named outputs goes to stdout.

struct Job: Decodable {
    let id: String
    let raw: String
    let width: Int
    let height: Int
    let scaling: String
}

enum PredictError: Error, CustomStringConvertible {
    case image(String)
    case model(String)

    var description: String {
        switch self {
        case .image(let message), .model(let message):
            return message
        }
    }
}

func makeImage(bytes: Data, width: Int, height: Int) throws -> CGImage {
    let count = width * height
    guard width > 0, height > 0, bytes.count == count * 3 else {
        throw PredictError.image("raw byte count does not match \(width)x\(height) RGB")
    }
    var pixels = [UInt8](repeating: 255, count: count * 4)
    bytes.withUnsafeBytes { raw in
        let source = raw.bindMemory(to: UInt8.self)
        for index in 0..<count {
            pixels[index * 4] = source[index * 3]
            pixels[index * 4 + 1] = source[index * 3 + 1]
            pixels[index * 4 + 2] = source[index * 3 + 2]
        }
    }
    let data = Data(pixels) as CFData
    let alpha = CGImageAlphaInfo.noneSkipLast.rawValue
    let order = CGBitmapInfo.byteOrder32Big.rawValue
    guard let provider = CGDataProvider(data: data),
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let image = CGImage(
              width: width,
              height: height,
              bitsPerComponent: 8,
              bitsPerPixel: 32,
              bytesPerRow: width * 4,
              space: space,
              bitmapInfo: CGBitmapInfo(rawValue: alpha | order),
              provider: provider,
              decode: nil,
              shouldInterpolate: false,
              intent: .defaultIntent
          )
    else {
        throw PredictError.image("could not build a CGImage")
    }
    return image
}

func doubles(from array: MLMultiArray) throws -> [Double] {
    let shape = array.shape.map(\.intValue)
    let strides = array.strides.map(\.intValue)
    let total = shape.reduce(1, *)
    var values = [Double]()
    values.reserveCapacity(total)
    for index in 0..<total {
        var remainder = index
        var offset = 0
        for dimension in stride(from: shape.count - 1, through: 0, by: -1) {
            let size = max(shape[dimension], 1)
            let coordinate = remainder % size
            remainder /= size
            offset += coordinate * strides[dimension]
        }
        switch array.dataType {
        case .float32:
            values.append(Double(array.dataPointer.assumingMemoryBound(to: Float.self)[offset]))
        case .float16:
            values.append(Double(array.dataPointer.assumingMemoryBound(to: Float16.self)[offset]))
        case .double:
            values.append(array.dataPointer.assumingMemoryBound(to: Double.self)[offset])
        default:
            throw PredictError.model("unsupported multiarray type \(array.dataType.rawValue)")
        }
    }
    return values
}

func predict(model: MLModel, image: CGImage, scaling: VNImageCropAndScaleOption) throws -> [String: [Double]] {
    guard let constraint = model.modelDescription.inputDescriptionsByName["image"]?.imageConstraint else {
        throw PredictError.model("model has no image input named image")
    }
    let value = try MLFeatureValue(
        cgImage: image,
        constraint: constraint,
        options: [.cropAndScale: scaling.rawValue]
    )
    let input = try MLDictionaryFeatureProvider(dictionary: ["image": value])
    let output = try model.prediction(from: input)
    var tensors: [String: [Double]] = [:]
    for name in output.featureNames.sorted() {
        guard let array = output.featureValue(for: name)?.multiArrayValue else { continue }
        tensors[name] = try doubles(from: array)
    }
    if tensors.isEmpty {
        throw PredictError.model("prediction had no multiarray outputs")
    }
    return tensors
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else {
    fputs("usage: coreml_predict model.mlmodelc jobs.json\n", stderr)
    exit(2)
}

do {
    let model = try MLModel(contentsOf: URL(fileURLWithPath: arguments[1]))
    let jobs = try JSONDecoder().decode([Job].self, from: Data(contentsOf: URL(fileURLWithPath: arguments[2])))
    var results: [String: [String: [Double]]] = [:]
    for job in jobs {
        let scaling: VNImageCropAndScaleOption = job.scaling == "centerCrop" ? .centerCrop : .scaleFill
        let bytes = try Data(contentsOf: URL(fileURLWithPath: job.raw))
        let image = try makeImage(bytes: bytes, width: job.width, height: job.height)
        results[job.id] = try predict(model: model, image: image, scaling: scaling)
        fputs("predicted \(job.id)\n", stderr)
    }
    let root = NSMutableDictionary()
    for (identifier, tensors) in results {
        let outputs = NSMutableDictionary()
        for (name, values) in tensors {
            outputs[name] = values.map { NSNumber(value: $0) }
        }
        root[identifier] = outputs
    }
    let data = try JSONSerialization.data(withJSONObject: root)
    FileHandle.standardOutput.write(data)
} catch {
    fputs("\(error)\n", stderr)
    exit(1)
}
