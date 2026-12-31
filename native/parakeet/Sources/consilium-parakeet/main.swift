// Speech to text for Consilium: the protocol is described in src/voice/engine.ts.
import FluidAudio
import Foundation

func reply(_ object: [String: Any]) {
  guard var line = try? JSONSerialization.data(withJSONObject: object) else { return }
  line.append(0x0A)
  try? FileHandle.standardOutput.write(contentsOf: line)
}

func readExactly(_ count: Int) -> Data? {
  var data = Data(capacity: count)
  while data.count < count {
    guard let part = try? FileHandle.standardInput.read(upToCount: count - data.count), !part.isEmpty else { return nil }
    data.append(part)
  }
  return data
}

struct Header: Decodable {
  let id: Int
  let samples: Int
  let terms: Int
}

func readHeader() -> Header? {
  var line = Data()
  while let byte = readExactly(1) {
    if byte[0] != 0x0A {
      line.append(byte)
      continue
    }
    guard let header = try? JSONDecoder().decode(Header.self, from: line), header.samples >= 0, header.terms >= 0 else { return nil }
    return header
  }
  return nil
}

guard CommandLine.arguments.count == 2 else {
  reply(["error": "usage: consilium-parakeet <model folder>"])
  exit(2)
}

/// The strongest pull towards the terms that changed nothing in 150 recordings of ordinary speech.
let boost: Float = 4

do {
  // load() would download a base model of its own when a file is missing.
  let models = try AsrModels.loadLocal(from: URL(fileURLWithPath: CommandLine.arguments[1]), version: .v3)
  let asr = AsrManager(config: .default)
  try await asr.loadModels(models)
  reply(["ready": true])
  var known = Data()
  while let header = readHeader(), let terms = readExactly(header.terms), let bytes = readExactly(header.samples * 4) {
    let (id, count) = (header.id, header.samples)
    do {
      if terms != known {
        await asr.setCustomVocabulary(String(decoding: terms, as: UTF8.self).split(separator: "\n").map { CustomVocabularyTerm(text: String($0), weight: boost) })
        known = terms
      }
      let samples = bytes.withUnsafeBytes { raw in (0..<count).map { raw.loadUnaligned(fromByteOffset: $0 * 4, as: Float.self) } }
      var state = try TdtDecoderState()
      reply(["id": id, "text": try await asr.transcribe(samples, decoderState: &state).text])
    } catch {
      reply(["id": id, "error": "\(error)"])
    }
  }
} catch {
  reply(["error": "\(error)"])
  exit(1)
}
