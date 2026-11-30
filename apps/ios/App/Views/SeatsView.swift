import SwiftUI

struct SeatCostBadge: View {
    let seat: Seat
    var body: some View {
        Text(seat.cost == "free" ? L.api.free : L.seats.paid)
            .font(.geist(11)).foregroundStyle(Palette.ink2)
            .padding(.horizontal, 6).padding(.vertical, 3)
            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).stroke(Palette.line, lineWidth: 1))
    }
}

struct MainSeatSheet: View {
    let chat: ChatModel
    var title: String? = nil
    @State private var selected = ""
    @State private var effort: String?
    @Environment(\.dismiss) private var dismiss
    private var model: SeatsModel { chat.seats }
    var mainSeats: [Seat] { model.seats.filter(\.canMain) }
    var otherSeats: [Seat] { model.seats.filter { !$0.canMain } }
    private var changingSeat: Bool { selected != model.main?.seat }
    private var selectedSeat: Seat? { model.seats.first { $0.name == selected } }
    private var canSubmit: Bool {
        selectedSeat?.canMain == true && (changingSeat || (effort != nil && effort != model.main?.effort))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if let message = model.message { Text(message).foregroundStyle(Palette.danger) }
                    VStack(spacing: 0) {
                        ForEach(mainSeats) { seat in seatRow(seat) }
                        ForEach(otherSeats) { seat in seatRow(seat) }
                    }.cardStyle()
                    Text(L.seats.effort).font(.geist(15, .medium))
                    HStack(spacing: 7) {
                        ForEach(SeatEffort.values, id: \.self) { value in
                            Button(SeatEffort.label(value)) { effort = value }
                                .font(.geist(14)).padding(.vertical, 9).frame(maxWidth: .infinity)
                                .foregroundStyle(effort == value && !changingSeat ? Palette.onAccent : Palette.ink2)
                                .background(effort == value && !changingSeat ? Palette.accentSoft : Palette.card, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).stroke(Palette.line, lineWidth: 1))
                        }
                    }.disabled(changingSeat).opacity(changingSeat ? 0.45 : 1)
                    if changingSeat {
                        Text(L.seats.effortAfterSwitch).font(.geist(13)).foregroundStyle(Palette.ink2)
                    }
                    Button(changingSeat ? L.seats.switchAI(selectedSeat?.label ?? L.seats.thisAI) : L.seats.switchEffort(SeatEffort.label(effort))) {
                        if model.selectMain(seat: selected, effort: effort, chat: chat) { dismiss() }
                    }.buttonStyle(PrimaryButtonStyle(enabled: canSubmit)).disabled(!canSubmit)
                    Text(changingSeat ? L.seats.newSession : L.seats.keepSession)
                        .font(.geist(13)).foregroundStyle(Palette.ink2).frame(maxWidth: .infinity)
                }.padding(20)
            }
            .background(Palette.ground).foregroundStyle(Palette.ink).font(.geist(16))
            .navigationTitle(title ?? L.seats.mainAI).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L.common.cancel) { dismiss() } } }
            .task {
                await model.load()
                selected = model.main?.seat ?? ""
                effort = model.main?.effort
                await model.loadLocalStatus()
            }
        }
    }

    private func seatRow(_ seat: Seat) -> some View {
        Button { selected = seat.name } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack { Text(seat.label); SeatCostBadge(seat: seat) }
                    if let name = seat.model { Text(name).font(.geist(12)).foregroundStyle(Palette.ink2) }
                    if !seat.canMain {
                        Text(seat.adapter == "aiw" ? L.seats.tasksOnly : L.seats.noPrivate).font(.geist(12)).foregroundStyle(Palette.ink2)
                    }
                    if seat.local {
                        HStack(spacing: 5) {
                            if model.localStates[seat.name] == "loaded" { Circle().fill(Palette.online).frame(width: 6, height: 6) }
                            Text(localLabel(model.localStates[seat.name])).font(.geist(12)).foregroundStyle(Palette.ink2)
                        }
                    }
                }
                Spacer()
                if selected == seat.name { Image(systemName: "checkmark").foregroundStyle(Palette.onAccent) }
                if model.main?.seat == seat.name { Text(L.seats.current).font(.geist(11)).foregroundStyle(Palette.ink2) }
            }.padding(14).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(PressStyle()).disabled(!seat.canMain).opacity(seat.canMain ? 1 : 0.45)
    }

    private func localLabel(_ state: String?) -> String {
        switch state { case "loaded": return L.seats.loaded; case "not-loaded": return L.seats.notLoaded; case "unreachable": return L.seats.unreachable; default: return L.seats.checking }
    }
}
