import AppKit
import SwiftUI

@main
struct HyMTProgressApp: App {
    @StateObject private var bridge = ProgressBridge()

    var body: some Scene {
        MenuBarExtra {
            VStack(alignment: .leading, spacing: 6) {
                Text("Hy-MT3 灵动岛进度").font(.headline)
                Text(bridge.statusText).font(.caption).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 8)

            Divider()
            Button(bridge.launchAtLogin ? "关闭开机启动" : "开机自动启动") {
                bridge.toggleLaunchAtLogin()
            }
            Button("结束当前进度") {
                Task { await bridge.endActivity() }
            }
            Divider()
            Button("退出") {
                NSApp.terminate(nil)
            }
        } label: {
            Image(systemName: "captions.bubble")
        }
        .menuBarExtraStyle(.window)
    }
}
