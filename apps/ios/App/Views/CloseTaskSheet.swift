import SwiftUI

/// Asks before closing a task: what closes, what stays, and two plain buttons.
struct CloseTaskSheet: View {
    let title: String
    let close: () -> Void
    let cancel: () -> Void
    @State private var height: CGFloat = 320

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Image(systemName: "archivebox").font(.geist(18)).foregroundStyle(Palette.danger)
                    .frame(width: 40, height: 40).background(Palette.danger.opacity(0.1), in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(L.task.confirmClose).font(.geist(19, .semibold)).foregroundStyle(Palette.inkStrong)
                    Text(verbatim: title).font(.geist(14)).foregroundStyle(Palette.ink2).lineLimit(2)
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                fact("stop.circle", L.task.closeSessionNote)
                fact("tray.full", L.task.closeRecordNote)
            }
            VStack(spacing: 10) {
                Button(role: .destructive, action: close) {
                    Text(L.task.closeTask).font(.geist(16, .semibold)).foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Palette.danger, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                }
                .buttonStyle(PressStyle())
                Button(action: cancel) {
                    Text(L.common.cancel).font(.geist(16, .medium)).foregroundStyle(Palette.ink)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                }
                .buttonStyle(PressStyle())
            }
            .padding(.top, 4)
        }
        .padding(.horizontal, 20).padding(.top, 24).padding(.bottom, 12)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
        .panelGround()
    }

    private func fact(_ icon: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icon).font(.geist(13)).foregroundStyle(Palette.ink2).frame(width: 18).accessibilityHidden(true)
            Text(verbatim: text).font(.geist(14.5)).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
        }
    }
}
