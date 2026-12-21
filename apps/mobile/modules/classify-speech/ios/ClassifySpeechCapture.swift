import AVFoundation
import ExpoModulesCore

final class ClassifySpeechCapture {
  private let engine = AVAudioEngine()
  private let onAudio: (String) -> Void
  private let lock = NSLock()
  private let chunkBytes = 16_384
  private var converter: PCM16Converter?
  private var pending = Data()
  private var running = false

  init(onAudio: @escaping (String) -> Void) {
    self.onAudio = onAudio
  }

  func start() async throws {
    if running { return }
    try await ClassifySpeechPermissions.ensureMicrophone()
    try ClassifySpeechAudioSession.activate()
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      ClassifySpeechAudioSession.deactivate()
      throw speechError(SpeechErrorCode.failed, "The microphone is not available.")
    }
    let converter = try PCM16Converter(from: format)
    self.converter = converter
    lock.lock()
    pending.removeAll()
    lock.unlock()
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
      guard let self, let data = converter.convert(buffer) else { return }
      self.append(data)
    }
    engine.prepare()
    do {
      try engine.start()
    } catch {
      input.removeTap(onBus: 0)
      self.converter = nil
      ClassifySpeechAudioSession.deactivate()
      throw speechError(SpeechErrorCode.failed, "Could not start the microphone.")
    }
    running = true
  }

  private func append(_ data: Data) {
    var chunks: [Data] = []
    lock.lock()
    pending.append(data)
    while pending.count >= chunkBytes {
      chunks.append(Data(pending.prefix(chunkBytes)))
      pending.removeFirst(chunkBytes)
    }
    lock.unlock()
    for chunk in chunks {
      onAudio(chunk.base64EncodedString())
    }
  }

  func stop() async {
    guard running else { return }
    running = false
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    lock.lock()
    let rest = pending
    pending.removeAll()
    lock.unlock()
    if !rest.isEmpty {
      onAudio(rest.base64EncodedString())
    }
    converter = nil
    ClassifySpeechAudioSession.deactivate()
  }
}
