import AVFoundation
import Foundation
import Speech
import os

private let reasonUnsupported: Int32 = 1
private let reasonLocale: Int32 = 2
private let reasonAssets: Int32 = 3
private let reasonFailed: Int32 = 4

private let speechLog = Logger(subsystem: "com.chaeyn.classify", category: "speech")

private enum SpeechSetupError: Error {
  case unsupportedLocale
  case assets(String)
}

private enum SpeechResultWait: Sendable {
  case finished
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

private func sameFormat(_ left: AVAudioFormat, _ right: AVAudioFormat) -> Bool {
  left.sampleRate == right.sampleRate &&
    left.channelCount == right.channelCount &&
    left.commonFormat == right.commonFormat &&
    left.isInterleaved == right.isInterleaved
}

@available(macOS 26.0, *)
private final class SpeechSession {
  private let lock = NSLock()
  private let partial: ClassifySpeechPartialCallback?
  private let partialContext: UnsafeMutableRawPointer?
  private let analyzerFormat: AVAudioFormat
  private let sourceFormat: AVAudioFormat
  private let converter: AVAudioConverter?
  private var continuation: AsyncStream<AnalyzerInput>.Continuation?
  private var analyzer: SpeechAnalyzer?
  private var inputTask: Task<Void, Never>?
  private var resultTask: Task<Void, Never>?
  private var finalized = ""
  private var latest = ""
  private var resultCount = 0
  private var pushCount = 0
  private var convertCount = 0
  private var loggedConvertFailure = false
  private var errorMessage: String?
  private var finishing = false
  private var cancelled = false

  init(
    partial: ClassifySpeechPartialCallback?,
    partialContext: UnsafeMutableRawPointer?,
    analyzerFormat: AVAudioFormat,
    sourceFormat: AVAudioFormat,
    converter: AVAudioConverter?
  ) {
    self.partial = partial
    self.partialContext = partialContext
    self.analyzerFormat = analyzerFormat
    self.sourceFormat = sourceFormat
    self.converter = converter
  }

  func attach(
    continuation: AsyncStream<AnalyzerInput>.Continuation,
    analyzer: SpeechAnalyzer,
    inputTask: Task<Void, Never>,
    resultTask: Task<Void, Never>
  ) {
    lock.lock()
    self.continuation = continuation
    self.analyzer = analyzer
    self.inputTask = inputTask
    self.resultTask = resultTask
    lock.unlock()
  }

  func record(_ result: SpeechTranscriber.Result) {
    lock.lock()
    defer { lock.unlock() }
    if cancelled { return }
    resultCount += 1
    let piece = String(result.text.characters)
    if result.isFinal {
      finalized += piece
      latest = finalized
    } else {
      latest = finalized + piece
    }
    if let partial {
      latest.withCString { partial($0, partialContext) }
    }
  }

  func logResultsFinished() {
    lock.lock()
    let count = resultCount
    lock.unlock()
    speechLog.info("speech results finished: \(count)")
  }

  func setError(_ message: String) {
    lock.lock()
    if errorMessage == nil { errorMessage = message }
    lock.unlock()
  }

  func push(_ bytes: UnsafePointer<UInt8>, _ length: Int) {
    let frames = length / 2
    if frames <= 0 { return }
    lock.lock()
    let blocked = cancelled || finishing
    let continuation = self.continuation
    lock.unlock()
    if blocked || continuation == nil { return }
    guard
      let pcm = AVAudioPCMBuffer(
        pcmFormat: sourceFormat, frameCapacity: AVAudioFrameCount(frames))
    else { return }
    pcm.frameLength = AVAudioFrameCount(frames)
    guard let channel = pcm.int16ChannelData?[0] else { return }
    bytes.withMemoryRebound(to: Int16.self, capacity: frames) { source in
      channel.update(from: source, count: frames)
    }
    guard let converted = convert(pcm) else {
      lock.lock()
      let firstFailure = !loggedConvertFailure
      if firstFailure { loggedConvertFailure = true }
      lock.unlock()
      if firstFailure {
        speechLog.error("audio conversion failed")
      }
      return
    }
    lock.lock()
    pushCount += 1
    convertCount += 1
    lock.unlock()
    continuation?.yield(AnalyzerInput(buffer: converted))
  }

