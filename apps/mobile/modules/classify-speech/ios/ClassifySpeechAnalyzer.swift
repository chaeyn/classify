import AVFoundation
import ExpoModulesCore
import Speech
import os

#if compiler(>=6.2)
private enum SpeechResultWait: Sendable {
  case finished(String)
  case timedOut
}

private actor SpeechResultWaiter {
  private var outcome: SpeechResultWait?
  private var waiter: CheckedContinuation<SpeechResultWait, Never>?

  func resolve(_ next: SpeechResultWait) {
    guard outcome == nil else { return }
    outcome = next
    if let waiter {
      self.waiter = nil
      waiter.resume(returning: next)
    }
  }

  func value() async -> SpeechResultWait {
    if let outcome { return outcome }
    return await withCheckedContinuation { continuation in
      if let outcome {
        continuation.resume(returning: outcome)
      } else {
        waiter = continuation
      }
    }
  }
}

@available(iOS 26.0, *)
final class ClassifySpeechAnalyzer {
  private static let log = Logger(subsystem: "com.chaeyn.classify", category: "speech")
  private let engine = AVAudioEngine()
  private let onPartial: (String) -> Void
  private let lock = NSLock()
  private var analyzer: SpeechAnalyzer?
  private var transcriber: SpeechTranscriber?
  private var inputContinuation: AsyncStream<AnalyzerInput>.Continuation?
  private var resultsTask: Task<String, Error>?
  private var converter: AVAudioConverter?
  private var outputFormat: AVAudioFormat?
  private var latestText = ""
  private var resultCount = 0
  private var tapCount = 0
  private var convertCount = 0
  private var loggedTap = false
  private var loggedConvert = false
  private var loggedConvertFailure = false
  private var tapInstalled = false
  private var running = false
  private var cancelled = false

  init(onPartial: @escaping (String) -> Void) {
    self.onPartial = onPartial
  }

  static func isSupported() -> Bool {
    SpeechTranscriber.isAvailable
  }

  static func supportedLocaleIdentifiers() async -> [String] {
    let locales = await SpeechTranscriber.supportedLocales
    return locales.map { $0.identifier(.bcp47) }
  }

