import CoreLocation
import Observation
import UIKit

/// The home and office circles. The owner stands at home (or at the office) and taps "Set to here"
/// in Settings → Places: the phone's position becomes the centre of a 150 m circle that iOS watches. When the phone
/// crosses one, iOS wakes the app (as its background rules allow; not promised after the owner force-quits it) and
/// the crossing goes to heya through FenceOutbox:
/// "entered home", "left the office", never a coordinate. iOS keeps the circles across launches and updates; the app
/// only has to be the location manager's delegate again when it starts (`activate`, from `HeyaApp.init`).
/// Watching circles in the background needs "Always" location; with "While Using" the circles are kept but
/// crossings only arrive while the app is open.
@MainActor
@Observable
final class PlaceFence: NSObject, CLLocationManagerDelegate {
    enum Kind: String, CaseIterable, Identifiable {
        case home, office
        var id: String { rawValue }
        var title: String { self == .home ? L.places.home : L.places.office }
    }

    static let shared = PlaceFence()
    static let radius: CLLocationDistance = 150

    private(set) var authorization: CLAuthorizationStatus = .notDetermined
    /// The circles iOS is watching, by kind.
    private(set) var watched: Set<Kind> = []
    /// The kind being set to the current position, until a fix comes or fails.
    private(set) var setting: Kind?
    private var problemText: DeferredText?
    var problem: String? { problemText?.value }

    @ObservationIgnored private var manager: CLLocationManager?

    /// Becomes the delegate, so crossings that woke the app are delivered. Safe to call more than once.
    func activate() {
        guard manager == nil else { return }
        let manager = CLLocationManager()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        self.manager = manager
        refresh()
    }

    func set(_ kind: Kind) {
        activate()
        guard let manager else { return }
        problemText = nil
        setting = kind
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()  // The fix follows once answered.
        case .denied, .restricted:
            setting = nil
            problemText = DeferredText(L.places.locationOff)
        default: manager.requestLocation()
        }
    }

    func clear(_ kind: Kind) {
        guard let manager else { return }
        for region in manager.monitoredRegions where region.identifier == kind.rawValue { manager.stopMonitoring(for: region) }
        justSet.remove(kind)
        refresh()
    }

    private func refresh() {
        guard let manager else { return }
        authorization = manager.authorizationStatus
        watched = Set(manager.monitoredRegions.compactMap { Kind(rawValue: $0.identifier) })
    }

    private func watch(_ kind: Kind, at center: CLLocationCoordinate2D) {
        guard let manager else { return }
        let region = CLCircularRegion(center: center, radius: Self.radius, identifier: kind.rawValue)
        region.notifyOnEntry = true
        region.notifyOnExit = true
        manager.startMonitoring(for: region)
        // Being there now counts as an entry; iOS answers with the state.
        justSet.insert(kind)
        manager.requestState(for: region)
        // Background crossings need "Always": iOS asks once, after "While Using" was given.
        if manager.authorizationStatus == .authorizedWhenInUse { manager.requestAlwaysAuthorization() }
        refresh()
    }

    private static func report(_ kind: Kind, entered: Bool) {
        FenceOutbox.add(FenceCrossing(kind: kind.rawValue, event: entered ? "enter" : "exit", at: Int64(Date().timeIntervalSince1970 * 1000)))
        // A few seconds of background time to send it; what does not get through goes with the next round.
        // When that time runs out first, the round stops and the crossing waits for the next one.
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "heya.fence") {
            FenceOutbox.cancel()
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        Task { @MainActor in
            // The round started with the chat (learnPlaces) is waited on as well.
            if let client = AppModel.shared.chat?.client { await FenceOutbox.flush(using: client)?.value }
            if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid }
        }
    }

    // MARK: CLLocationManagerDelegate (delivered on the main thread: the manager was made there)

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            refresh()
            guard setting != nil else { return }
            switch manager.authorizationStatus {
            case .authorizedWhenInUse, .authorizedAlways: manager.requestLocation()
            case .denied, .restricted:
                setting = nil
                problemText = DeferredText(L.places.locationOff)
            default: break
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated {
            guard let kind = setting, let fix = locations.last else { return }
            setting = nil
            if fix.horizontalAccuracy > 200 {
                problemText = DeferredText(L.places.inaccurate(Int(fix.horizontalAccuracy)))
                return
            }
            watch(kind, at: fix.coordinate)
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        MainActor.assumeIsolated {
            guard setting != nil else { return }
            setting = nil
            problemText = DeferredText(L.places.locationFailed)
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        MainActor.assumeIsolated { if let kind = Kind(rawValue: region.identifier) { Self.report(kind, entered: true) } }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        MainActor.assumeIsolated { if let kind = Kind(rawValue: region.identifier) { Self.report(kind, entered: false) } }
    }

    /// Only the answer to `requestState` right after a circle is set: inside counts as entering. Later crossings
    /// come through didEnter/didExit, so the state iOS sends along with them is not reported twice.
    nonisolated func locationManager(_ manager: CLLocationManager, didDetermineState state: CLRegionState, for region: CLRegion) {
        MainActor.assumeIsolated {
            // The first answer after setting is used up whatever it says; later ones come with crossings.
            guard let kind = Kind(rawValue: region.identifier), justSet.remove(kind) != nil, state == .inside else { return }
            Self.report(kind, entered: true)
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {
        MainActor.assumeIsolated {
            problemText = DeferredText(L.places.monitorFailed(error.localizedDescription))
            refresh()
        }
    }

    @ObservationIgnored private var justSet: Set<Kind> = []
}