  private func convert(_ input: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard let converter else { return input }
    let ratio = analyzerFormat.sampleRate / sourceFormat.sampleRate
    let capacity = AVAudioFrameCount((Double(input.frameLength) * ratio).rounded(.up)) + 64
    guard
      let output = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: capacity)
    else { return nil }
    var supplied = false
    var conversionError: NSError?
    let status = converter.convert(to: output, error: &conversionError) { _, outStatus in
      if supplied {
        outStatus.pointee = .noDataNow
        return nil
      }
      supplied = true
      outStatus.pointee = .haveData
      return input
    }
    if conversionError != nil || status == .error || output.frameLength == 0 { return nil }
    return output
  }

  func finish(done: ClassifySpeechFinishCallback?, context: UnsafeMutableRawPointer?) {
    guard let done else { return }
    lock.lock()
    if cancelled {
      lock.unlock()
      "Speech recognition was cancelled.".withCString { done(nil, $0, context) }
      return
    }
    if finishing {
      let text = finalized.isEmpty ? latest : finalized
      let error = errorMessage
      lock.unlock()
      reportFinish(done: done, text: text, error: error, context: context)
      return
    }
    finishing = true
    let continuation = self.continuation
    let analyzer = self.analyzer
    let inputTask = self.inputTask
    let resultTask = self.resultTask
    lock.unlock()
    continuation?.finish()
    Task.detached {
      do {
        try await analyzer?.finalizeAndFinishThroughEndOfInput()
      } catch {
        speechLog.error("speech finalize failed: \(String(describing: error), privacy: .public)")
      }
      _ = await inputTask?.value
      var timedOut = false
      if let resultTask {
        let waiter = SpeechResultWaiter()
        let timeout = Task {
          try? await Task.sleep(nanoseconds: 3_000_000_000)
          if Task.isCancelled { return }
          await waiter.resolve(.timedOut)
        }
        Task {
          await resultTask.value
          await waiter.resolve(.finished)
        }
        switch await waiter.value() {
        case .finished:
          break
        case .timedOut:
          timedOut = true
          speechLog.error("speech results timed out")
          resultTask.cancel()
        }
        timeout.cancel()
      }
      let snapshot = self.lock.withLock {
        (
          cancelled: self.cancelled,
          finalized: self.finalized,
          latest: self.latest,
          error: self.errorMessage,
          results: self.resultCount,
          pushed: self.pushCount,
          converted: self.convertCount
        )
      }
      var text = snapshot.finalized
      if timedOut || text.isEmpty {
        resultTask?.cancel()
        text = snapshot.latest
      }
      speechLog.info(
        "stop result length \(text.count) results \(snapshot.results) audio \(snapshot.pushed) converted \(snapshot.converted)"
      )
      if snapshot.cancelled {
        "Speech recognition was cancelled.".withCString { done(nil, $0, context) }
        return
      }
      reportFinish(done: done, text: text, error: snapshot.error, context: context)
    }
  }

  func cancel() {
    lock.lock()
    cancelled = true
    let continuation = self.continuation
    let analyzer = self.analyzer
    let inputTask = self.inputTask
    let resultTask = self.resultTask
    self.continuation = nil
    self.analyzer = nil
    lock.unlock()
    continuation?.finish()
    if let analyzer {
      Task.detached {
        await analyzer.cancelAndFinishNow()
      }
    }
    inputTask?.cancel()
    resultTask?.cancel()
  }
}

private func reportFinish(
  done: ClassifySpeechFinishCallback,
  text: String,
  error: String?,
  context: UnsafeMutableRawPointer?
) {
  if let error {
    error.withCString { done(nil, $0, context) }
  } else {
    text.withCString { done($0, nil, context) }
  }
}

@available(macOS 26.0, *)
private func resolveSpeechLocale(_ identifier: String) async -> Locale? {
  let target = Locale(identifier: identifier)
  if let equivalent = await SpeechTranscriber.supportedLocale(equivalentTo: target) {
    return equivalent
  }
  let supported = await SpeechTranscriber.supportedLocales
  return supported.first { locale in
    locale.language.languageCode == target.language.languageCode
  }
}

