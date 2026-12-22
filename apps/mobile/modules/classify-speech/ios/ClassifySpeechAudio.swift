import AVFoundation
import ExpoModulesCore

enum ClassifySpeechPermissions {
  static func requestMicrophone() async -> Bool {
    if #available(iOS 17.0, *) {
      return await withCheckedContinuation { continuation in
        AVAudioApplication.requestRecordPermission { granted in
          continuation.resume(returning: granted)
        }
      }
    }
    return await withCheckedContinuation { continuation in
      AVAudioSession.sharedInstance().requestRecordPermission { granted in
        continuation.resume(returning: granted)
      }
    }
  }

  static func ensureMicrophone() async throws {
    guard await requestMicrophone() else {
      throw speechError(SpeechErrorCode.permission, "Microphone access is required for voice input.")
    }
  }
}

enum ClassifySpeechAudioSession {
  static func activate() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .default, options: [])
    try session.setActive(true)
  }

  static func deactivate() {
    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
  }
}

final class PCM16Converter {
  private let converter: AVAudioConverter
  private let outputFormat: AVAudioFormat
  private let ratio: Double

  init(from inputFormat: AVAudioFormat) throws {
    guard let output = AVAudioFormat(
      commonFormat: .pcmFormatInt16,
      sampleRate: 16_000,
      channels: 1,
      interleaved: true
    ) else {
      throw speechError(SpeechErrorCode.failed, "The 16 kHz audio format is not available.")
    }
    guard let converter = AVAudioConverter(from: inputFormat, to: output) else {
      throw speechError(SpeechErrorCode.failed, "Audio conversion is not available.")
    }
    self.converter = converter
    self.outputFormat = output
    self.ratio = output.sampleRate / inputFormat.sampleRate
  }

  func convert(_ buffer: AVAudioPCMBuffer) -> Data? {
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1024
    guard let output = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else {
      return nil
    }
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
    let audioBuffer = output.audioBufferList.pointee.mBuffers
    guard let data = audioBuffer.mData else { return nil }
    return Data(bytes: data, count: Int(audioBuffer.mDataByteSize))
  }
}
