import AVFoundation
import ExpoModulesCore
import Speech

#if compiler(>=6.2)
@available(iOS 26.0, *)
final class ClassifySpeechAnalyzer {
  private let engine = AVAudioEngine()
  private let onPartial: (String) -> Void
  private let lock = NSLock()
  private var analyzer: SpeechAnalyzer?
  private var transcriber: SpeechTranscriber?
  private var inputContinuation: AsyncStream<AnalyzerInput>.Continuation?
  private var resultsTask: Task<String, Error>?
  private var converter: AVAudioConverter?
  private var outputFormat: AVAudioFormat?
  private var finalText = ""
  private var running = false
  private var cancelled = false

  init(onPartial: @escaping (String) -> Void) {
    self.onPartial = onPartial
  }

  static func isSupported() -> Bool {
    true
  }

  func start(localeIdentifier: String) async throws {
    if running {
      await cancel()
    }
    lock.lock()
    cancelled = false
    lock.unlock()
    let target = Locale(identifier: localeIdentifier)
    let supported = await SpeechTranscriber.supportedLocales
    try throwIfCancelled()
    let matches = supported.contains { locale in
      locale.language.languageCode == target.language.languageCode &&
        (target.region == nil || locale.region == target.region)
    }
    guard matches else {
      throw speechError(SpeechErrorCode.locale, "Speech recognition is not supported for this language.")
    }
    let transcriber = SpeechTranscriber(
      locale: target,
      transcriptionOptions: [],
      reportingOptions: [.volatileResults],
      attributeOptions: []
    )
    do {
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        try await request.downloadAndInstall()
      }
    } catch {
      throw speechError(SpeechErrorCode.asset, "Speech assets could not be installed.")
    }
    try throwIfCancelled()
    try await ClassifySpeechPermissions.ensureMicrophone()
    try throwIfCancelled()
    try ClassifySpeechAudioSession.activate()
    let inputFormat = engine.inputNode.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
      ClassifySpeechAudioSession.deactivate()
      throw speechError(SpeechErrorCode.failed, "The microphone is not available.")
    }
    let best: AVAudioFormat? = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
    guard let format = best else {
      ClassifySpeechAudioSession.deactivate()
      throw speechError(SpeechErrorCode.failed, "The analyzer audio format is not available.")
    }
    guard let converter = AVAudioConverter(from: inputFormat, to: format) else {
      ClassifySpeechAudioSession.deactivate()
      throw speechError(SpeechErrorCode.failed, "Audio conversion is not available.")
    }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
    let results = transcriber.results
    let task = Task { [weak self] () throws -> String in
      var final = ""
      for try await result in results {
        let text = String(result.text.characters)
        if result.isFinal {
          final += text
          self?.storeFinal(final)
        } else {
          self?.onPartial(final + text)
        }
      }
      return final
    }
    self.analyzer = analyzer
    self.transcriber = transcriber
    self.inputContinuation = continuation
    self.resultsTask = task
    self.converter = converter
    self.outputFormat = format
    do {
      try throwIfCancelled()
      try await analyzer.start(inputSequence: stream)
      try throwIfCancelled()
      installTap(format: format, continuation: continuation)
      engine.prepare()
      try engine.start()
    } catch {
      inputContinuation?.finish()
      resultsTask?.cancel()
      await teardown()
      throw speechError(SpeechErrorCode.failed, "Could not start speech recognition.")
    }
    running = true
  }

  private func throwIfCancelled() throws {
    lock.lock()
    let flag = cancelled
    lock.unlock()
    if flag {
      throw speechError(SpeechErrorCode.failed, "Speech recognition was cancelled.")
    }
  }

  private func installTap(format: AVAudioFormat, continuation: AsyncStream<AnalyzerInput>.Continuation) {
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 4096, format: input.outputFormat(forBus: 0)) { [weak self] buffer, _ in
      guard let self, let converted = self.convert(buffer, to: format) else { return }
      continuation.yield(AnalyzerInput(buffer: converted))
    }
  }

  private func convert(_ buffer: AVAudioPCMBuffer, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
    guard let converter else { return nil }
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1024
    guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
    var consumed = false
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, outStatus in
      if consumed {
        outStatus.pointee = .noDataNow
        return nil
      }
      consumed = true
      outStatus.pointee = .haveData
      return buffer
    }
    guard status != .error else { return nil }
    return output
  }

  private func storeFinal(_ text: String) {
    lock.lock()
    finalText = text
    lock.unlock()
  }

  func stop() async throws -> String {
    guard running else {
      throw speechError(SpeechErrorCode.failed, "Speech recognition is not running.")
    }
    running = false
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    inputContinuation?.finish()
    inputContinuation = nil
    guard let analyzer else {
      await teardown()
      return ""
    }
    do {
      try await analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
      await teardown()
      throw speechError(SpeechErrorCode.failed, "Speech recognition could not finish.")
    }
    var text = ""
    if let task = resultsTask {
      text = (try? await task.value) ?? ""
    }
    if text.isEmpty {
      lock.lock()
      text = finalText
      lock.unlock()
    }
    await teardown()
    return text
  }

  func cancel() async {
    lock.lock()
    cancelled = true
    lock.unlock()
    guard running || analyzer != nil else { return }
    running = false
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    inputContinuation?.finish()
    inputContinuation = nil
    resultsTask?.cancel()
    resultsTask = nil
    if let analyzer {
      try? await analyzer.finalizeAndFinishThroughEndOfInput()
    }
    await teardown()
  }

  private func teardown() async {
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    analyzer = nil
    transcriber = nil
    inputContinuation = nil
    resultsTask = nil
    converter = nil
    outputFormat = nil
    storeFinal("")
    ClassifySpeechAudioSession.deactivate()
  }
}
#else
@available(iOS 26.0, *)
final class ClassifySpeechAnalyzer {
  init(onPartial: @escaping (String) -> Void) {}

  static func isSupported() -> Bool {
    false
  }

  func start(localeIdentifier: String) async throws {
    throw speechError(SpeechErrorCode.unsupported, "On-device speech recognition needs iOS 26.")
  }

  func stop() async throws -> String {
    ""
  }

  func cancel() async {}
}
#endif