@available(macOS 26.0, *)
private func speechLocaleSupported(_ identifier: String) async -> Bool {
  let resolved = await resolveSpeechLocale(identifier)
  return resolved != nil
}

@available(macOS 26.0, *)
private func makeSpeechSession(
  localeIdentifier: String,
  partial: ClassifySpeechPartialCallback?,
  partialContext: UnsafeMutableRawPointer?
) async throws -> SpeechSession {
  let identifier = localeIdentifier
  guard let locale = await resolveSpeechLocale(identifier) else {
    speechLog.error("speech locale unsupported: \(identifier, privacy: .public)")
    throw SpeechSetupError.unsupportedLocale
  }
  speechLog.info("resolved speech locale \(locale.identifier(.bcp47), privacy: .public)")
  let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
  do {
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      speechLog.info("speech assets need download")
      try await request.downloadAndInstall()
    } else {
      speechLog.info("speech assets already downloaded")
    }
  } catch {
    speechLog.error("speech asset install failed: \(String(describing: error), privacy: .public)")
    throw SpeechSetupError.assets(error.localizedDescription)
  }
  let installed = await AssetInventory.status(forModules: [transcriber]) == .installed
  speechLog.info(
    "speech asset status \(installed ? "installed" : "not installed", privacy: .public)")
  guard installed else {
    throw SpeechSetupError.assets("Speech assets are not installed.")
  }
  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let analyzerFormat =
    await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
    ?? AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)!
  let sourceFormat = AVAudioFormat(
    commonFormat: .pcmFormatInt16,
    sampleRate: 16_000,
    channels: 1,
    interleaved: true
  )!
  speechLog.info(
    "audio sample rates input \(sourceFormat.sampleRate) analyzer \(analyzerFormat.sampleRate)")
  let converter =
    sameFormat(analyzerFormat, sourceFormat)
    ? nil : AVAudioConverter(from: sourceFormat, to: analyzerFormat)
  do {
    try await analyzer.prepareToAnalyze(in: analyzerFormat)
  } catch {
    speechLog.error("speech prepare failed: \(String(describing: error), privacy: .public)")
    throw error
  }
  let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
  let session = SpeechSession(
    partial: partial,
    partialContext: partialContext,
    analyzerFormat: analyzerFormat,
    sourceFormat: sourceFormat,
    converter: converter
  )
  let resultTask = Task.detached {
    do {
      for try await result in transcriber.results {
        session.record(result)
      }
      session.logResultsFinished()
    } catch {
      if !Task.isCancelled {
        speechLog.error("speech results failed: \(String(describing: error), privacy: .public)")
        session.setError(error.localizedDescription)
      }
    }
  }
  let inputTask = Task.detached {
    do {
      try await analyzer.start(inputSequence: stream)
    } catch {
      if !Task.isCancelled {
        speechLog.error("speech start failed: \(String(describing: error), privacy: .public)")
        session.setError(error.localizedDescription)
      }
    }
  }
  session.attach(
    continuation: continuation,
    analyzer: analyzer,
    inputTask: inputTask,
    resultTask: resultTask
  )
  return session
}

@_cdecl("classify_speech_supported")
public func classifySpeechSupported() -> Int32 {
  if #available(macOS 26.0, *) {
    return SpeechTranscriber.isAvailable ? 1 : 0
  }
  return 0
}

@_cdecl("classify_speech_real_module")
public func classifySpeechRealModule() -> Int32 {
  return 1
}

@_cdecl("classify_speech_check_locale")
public func classifySpeechCheckLocale(
  _ localeC: UnsafePointer<CChar>?,
  _ done: ClassifySpeechCheckCallback?,
  _ context: UnsafeMutableRawPointer?
) {
  guard let done else { return }
  if #available(macOS 26.0, *) {
    let identifier = localeC.map { String(cString: $0) } ?? ""
    Task.detached {
      let supported = await speechLocaleSupported(identifier)
      done(supported ? 1 : 0, context)
    }
  } else {
    done(0, context)
  }
}

