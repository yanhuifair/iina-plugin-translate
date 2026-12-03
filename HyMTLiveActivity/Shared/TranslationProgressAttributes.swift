import ActivityKit
import Foundation

/// Static + dynamic data shared by the bridge app and its widget extension.
/// ActivityKit copies these values into the Live Activity, so no App Group
/// container is required.
public struct TranslationProgressAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var done: Int
        public var total: Int
        public var percent: Int
        public var etaSeconds: Int
        public var label: String
        public var isFinished: Bool

        public init(
            done: Int = 0,
            total: Int = 0,
            percent: Int = 0,
            etaSeconds: Int = 0,
            label: String = "准备中",
            isFinished: Bool = false
        ) {
            self.done = done
            self.total = total
            self.percent = min(100, max(0, percent))
            self.etaSeconds = max(0, etaSeconds)
            self.label = label
            self.isFinished = isFinished
        }

        public var etaText: String {
            if isFinished { return "已完成" }
            if etaSeconds <= 0 { return "计算中" }
            if etaSeconds < 60 { return "剩余 \(etaSeconds)s" }
            return "剩余 \(etaSeconds / 60)m\(etaSeconds % 60)s"
        }
    }

    public var title: String
    public var startedAt: Date

    public init(title: String = "Hy-MT3 字幕翻译", startedAt: Date = Date()) {
        self.title = title
        self.startedAt = startedAt
    }
}

/// Payload accepted by the localhost bridge. All fields are optional so the
/// plugin can send partial updates without version coupling.
public struct ProgressPayload: Decodable {
    public var title: String?
    public var done: Int?
    public var total: Int?
    public var percent: Int?
    public var etaSeconds: Int?
    public var label: String?
    public var finished: Bool?

    public init(
        title: String? = nil,
        done: Int? = nil,
        total: Int? = nil,
        percent: Int? = nil,
        etaSeconds: Int? = nil,
        label: String? = nil,
        finished: Bool? = nil
    ) {
        self.title = title
        self.done = done
        self.total = total
        self.percent = percent
        self.etaSeconds = etaSeconds
        self.label = label
        self.finished = finished
    }

    public func contentState() -> TranslationProgressAttributes.ContentState {
        let doneValue = done ?? 0
        let totalValue = total ?? 0
        let resolvedPercent = percent ?? (totalValue > 0 ? doneValue * 100 / totalValue : 0)
        return TranslationProgressAttributes.ContentState(
            done: doneValue,
            total: totalValue,
            percent: resolvedPercent,
            etaSeconds: etaSeconds ?? 0,
            label: label ?? "翻译中",
            isFinished: finished ?? false
        )
    }
}
