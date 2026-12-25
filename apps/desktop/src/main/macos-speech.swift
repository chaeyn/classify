import AVFoundation
import Foundation
import Speech

private let reasonUnsupported: Int32 = 1
private let reasonLocale: Int32 = 2
private let reasonAssets: Int32 = 3
private let reasonFailed: Int32 = 4

private enum SpeechSetupError: Error {
  case unsupportedLocale
  case assets(String)
}

private func sameLocale(_ left: Locale, _ right: Locale) -> Bool {
  left.identifier(.bcp47).caseInsensitiveCompare(right.identifier(.bcp47)) == .orderedSame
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
    guard let converted = convert(pcm) else { return }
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
      try? await analyzer?.finalizeAndFinishThroughEndOfInput()
      _ = await inputTask?.value
      _ = await resultTask?.value
      let (cancelled, text, error) = self.lock.withLock {
        (self.cancelled, self.finalized.isEmpty ? self.latest : self.finalized, self.errorMessage)
      }
      if cancelled {
        "Speech recognition was cancelled.".withCString { done(nil, $0, context) }
        return
      }
      reportFinish(done: done, text: text, error: error, context: context)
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
private func speechLocaleSupported(_ identifier: String) async -> Bool {
  let locale = Locale(identifier: identifier)
  let supported = await SpeechTranscriber.supportedLocales
  return supported.contains(where: { sameLocale($0, locale) })
}

@available(macOS 26.0, *)
private func makeSpeechSession(
  localeIdentifier: String,
  partial: ClassifySpeechPartialCallback?,
  partialContext: UnsafeMutableRawPointer?
) async throws -> SpeechSession {
  let locale = Locale(identifier: localeIdentifier)
  let supported = await SpeechTranscriber.supportedLocales
  guard supported.contains(where: { sameLocale($0, locale) }) else {
    throw SpeechSetupError.unsupportedLocale
  }
  let transcriber = SpeechTranscriber(
    locale: locale,
    transcriptionOptions: [],
    reportingOptions: [.volatileResults],
    attributeOptions: []
  )
  do {
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      try await request.downloadAndInstall()
    }
  } catch {
    throw SpeechSetupError.assets(error.localizedDescription)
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
  let converter =
    sameFormat(analyzerFormat, sourceFormat)
    ? nil : AVAudioConverter(from: sourceFormat, to: analyzerFormat)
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
    } catch {
      session.setError(error.localizedDescription)
    }
  }
  let inputTask = Task.detached {
    do {
      try await analyzer.start(inputSequence: stream)
    } catch {
      session.setError(error.localizedDescription)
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
    return 1
  }
  return 0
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
