import SwiftUI

struct EnglishStoreSheet: View {
    @Bindable var store: EnglishStore
    @Environment(\.dismiss) private var dismiss
    private var disabled: Bool { store.loading || store.busy != nil || store.needsCatalog }
    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if store.loading { ProgressView().accessibilityLabel(ET.t.storeBusy) }
                    if store.unavailable {
                        Text(ET.t.storeUnavailable).foregroundStyle(Palette.ink2)
                        Button(ET.t.retry) { Task { await store.refresh() } }
                            .buttonStyle(OutlineButtonStyle()).disabled(store.loading || store.busy != nil)
                    } else if !store.loading && store.courses.isEmpty {
                        Text(ET.t.storeNone).foregroundStyle(Palette.ink2)
                    }
                    ForEach(store.courses) { course in
                        VStack(alignment: .leading, spacing: 10) {
                            Text(course.title).font(.geist(17, .semibold)).foregroundStyle(Palette.inkStrong)
                            Text(course.description).foregroundStyle(Palette.ink2)
                            Text(ET.t.storeInfo(course.lessons, course.sentences, course.size)).font(.geist(13)).foregroundStyle(Palette.ink2)
                            if store.busy == course.id {
                                ProgressView(ET.t.storeBusy).tint(Palette.inkStrong)
                            } else if store.failedID == course.id {
                                Text(ET.t.storeFailed).foregroundStyle(Palette.danger)
                                Button(ET.t.retry) { Task { await store.retry() } }
                                    .buttonStyle(OutlineButtonStyle()).disabled(store.loading || store.busy != nil)
                            } else {
                                Button(course.label) {
                                    if course.action == .remove { store.removal = course }
                                    else { Task { await store.change(course.id) } }
                                }
                                .buttonStyle(OutlineButtonStyle()).disabled(disabled)
                                if course.update && course.installed > 0 {
                                    Button(ET.t.storeRemove) { store.removal = course }
                                        .buttonStyle(OutlineButtonStyle()).disabled(disabled)
                                }
                            }
                        }
                        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius))
                    }
                }.padding(16)
            }
            .font(.geist(15)).background(Palette.ground)
            .navigationTitle(ET.t.storeTitle).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(ET.t.close) { dismiss() } } }
            .confirmationDialog(ET.t.storeConfirm, isPresented: Binding(get: { store.removal != nil }, set: { if !$0 { store.removal = nil } }), titleVisibility: .visible) {
                Button(ET.t.storeRemove, role: .destructive) {
                    Task { await store.confirmRemoval() }
                }
                Button(ET.t.storeCancel, role: .cancel) { store.removal = nil }
            }
        }
        .task { await store.refresh() }
    }
}
