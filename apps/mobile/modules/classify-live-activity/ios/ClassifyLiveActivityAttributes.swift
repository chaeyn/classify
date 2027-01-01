import ActivityKit
import Foundation

@available(iOS 16.1, *)
struct ClassifyLiveActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var active: Int
    var queued: Int
    var running: Int
    var waiting: Int
    var blocked: Int
    var needsInput: Int
    var updatedAt: Double
  }

  init() {}
}
