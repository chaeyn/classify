import ActivityKit
import ExpoModulesCore
import Foundation

struct LiveActivitySnapshotRecord: Record {
  @Field var active: Int = 0
  @Field var queued: Int = 0
  @Field var running: Int = 0
  @Field var waiting: Int = 0
  @Field var blocked: Int = 0
  @Field var needsInput: Int = 0
  @Field var updatedAt: Double = 0
  @Field var staleAt: Double = 0
}

enum LiveActivityErrorCode {
  static let unsupported = "ERR_LIVE_ACTIVITY_UNSUPPORTED"
}

public final class ClassifyLiveActivityModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClassifyLiveActivity")

    Function("available") { () -> Bool in
      if #available(iOS 16.1, *) {
        return ActivityAuthorizationInfo().areActivitiesEnabled
      }
      return false
    }

    AsyncFunction("start") { (snapshot: LiveActivitySnapshotRecord) async throws in
      guard #available(iOS 16.1, *) else {
        throw Exception(
          name: "ClassifyLiveActivityError",
          description: "Live Activities need iOS 16.1.",
          code: LiveActivityErrorCode.unsupported
        )
      }
      guard ActivityAuthorizationInfo().areActivitiesEnabled else {
        throw Exception(
          name: "ClassifyLiveActivityError",
          description: "Live Activities are turned off.",
          code: LiveActivityErrorCode.unsupported
        )
      }
      try await self.apply(snapshot, startIfNeeded: true)
    }

    AsyncFunction("update") { (snapshot: LiveActivitySnapshotRecord) async throws in
      guard #available(iOS 16.1, *) else {
        return
      }
      guard ActivityAuthorizationInfo().areActivitiesEnabled else {
        return
      }
      try await self.apply(snapshot, startIfNeeded: false)
    }

    AsyncFunction("end") { () async in
      if #available(iOS 16.1, *) {
        await self.endAll()
      }
    }
  }

  @available(iOS 16.1, *)
  private func makeState(
    _ snapshot: LiveActivitySnapshotRecord
  ) -> ClassifyLiveActivityAttributes.ContentState {
    ClassifyLiveActivityAttributes.ContentState(
      active: snapshot.active,
      queued: snapshot.queued,
      running: snapshot.running,
      waiting: snapshot.waiting,
      blocked: snapshot.blocked,
      needsInput: snapshot.needsInput,
      updatedAt: snapshot.updatedAt
    )
  }

  @available(iOS 16.1, *)
  private func staleDate(_ snapshot: LiveActivitySnapshotRecord) -> Date {
    let milliseconds = snapshot.staleAt > 0 ? snapshot.staleAt : snapshot.updatedAt
    return Date(timeIntervalSince1970: milliseconds / 1000)
  }

  @available(iOS 16.1, *)
  private func apply(_ snapshot: LiveActivitySnapshotRecord, startIfNeeded: Bool) async throws {
    let state = makeState(snapshot)
    if #available(iOS 16.2, *) {
      let next = ActivityContent(state: state, staleDate: staleDate(snapshot))
      if let existing = Activity<ClassifyLiveActivityAttributes>.activities.first {
        await existing.update(next)
        return
      }
      guard startIfNeeded else { return }
      _ = try Activity<ClassifyLiveActivityAttributes>.request(
        attributes: ClassifyLiveActivityAttributes(),
        content: next,
        pushType: nil
      )
      return
    }
    guard startIfNeeded, Activity<ClassifyLiveActivityAttributes>.activities.isEmpty else { return }
    _ = try Activity<ClassifyLiveActivityAttributes>.request(
      attributes: ClassifyLiveActivityAttributes(),
      contentState: state,
      dismissalPolicy: .immediate
    )
  }

  @available(iOS 16.1, *)
  private func endAll() async {
    if #available(iOS 16.2, *) {
      for activity in Activity<ClassifyLiveActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }
  }
}