@_cdecl("classify_speech_locales")
public func classifySpeechLocales(
  _ done: ClassifySpeechLocalesCallback?,
  _ context: UnsafeMutableRawPointer?
) {
  guard let done else { return }
  if #available(macOS 26.0, *) {
    Task.detached {
      let supported = await SpeechTranscriber.supportedLocales
      let installed = await SpeechTranscriber.installedLocales
      let installedIds = Set(installed.map { $0.identifier(.bcp47).lowercased() })
      let items = supported.map { $0.identifier(.bcp47) }.sorted().map { identifier -> [String: Any] in
        [
          "locale": identifier,
          "installed": installedIds.contains(identifier.lowercased()),
        ]
      }
      let data = (try? JSONSerialization.data(withJSONObject: items)) ?? Data("[]".utf8)
      let json = String(data: data, encoding: .utf8) ?? "[]"
      json.withCString { done($0, context) }
    }
  } else {
    "[]".withCString { done($0, context) }
  }
}

@_cdecl("classify_speech_start")
public func classifySpeechStart(
  _ localeC: UnsafePointer<CChar>?,
  _ partial: ClassifySpeechPartialCallback?,
  _ partialContext: UnsafeMutableRawPointer?,
  _ done: ClassifySpeechStartCallback?,
  _ doneContext: UnsafeMutableRawPointer?
) {
  guard let done else { return }
  guard let localeC else {
    "Missing speech locale.".withCString { done(nil, reasonFailed, $0, doneContext) }
    return
  }
  if #available(macOS 26.0, *) {
    let identifier = String(cString: localeC)
    Task.detached {
      do {
        let session = try await makeSpeechSession(
          localeIdentifier: identifier,
          partial: partial,
          partialContext: partialContext
        )
        let pointer = Unmanaged.passRetained(session).toOpaque()
        done(pointer, 0, nil, doneContext)
      } catch SpeechSetupError.unsupportedLocale {
        "Speech recognition does not support this language.".withCString {
          done(nil, reasonLocale, $0, doneContext)
        }
      } catch SpeechSetupError.assets(let message) {
        message.withCString { done(nil, reasonAssets, $0, doneContext) }
      } catch {
        error.localizedDescription.withCString {
          done(nil, reasonFailed, $0, doneContext)
        }
      }
    }
  } else {
    "Speech recognition requires macOS 26 or later.".withCString {
      done(nil, reasonUnsupported, $0, doneContext)
    }
  }
}

@_cdecl("classify_speech_push")
public func classifySpeechPush(
  _ session: UnsafeMutableRawPointer?,
  _ bytes: UnsafePointer<UInt8>?,
  _ length: Int
) {
  if #available(macOS 26.0, *) {
    guard let session, let bytes, length > 0 else { return }
    let box = Unmanaged<SpeechSession>.fromOpaque(session).takeUnretainedValue()
    box.push(bytes, length)
  }
}

@_cdecl("classify_speech_finish")
public func classifySpeechFinish(
  _ session: UnsafeMutableRawPointer?,
  _ done: ClassifySpeechFinishCallback?,
  _ context: UnsafeMutableRawPointer?
) {
  if #available(macOS 26.0, *) {
    guard let session else { return }
    let box = Unmanaged<SpeechSession>.fromOpaque(session).takeUnretainedValue()
    box.finish(done: done, context: context)
  }
}

@_cdecl("classify_speech_cancel")
public func classifySpeechCancel(_ session: UnsafeMutableRawPointer?) {
  if #available(macOS 26.0, *) {
    guard let session else { return }
    let box = Unmanaged<SpeechSession>.fromOpaque(session).takeRetainedValue()
    box.cancel()
  }
}

@_cdecl("classify_speech_release")
public func classifySpeechRelease(_ session: UnsafeMutableRawPointer?) {
  if #available(macOS 26.0, *) {
    guard let session else { return }
    _ = Unmanaged<SpeechSession>.fromOpaque(session).takeRetainedValue()
  }
}
