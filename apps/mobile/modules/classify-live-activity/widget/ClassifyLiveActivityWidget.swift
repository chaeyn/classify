import ActivityKit
import SwiftUI
import WidgetKit

private enum LiveActivityCopy {
  static var korean: Bool {
    Locale.current.language.languageCode?.identifier == "ko"
  }

  static var workersTitle: String {
    korean ? "Worker" : "Workers"
  }

  static var staleLabel: String {
    korean ? "오래된 정보" : "Out of date"
  }

  static var running: String {
    korean ? "실행 중" : "Running"
  }

  static var waiting: String {
    korean ? "대기 중" : "Waiting"
  }

  static var needsInput: String {
    korean ? "입력 필요" : "Needs input"
  }

  static var blocked: String {
    korean ? "막힘" : "Blocked"
  }

  static var queued: String {
    korean ? "대기열" : "Queued"
  }

  static func activeSummary(_ count: Int) -> String {
    if korean {
      return "Worker \(count)개 진행 중"
    }
    return count == 1 ? "1 Worker running" : "\(count) Workers running"
  }

  static func updatedText(_ date: Date) -> String {
    let time = date.formatted(date: .omitted, time: .shortened)
    return korean ? "업데이트 \(time)" : "Updated \(time)"
  }
}

@available(iOS 16.1, *)
struct StatusRowView: View {
  let label: String
  let count: Int

  var body: some View {
    if count > 0 {
      HStack {
        Text(label)
          .font(.caption)
          .foregroundStyle(.secondary)
        Spacer()
        Text("\(count)")
          .font(.caption.weight(.semibold))
      }
    }
  }
}

@available(iOS 16.1, *)
struct StatusCountsView: View {
  let state: ClassifyLiveActivityAttributes.ContentState

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      StatusRowView(label: LiveActivityCopy.running, count: state.running)
      StatusRowView(label: LiveActivityCopy.waiting, count: state.waiting)
      StatusRowView(label: LiveActivityCopy.needsInput, count: state.needsInput)
      StatusRowView(label: LiveActivityCopy.blocked, count: state.blocked)
      StatusRowView(label: LiveActivityCopy.queued, count: state.queued)
    }
  }
}

@available(iOS 16.1, *)
struct LockScreenBanner: View {
  let state: ClassifyLiveActivityAttributes.ContentState
  let isStale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Image(systemName: "gearshape.2.fill")
        Text(LiveActivityCopy.workersTitle)
          .font(.headline)
        Spacer()
        if isStale {
          Text(LiveActivityCopy.staleLabel)
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
      Text(LiveActivityCopy.activeSummary(state.active))
        .font(.title3.weight(.semibold))
      StatusCountsView(state: state)
      Text(LiveActivityCopy.updatedText(Date(timeIntervalSince1970: state.updatedAt / 1000)))
        .font(.caption2)
        .foregroundStyle(.secondary)
    }
    .padding(16)
  }
}

@available(iOS 16.2, *)
struct ExpandedStatusView: View {
  let state: ClassifyLiveActivityAttributes.ContentState
  let isStale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Image(systemName: "gearshape.2.fill")
        Text(LiveActivityCopy.workersTitle)
          .font(.headline)
        Spacer()
        if isStale {
          Text(LiveActivityCopy.staleLabel)
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
      Text(LiveActivityCopy.activeSummary(state.active))
        .font(.subheadline.weight(.semibold))
      StatusCountsView(state: state)
    }
  }
}

@available(iOS 16.2, *)
struct MinimalWorkerView: View {
  let count: Int

  var body: some View {
    HStack(spacing: 2) {
      Circle()
        .frame(width: 6, height: 6)
      Text("\(count)")
        .font(.caption2.weight(.bold))
    }
  }
}

@available(iOS 16.1, *)
private func staleFlag(_ context: ActivityViewContext<ClassifyLiveActivityAttributes>) -> Bool {
  if #available(iOS 16.2, *) {
    return context.isStale
  }
  return false
}

@available(iOS 16.2, *)
struct ClassifyLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: ClassifyLiveActivityAttributes.self) { context in
      LockScreenBanner(state: context.state, isStale: staleFlag(context))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.center) {
          ExpandedStatusView(state: context.state, isStale: staleFlag(context))
        }
      } compactLeading: {
        Image(systemName: "gearshape.2.fill")
      } compactTrailing: {
        Text("\(context.state.active)")
      } minimal: {
        MinimalWorkerView(count: context.state.active)
      }
    }
  }
}

@main
struct ClassifyLiveActivityBundle: WidgetBundle {
  var body: some Widget {
    ClassifyLiveActivityWidget()
  }
}
