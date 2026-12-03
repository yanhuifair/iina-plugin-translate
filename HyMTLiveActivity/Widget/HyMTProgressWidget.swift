import ActivityKit
import SwiftUI
import WidgetKit

@main
struct HyMTProgressWidgetBundle: WidgetBundle {
    var body: some Widget {
        HyMTProgressLiveActivity()
    }
}

struct HyMTProgressLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TranslationProgressAttributes.self) { context in
            // Menu bar (non-Dynamic-Island Macs) and Lock Screen presentation.
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Label("Hy-MT3 字幕翻译", systemImage: "captions.bubble")
                    Spacer()
                    Text("\(context.state.percent)%")
                        .font(.title3.monospacedDigit())
                        .foregroundStyle(.green)
                }
                ProgressView(value: Double(context.state.percent), total: 100)
                    .tint(.green)
                HStack {
                    Text("\(context.state.done)/\(context.state.total) 行")
                    Spacer()
                    Text(context.state.etaText)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            .padding()
            .activityBackgroundTint(Color.black.opacity(0.85))
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "captions.bubble")
                        .foregroundStyle(.green)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.state.label)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text("\(context.state.percent)%")
                        .monospacedDigit()
                        .foregroundStyle(.green)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 6) {
                        ProgressView(value: Double(context.state.percent), total: 100)
                            .tint(.green)
                        HStack {
                            Text("\(context.state.done)/\(context.state.total) 行")
                            Spacer()
                            Text(context.state.etaText)
                        }
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                }
            } compactLeading: {
                Image(systemName: "captions.bubble")
                    .foregroundStyle(.green)
            } compactTrailing: {
                Text("\(context.state.percent)%")
                    .monospacedDigit()
                    .foregroundStyle(.green)
            } minimal: {
                Text("\(context.state.percent)%")
                    .monospacedDigit()
            }
            .widgetURL(URL(string: "hymtprogress://status"))
            .keylineTint(.green)
        }
    }
}
