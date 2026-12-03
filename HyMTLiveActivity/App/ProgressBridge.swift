import ActivityKit
import AppKit
import Foundation
import ServiceManagement
import SwiftUI

@MainActor
final class ProgressBridge: ObservableObject {
    @Published private(set) var statusText = "等待插件推送进度"
    @Published private(set) var launchAtLogin = false

    private var server: ProgressHTTPServer?
    private var current: Activity<TranslationProgressAttributes>?

    init() {
        server = ProgressHTTPServer(port: 9934) { [weak self] route, payload in
            Task { @MainActor in
                guard let self else { return }
                switch route {
                case "/start": await self.startActivity(payload)
                case "/update": await self.updateActivity(payload)
                case "/end": await self.endActivity(payload)
                default: break
                }
            }
        }
        server?.start()

        launchAtLogin = SMAppService.mainApp.status == .enabled
        if !ActivityAuthorizationInfo().areActivitiesEnabled {
            statusText = "实时活动被系统设置关闭"
        }
    }

    deinit {
        server?.stop()
    }

    func toggleLaunchAtLogin() {
        let service = SMAppService.mainApp
        do {
            if service.status == .enabled {
                try service.unregister()
            } else {
                try service.register()
            }
            launchAtLogin = service.status == .enabled
        } catch {
            statusText = "开机启动设置失败：\(error.localizedDescription)"
        }
    }

    private func startActivity(_ payload: ProgressPayload) async {
        await endAllActivities()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            statusText = "实时活动被系统设置关闭"
            return
        }

        // ActivityKit only starts an activity from a foreground app.
        NSApp.activate(ignoringOtherApps: true)
        let attributes = TranslationProgressAttributes(title: payload.title ?? "Hy-MT3 字幕翻译")
        let content = ActivityContent(state: payload.contentState(), staleDate: nil)
        do {
            current = try Activity.request(
                attributes: attributes,
                content: content,
                pushType: nil
            )
            statusText = "翻译中 \(payload.contentState().percent)%"
        } catch {
            current = nil
            statusText = "启动实时活动失败：\(error.localizedDescription)"
        }
    }

    private func updateActivity(_ payload: ProgressPayload) async {
        guard let activity = current ?? Activity<TranslationProgressAttributes>.activities.last else {
            await startActivity(payload)
            return
        }
        let state = payload.contentState()
        await activity.update(ActivityContent(state: state, staleDate: nil))
        current = activity
        statusText = state.isFinished ? "翻译完成" : "翻译中 \(state.percent)%"
    }

    func endActivity(_ payload: ProgressPayload? = nil) async {
        guard let activity = current ?? Activity<TranslationProgressAttributes>.activities.last else {
            current = nil
            statusText = "等待插件推送进度"
            return
        }
        let state = payload?.contentState() ?? TranslationProgressAttributes.ContentState(
            done: 0, total: 0, percent: 100, label: "已完成", isFinished: true
        )
        let finished = TranslationProgressAttributes.ContentState(
            done: state.done,
            total: state.total,
            percent: 100,
            etaSeconds: 0,
            label: state.label,
            isFinished: true
        )
        await activity.end(ActivityContent(state: finished, staleDate: nil), dismissalPolicy: .immediate)
        current = nil
        statusText = "翻译完成"
    }

    private func endAllActivities() async {
        for activity in Activity<TranslationProgressAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        current = nil
    }
}
