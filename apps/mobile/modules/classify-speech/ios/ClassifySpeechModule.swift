import AVFoundation
import ExpoModulesCore

enum SpeechErrorCode {
  static let unsupported = "ERR_SPEECH_UNSUPPORTED"
  static let locale = "ERR_SPEECH_LOCALE"
  static let asset = "ERR_SPEECH_ASSET"
  static let permission = "ERR_SPEECH_PERMISSION"
  static let failed = "ERR_SPEECH_FAILED"
}

func speechError(_ code: String, _ message: String) -> Exception {
  Exception(name: "ClassifySpeechError", description: message, code: code)
}

public final class ClassifySpeechModule: Module {
  private var analyzer: AnyObject?
  private var capture: ClassifySpeechCapture?

  public func definition() -> ModuleDefinition {
    Name("ClassifySpeech")
    Events("onPartial", "onAudio")

    Function("available") { () -> Bool in
      if #available(iOS 26.0, *) {
        return ClassifySpeechAnalyzer.isSupported()
      }
      return false
    }

    AsyncFunction("supportedLocales") { () async -> [String] in
      if #available(iOS 26.0, *) {
        return await ClassifySpeechAnalyzer.supportedLocaleIdentifiers()
      }
      return []
    }

    AsyncFunction("start") { (locale: String) async throws in
      guard #available(iOS 26.0, *) else {
        throw speechError(SpeechErrorCode.unsupported, "On-device speech recognition needs iOS 26.")
      }
      if let current = self.analyzer as? ClassifySpeechAnalyzer {
        await current.cancel()
      }
      let runner = ClassifySpeechAnalyzer { [weak self] text in
        DispatchQueue.main.async {
          self?.sendEvent("onPartial", ["text": text])
        }
      }
      self.analyzer = runner
      do {
        try await runner.start(localeIdentifier: locale)
      } catch {
        self.analyzer = nil
        await runner.cancel()
        throw error
      }
    }

    AsyncFunction("stop") { () async throws -> String in
      guard #available(iOS 26.0, *), let runner = self.analyzer as? ClassifySpeechAnalyzer else {
        throw speechError(SpeechErrorCode.unsupported, "On-device speech recognition needs iOS 26.")
      }
      self.analyzer = nil
      return try await runner.stop()
    }

    AsyncFunction("cancel") { () async in
      if #available(iOS 26.0, *), let runner = self.analyzer as? ClassifySpeechAnalyzer {
        self.analyzer = nil
        await runner.cancel()
      }
    }

    AsyncFunction("startCapture") { () async throws in
      if let current = self.capture {
        await current.stop()
      }
      let runner = ClassifySpeechCapture { [weak self] audio in
        DispatchQueue.main.async {
          self?.sendEvent("onAudio", ["audio": audio])
        }
      }
      try await runner.start()
      self.capture = runner
    }

    AsyncFunction("stopCapture") { () async in
      if let current = self.capture {
        self.capture = nil
        await current.stop()
      }
    }

    OnDestroy {
      if #available(iOS 26.0, *), let runner = self.analyzer as? ClassifySpeechAnalyzer {
        self.analyzer = nil
        Task { await runner.cancel() }
      }
      if let current = self.capture {
        self.capture = nil
        Task { await current.stop() }
      }
    }
  }
}
