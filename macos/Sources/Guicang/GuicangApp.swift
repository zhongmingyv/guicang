import AppKit
import SwiftUI
import Darwin

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    lazy var desktop = Desktop()
    lazy var updater = AppUpdater()

    func applicationDidFinishLaunching(_ notification: Notification) {
        desktop.start()
        updater.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationWillTerminate(_ notification: Notification) { desktop.workers.shutdown() }
}

@main
@MainActor
struct GuicangApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.openWindow) private var openWindow

    init() {
        umask(0o077)
        signal(SIGPIPE, SIG_IGN)
    }

    var body: some Scene {
        Window("归仓", id: "main") {
            Home(model: delegate.desktop, updater: delegate.updater)
                .frame(minWidth: 770, minHeight: 655)
        }
        .defaultSize(width: 820, height: 710)
        .commands {
            CommandGroup(after: .appInfo) {
                Button("检查更新…") {
                    show()
                    delegate.updater.check()
                }
            }
            CommandGroup(replacing: .appSettings) {
                Button("设置…") {
                    show()
                    delegate.desktop.panel = .settings
                }.keyboardShortcut(",", modifiers: .command)
            }
        }
        MenuBarExtra("归仓", systemImage: "archivebox") {
            Button("显示归仓") { show() }
            Button("打开笔记库") {
                let desktop = delegate.desktop
                if desktop.hasVault { NSWorkspace.shared.open(URL(fileURLWithPath: desktop.prefs.Vault)) }
                else { show() }
            }
            Button("检查更新…") {
                show()
                delegate.updater.check()
            }
            Divider()
            Button("退出归仓") { NSApp.terminate(nil) }.keyboardShortcut("q")
        }
    }

    private func show() {
        openWindow(id: "main")
        NSApp.activate(ignoringOtherApps: true)
    }
}

struct BrandIcon: View {
    let key: String
    var size: CGFloat = 22

    var body: some View {
        Group {
            if let url = Bundle.main.resourceURL?.appendingPathComponent("runtime/logos/" + key + ".png"),
               let icon = NSImage(contentsOf: url) {
                Image(nsImage: icon).resizable().scaledToFit()
            } else {
                Image(systemName: "archivebox").resizable().scaledToFit()
            }
        }.frame(width: size, height: size)
    }
}

private struct TileStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 11)
            .frame(maxWidth: .infinity, minHeight: 43, alignment: .leading)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).stroke(Color.primary.opacity(0.09)))
            .opacity(configuration.isPressed ? 0.55 : 1)
            .contentShape(Rectangle())
    }
}

@MainActor
struct Home: View {
    @ObservedObject var model: Desktop
    @ObservedObject var updater: AppUpdater

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    HStack(spacing: 12) {
                        Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 52, height: 52)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("归仓").font(.title.bold())
                            Text("收藏保存在本机，已绑定的机器人可私聊保存和查询笔记。")
                                .foregroundColor(.secondary)
                        }
                        Spacer()
                        Button { model.panel = .settings } label: { Label("设置", systemImage: "gearshape") }
                    }
                    vaultCard
                    VStack(alignment: .leading, spacing: 10) {
                        Text("绑定机器人").font(.headline)
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 9), count: 5), spacing: 9) {
                            ForEach(channels) { bot in
                                Button { model.panel = .bot(bot) } label: {
                                    HStack(spacing: 9) {
                                        BrandIcon(key: bot.id)
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(bot.name).fontWeight(.medium)
                                            Text(model.online[bot.id] ?? "未绑定").font(.caption)
                                                .foregroundColor(model.online[bot.id] == "已连接" ? Color.green : Color.secondary)
                                        }
                                    }
                                }.buttonStyle(TileStyle())
                            }
                        }
                    }
                    platformsCard
                }
                .padding(.horizontal, 26).padding(.vertical, 20)
                .disabled(!model.ready)
            }
            Divider()
            HStack(spacing: 9) {
                if model.scanning { ProgressView().controlSize(.small) }
                else { Image(systemName: "info.circle").foregroundColor(.secondary) }
                Text(model.status).font(.callout).lineLimit(2).textSelection(.enabled)
                Spacer()
                if updater.available != nil && !updater.working {
                    Button(updater.message) { updater.install() }.buttonStyle(.borderedProminent)
                } else if !updater.message.isEmpty {
                    Text(updater.message).font(.caption).foregroundColor(.secondary).lineLimit(1)
                }
                Button("对话记录") { model.showLog() }.buttonStyle(.link)
            }.padding(.horizontal, 24).frame(minHeight: 46)
        }
        .tint(Color(red: 0.39, green: 0.32, blue: 0.82))
        .sheet(item: $model.panel, onDismiss: { model.cancelPair() }) { sheet in
            switch sheet {
            case .settings: PreferencesPanel(model: model)
            case .bot(let bot): PairPanel(model: model, bot: bot)
            }
        }
    }

    private var vaultCard: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 10) {
                Image(systemName: "folder.fill").foregroundColor(.accentColor)
                Text("笔记库").font(.headline)
                Text(model.prefs.Vault.isEmpty ? "尚未选择" : model.prefs.Vault)
                    .lineLimit(1).truncationMode(.middle).foregroundColor(.secondary)
                    .help(model.prefs.Vault)
                Spacer()
                Button("选择…") { model.pickFolder() }.disabled(model.scanning)
                Button("打开笔记库") {
                    NSWorkspace.shared.open(URL(fileURLWithPath: model.prefs.Vault))
                }.buttonStyle(.borderedProminent).disabled(!model.hasVault)
            }
            Divider()
            HStack {
                Text("最近归档").font(.callout).foregroundColor(.secondary)
                Text(model.recent.isEmpty ? "等待归档" : model.recent).lineLimit(1).truncationMode(.middle)
                Spacer()
                if let file = model.recentFile {
                    Button("在访达中显示") { NSWorkspace.shared.activateFileViewerSelecting([file]) }
                        .buttonStyle(.link)
                }
            }
        }.padding(16).background(Color.accentColor.opacity(0.075), in: RoundedRectangle(cornerRadius: 12))
    }

    private var platformsCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("打开平台").font(.headline)
                Spacer()
                Picker("浏览器", selection: Binding(get: { model.prefs.Browser }, set: { choice in
                    model.change { $0.Browser = choice }
                })) {
                    ForEach(browsers) { item in Text(item.name).tag(item.id) }
                }.fixedSize()
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 9), count: 4), spacing: 9) {
                ForEach(platforms) { entry in
                    Button { model.openPlatform(entry.id) } label: {
                        HStack(spacing: 10) {
                            BrandIcon(key: entry.id)
                            Text(entry.name).lineLimit(1)
                        }
                    }.buttonStyle(TileStyle())
                }
            }
        }
    }
}
