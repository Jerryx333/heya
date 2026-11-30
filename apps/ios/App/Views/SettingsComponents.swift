import SwiftUI

struct SettingsSummary: View {
    let title: String
    let subtitle: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.geist(16))
            // Two lines: English runs longer than Chinese ("ChatGPT subscription · This week · 42% used"), and one
            // line cut it short at 390 wide.
            Text(subtitle).font(.geist(13)).foregroundStyle(Palette.ink2).lineLimit(2).fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct SettingsBadge: View {
    let text: String
    var body: some View {
        Text(text).font(.geist(11)).foregroundStyle(Palette.ink2)
            .padding(.horizontal, 6).padding(.vertical, 3)
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Palette.ink2.opacity(0.4), lineWidth: 0.5))
            .fixedSize()
    }
}

struct SettingsFooter: View {
    let text: String
    var body: some View { Text(text).font(.geist(13)).foregroundStyle(Palette.ink2) }
}