  func start(localeIdentifier: String) async throws {
    if isRunning() {
      await cancel()
    }
    lock.lock()
    cancelled = false
    latestText = ""
    resultCount = 0
    tapCount = 0
    convertCount = 0
    loggedTap = false
    loggedConvert = false
    loggedConvertFailure = false
    lock.unlock()
    let target = Locale(identifier: localeIdentifier)
    var resolved = await SpeechTranscriber.supportedLocale(equivalentTo: target)
    if resolved == nil {
      let supported = await SpeechTranscriber.supportedLocales
      resolved = supported.first { locale in
        locale.language.languageCode == target.language.languageCode
      }
    }
    try throwIfCancelled()
    guard let locale = resolved else {
      Self.log.error("speech locale unsupported: \(localeIdentifier, privacy: .public)")
      throw speechError(SpeechErrorCode.locale, "Speech recognition is not supported for this language.")
    }
    Self.log.info("resolved speech locale \(locale.identifier, privacy: .public)")
    let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
    do {
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        Self.log.info("speech assets need download")
        try await request.downloadAndInstall()
      } else {
        Self.log.info("speech assets already downloaded")
      }
    } catch {
      Self.log.error("speech asset install failed: \(String(describing: error), privacy: .public)")
      throw speechError(SpeechErrorCode.asset, "Speech assets could not be installed.")
    }
    let installed = await AssetInventory.status(forModules: [transcriber]) == .installed
    Self.log.info("speech asset status \(installed ? "installed" : "not installed", privacy: .public)")
    guard installed else {
      throw speechError(SpeechErrorCode.asset, "Speech assets are not installed.")
    }
    try throwIfCancelled()
    try await ClassifySpeechPermissions.ensureMicrophone()
    try throwIfCancelled()
    do {
      try ClassifySpeechAudioSession.activate()
    } catch {
      Self.log.error("audio session failed: \(String(describing: error), privacy: .public)")
      throw speechError(SpeechErrorCode.failed, "The microphone is not available.")
    }
    let inputFormat = engine.inputNode.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
      ClassifySpeechAudioSession.deactivate()
      Self.log.error("microphone format unavailable")
      throw speechError(SpeechErrorCode.failed, "The microphone is not available.")
    }
    let best: AVAudioFormat? = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
    guard let format = best else {
      ClassifySpeechAudioSession.deactivate()
      Self.log.error("analyzer audio format unavailable")
      throw speechError(SpeechErrorCode.failed, "The analyzer audio format is not available.")
    }
    guard let converter = AVAudioConverter(from: inputFormat, to: format) else {
      ClassifySpeechAudioSession.deactivate()
      Self.log.error("audio conversion unavailable")
      throw speechError(SpeechErrorCode.failed, "Audio conversion is not available.")
    }
    Self.log.info("audio sample rates input \(inputFormat.sampleRate) analyzer \(format.sampleRate)")
    do {
      try throwIfCancelled()
      let analyzer = SpeechAnalyzer(modules: [transcriber])
      let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
      let results = transcriber.results
      let task = Task { [weak self] () throws -> String in
        var final = ""
        for try await result in results {
          let text = String(result.text.characters)
          if result.isFinal {
            final += text
            self?.storeLatest(final)
          } else {
            self?.storeLatest(final + text)
            self?.onPartial(final + text)
          }
        }
        self?.logResultsFinished()
        return final
      }
      self.analyzer = analyzer
      self.transcriber = transcriber
      self.inputContinuation = continuation
      self.resultsTask = task
      self.converter = converter
      self.outputFormat = format
      try await analyzer.prepareToAnalyze(in: format)
      try throwIfCancelled()
      try await analyzer.start(inputSequence: stream)
      try throwIfCancelled()
      installTap(format: format, continuation: continuation)
      engine.prepare()
      try engine.start()
      lock.lock()
      let stopped = cancelled
      if !stopped { running = true }
      lock.unlock()
      if stopped {
        await teardown()
        throw speechError(SpeechErrorCode.failed, "Speech recognition was cancelled.")
      }
    } catch {
      Self.log.error("speech start failed: \(String(describing: error), privacy: .public)")
      inputContinuation?.finish()
      resultsTask?.cancel()
      await teardown()
      throw speechError(SpeechErrorCode.failed, "Could not start speech recognition.")
    }
  }

  private func isRunning() -> Bool {
    lock.lock()
    let value = running
    lock.unlock()
    return value
  }

  private func throwIfCancelled() throws {
    lock.lock()
    let flag = cancelled
    lock.unlock()
    if flag {
      throw speechError(SpeechErrorCode.failed, "Speech recognition was cancelled.")
    }
  }

  private func storeLatest(_ text: String) {
    lock.lock()
    latestText = text
    resultCount += 1
    lock.unlock()
  }

  private func logResultsFinished() {
    lock.lock()
    let count = resultCount
    lock.unlock()
    Self.log.info("speech results finished: \(count)")
  }

  private func latestSnapshot() -> (text: String, results: Int) {
    lock.lock()
    let text = latestText
    let count = resultCount
    lock.unlock()
    return (text, count)
  }

  private func audioSnapshot() -> (tapped: Int, converted: Int) {
    lock.lock()
    let tapped = tapCount
    let converted = convertCount
    lock.unlock()
    return (tapped, converted)
  }

  private func removeTapIfInstalled() {
    lock.lock()
    let installed = tapInstalled
    tapInstalled = false
    lock.unlock()
    if installed {
      engine.inputNode.removeTap(onBus: 0)
    }
  }

  private func installTap(format: AVAudioFormat, continuation: AsyncStream<AnalyzerInput>.Continuation) {
    let input = engine.inputNode
    removeTapIfInstalled()
    input.installTap(onBus: 0, bufferSize: 4096, format: input.outputFormat(forBus: 0)) { [weak self] buffer, _ in
      guard let self, let converted = self.processTap(buffer, to: format) else { return }
      continuation.yield(AnalyzerInput(buffer: converted))
    }
    lock.lock()
    tapInstalled = true
    lock.unlock()
  }

  private func processTap(_ buffer: AVAudioPCMBuffer, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
    lock.lock()
    tapCount += 1
    let firstTap = !loggedTap
    if firstTap { loggedTap = true }
    lock.unlock()
    if firstTap {
      Self.log.info("first audio tap: \(buffer.frameLength) frames")
    }
    guard let converted = convert(buffer, to: format) else {
      lock.lock()
      let firstFailure = !loggedConvertFailure
      if firstFailure { loggedConvertFailure = true }
      lock.unlock()
      if firstFailure {
        Self.log.error("audio conversion failed")
      }
      return nil
    }
    lock.lock()
    convertCount += 1
    let firstConvert = !loggedConvert
    if firstConvert { loggedConvert = true }
    lock.unlock()
    if firstConvert {
      Self.log.info("first audio converted: \(converted.frameLength) frames")
    }
    return converted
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
    guard status != .error, output.frameLength > 0 else { return nil }
    return output
  }

  func stop() async throws -> String {
    lock.lock()
    let wasRunning = running
    running = false
    lock.unlock()
    guard wasRunning else {
      throw speechError(SpeechErrorCode.failed, "Speech recognition is not running.")
    }
    Self.log.info("stopping speech recognition")
    removeTapIfInstalled()
    if engine.isRunning { engine.stop() }
    inputContinuation?.finish()
    inputContinuation = nil
    guard let analyzer else {
      let text = latestSnapshot().text
      await teardown()
      return text
    }
    do {
      try await analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
      Self.log.error("speech finalize failed: \(String(describing: error), privacy: .public)")
      await teardown()
      throw speechError(SpeechErrorCode.failed, "Speech recognition could not finish.")
    }
    var text = ""
    if let task = resultsTask {
      let waiter = SpeechResultWaiter()
      let timeout = Task {
        try? await Task.sleep(nanoseconds: 3_000_000_000)
        if Task.isCancelled { return }
        await waiter.resolve(.timedOut)
      }
      Task {
        let value = (try? await task.value) ?? ""
        await waiter.resolve(.finished(value))
      }
      switch await waiter.value() {
      case .finished(let value):
        text = value
      case .timedOut:
        Self.log.error("speech results timed out")
        task.cancel()
      }
      timeout.cancel()
    }
    let snapshot = latestSnapshot()
    if text.isEmpty {
      text = snapshot.text
    }
    let audio = audioSnapshot()
    Self.log.info(
      "stop result length \(text.count) results \(snapshot.results) audio tapped \(audio.tapped) converted \(audio.converted)"
    )
    await teardown()
    return text
  }

  func cancel() async {
    lock.lock()
    cancelled = true
    let hasWork = running || analyzer != nil || resultsTask != nil || tapInstalled
    running = false
    lock.unlock()
    guard hasWork else { return }
    Self.log.info("cancelling speech recognition")
    removeTapIfInstalled()
    if engine.isRunning { engine.stop() }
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
    removeTapIfInstalled()
    if engine.isRunning { engine.stop() }
    inputContinuation?.finish()
    inputContinuation = nil
    resultsTask?.cancel()
    resultsTask = nil
    analyzer = nil
    transcriber = nil
    converter = nil
    outputFormat = nil
    lock.lock()
    latestText = ""
    resultCount = 0
    tapCount = 0
    convertCount = 0
    running = false
    lock.unlock()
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

  static func supportedLocaleIdentifiers() async -> [String] {
    []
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
