import CoreLocation
import SwiftUI

/// Settings → Places: set home and the office to where the phone is now. heya then hears when the
/// phone comes or goes, even with the app closed; only "entered" or "left" is sent, never the position.
struct PlacesView: View {
    @State private var fence = PlaceFence.shared
    @Environment(\.openURL) private var openURL

    var body: some View {
        List {
            Section {
                ForEach(PlaceFence.Kind.allCases) { kind in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: kind.title).foregroundStyle(Palette.ink)
                            Text(verbatim: fence.watched.contains(kind) ? L.places.configured : L.places.notSet)
                                .font(.geist(13)).foregroundStyle(Palette.ink2)
                        }
                        Spacer(minLength: 8)
                        if fence.setting == kind {
                            ProgressView()
                        } else {
                            Button(fence.watched.contains(kind) ? L.places.resetHere : L.places.setHere) { fence.set(kind) }
                                .buttonStyle(PressStyle())
                                .foregroundStyle(Palette.accentInk)
                                .disabled(fence.setting != nil)
                        }
                    }
                    .frame(minHeight: 44)
                    .swipeActions {
                        if fence.watched.contains(kind) { Button(L.places.clear, role: .destructive) { fence.clear(kind) } }
                    }
                }
            } footer: {
                Text(L.places.footer)
            }
            .listRowBackground(Palette.card)

            if let note = permissionNote {
                Section {
                    Button(L.places.openSettings) {
                        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                    }
                    .foregroundStyle(Palette.accentInk)
                } footer: { Text(verbatim: note) }
                .listRowBackground(Palette.card)
            }
            if let problem = fence.problem {
                Section { Text(verbatim: problem).foregroundStyle(Palette.ink2) }
                    .listRowBackground(Palette.card)
            }
        }
        .font(.geist(16))
        .foregroundStyle(Palette.ink)
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(L.places.title)
        .onAppear { fence.activate() }
    }

    /// Why crossings would not arrive with the app closed, when that is so.
    private var permissionNote: String? {
        guard !fence.watched.isEmpty else { return nil }
        switch fence.authorization {
        case .authorizedAlways: return nil
        case .authorizedWhenInUse: return L.places.whileUsing
        default: return L.places.permissionOff
        }
    }

    static var word: String {
        let set = PlaceFence.Kind.allCases.filter { PlaceFence.shared.watched.contains($0) }
        return set.isEmpty ? L.seats.off : set.map(\.title).joined(separator: " · ")
    }
}
