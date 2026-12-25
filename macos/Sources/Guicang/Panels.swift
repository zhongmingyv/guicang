import SwiftUI
import AppKit

@MainActor
struct PreferencesPanel: View {
    @ObservedObject var model: Desktop
    @State private var selection: String?
    @State private var confirmScan = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text("设置").font(.title2.bold())
                Spacer()
                Button("完成") { dismiss() }.keyboardShortcut(.defaultAction)
            }
            Toggle("登录 Mac 后启动归仓", isOn: Binding(get: { model.login }, set: { model.setLogin($0) }))
            Toggle("启动后自动采集收藏", isOn: Binding(get: { model.prefs.AutoCollectFavorites }, set: { enabled in
                model.change { $0.AutoCollectFavorites = enabled }
            }))
            Divider()
            HStack {
                Toggle("自动识别新归档图片（OCR）", isOn: Binding(get: { model.prefs.AutoOcr }, set: { enabled in
                    if model.change({ $0.AutoOcr = enabled }) { model.ocr(enabled ? "enable" : "disable") }
                }))
                Spacer()
                Button(model.scanning ? "停止补识别" : "补识别历史图片…") {
                    if model.scanning { model.ocr("cancel") } else { confirmScan = true }
                }.disabled(!model.hasVault && !model.scanning)
            }
            Text("由本机识别图片，将文字追加到对应的 Markdown 笔记。已识别的图片会跳过。")
                .font(.callout).foregroundColor(.secondary)
            Divider()
            Text("搜索访问").font(.headline)
            Text("机器人可以查询当前库的 Markdown 笔记。以下文件夹及其子目录不会被搜索或补识别。")
                .font(.callout).foregroundColor(.secondary)
            List(model.prefs.protected, id: \.self, selection: $selection) { folder in
                Label(folder, systemImage: "lock.fill").tag(folder)
            }.frame(height: 116).overlay {
                if model.prefs.protected.isEmpty { Text("尚未保护任何文件夹").foregroundColor(.secondary) }
            }
            HStack {
                Button("加入保护列表…") { model.pickFolder(protect: true) }.disabled(!model.hasVault)
                Button("移除所选保护") {
                    guard let folder = selection else { return }
                    if model.change({ prefs in
                        let vault = prefs.Vault
                        prefs.ClawBotSearch[vault]?.ProtectedFolders.removeAll { $0 == folder }
                    }) { selection = nil }
                }.disabled(selection == nil)
                Spacer()
                Link("打开官网", destination: URL(string: "https://www.echoshorts.win")!)
            }
            Text(model.status).font(.callout).foregroundColor(.secondary).lineLimit(3)
        }
        .padding(24).frame(width: 540)
        .alert("补识别历史图片？", isPresented: $confirmScan) {
            Button("取消", role: .cancel) {}
            Button("开始补识别") { model.ocr("history") }
        } message: {
            Text("将检查当前库的归仓图片并把文字写入原笔记。受保护的文件夹会跳过。停止后已写入的文字会保留。")
        }
    }
}

@MainActor
struct PairPanel: View {
    @ObservedObject var model: Desktop
    let bot: Entry
    @Environment(\.dismiss) private var dismiss
    @State private var appID = ""
    @State private var secret = ""
    @State private var robot = ""
    @State private var pin = ""
    @State private var confirmRemoval = false

    private var paired: Bool { model.bound.contains(bot.id) }
    private var isClaw: Bool { bot.id == "clawbot" }
    private var active: Bool { model.pairing == bot.id }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                BrandIcon(key: bot.id, size: 32)
                Text(bot.name).font(.title2.bold())
                Spacer()
                Text(model.online[bot.id] ?? "未绑定").foregroundColor(.secondary)
            }
            if paired {
                HStack {
                    Button("重新连接") { model.restore(bot.id) }
                    Button("解除绑定…", role: .destructive) { confirmRemoval = true }
                }
            } else if !model.hasVault {
                Text("请先选择笔记库，并在设置里保护私人文件夹。")
                Button("选择笔记库…") { model.pickFolder() }
            } else {
                Text("仅接受配对账号的私聊。配对后可查询当前库中未受保护的笔记。")
                    .foregroundColor(.secondary)
                if isClaw {
                    if let qr = model.qr {
                        Image(nsImage: qr).interpolation(.none).resizable().scaledToFit()
                            .frame(width: 210, height: 210).frame(maxWidth: .infinity)
                    }
                    if model.needsPIN {
                        HStack {
                            SecureField("微信验证码", text: $pin)
                            Button("确认") { model.sendPIN(pin); pin = "" }.disabled(pin.isEmpty)
                        }
                    }
                } else if active {
                    HStack {
                        Text(model.pairCommand).font(.title3.monospaced()).textSelection(.enabled)
                        Spacer()
                        Button("复制配对指令") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(model.pairCommand, forType: .string)
                        }
                    }
                } else {
                    TextField(bot.id == "dingtalk" ? "Client ID" : bot.id == "wecom" ? "Bot ID" : "App ID", text: $appID)
                    SecureField(bot.id == "dingtalk" ? "Client Secret" : bot.id == "wecom" ? "Secret" : "App Secret", text: $secret)
                    if bot.id == "dingtalk" { TextField("RobotCode（选填）", text: $robot) }
                }
            }
            Text(model.status).font(.callout).foregroundColor(.secondary).lineLimit(4)
            Divider()
            HStack {
                Button("如何绑定") {
                    NSWorkspace.shared.open(model.paths.runtime.appendingPathComponent("help/" + bot.id + ".html"))
                }
                Button(paired ? "完成" : "取消") { model.cancelPair(); dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                if !paired && !active && model.hasVault {
                    Button(isClaw ? "获取微信二维码" : "连接并生成配对码") {
                        model.pair(bot, appID: appID, secret: secret, robot: robot)
                        secret = ""
                    }.buttonStyle(.borderedProminent)
                        .disabled(!isClaw && (appID.isEmpty || secret.isEmpty))
                }
            }
        }.padding(24).frame(width: 460)
        .alert("解除本机绑定？", isPresented: $confirmRemoval) {
            Button("取消", role: .cancel) {}
            Button("解除绑定", role: .destructive) { model.unbind(bot.id); dismiss() }
        } message: { Text("归仓将停止接收这个机器人的消息，已归档的笔记会保留。") }
    }
}
