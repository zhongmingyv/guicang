import Foundation

struct Entry: Identifiable, Equatable {
    let id: String
    let name: String
    init(_ id: String, _ name: String) { self.id = id; self.name = name }
}

let platforms = [
    Entry("xhs", "小红书"), Entry("douyin", "抖音"), Entry("bilibili", "哔哩哔哩"),
    Entry("wechat", "微信文件传输助手"), Entry("zhihu", "知乎"), Entry("csdn", "CSDN"),
    Entry("tieba", "百度贴吧"), Entry("toutiao", "今日头条"), Entry("yuque", "语雀"),
    Entry("yinxiang", "印象笔记"), Entry("youdao", "有道云笔记"), Entry("notion", "Notion"),
    Entry("siyuan", "思源笔记"), Entry("qzone", "QQ 空间"), Entry("weibo", "微博"),
    Entry("bookmarks", "浏览器书签")
]

let channels = [
    Entry("clawbot", "ClawBot"), Entry("feishu", "飞书"), Entry("dingtalk", "钉钉"),
    Entry("qqbot", "QQ"), Entry("wecom", "企业微信")
]

let browsers = [
    Entry("chrome", "Chrome for Testing"), Entry("edge", "Microsoft Edge"),
    Entry("firefox", "Firefox"), Entry("qq", "QQ 浏览器")
]

struct Credentials: Codable {
    let appId: String
    let appSecret: String
    let robotCode: String
    var userId: String?
}

enum Panel: Identifiable {
    case settings
    case bot(Entry)
    var id: String {
        switch self {
        case .settings: return "settings"
        case .bot(let item): return item.id
        }
    }
}
