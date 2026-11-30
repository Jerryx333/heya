import Foundation

/// Store the category and protocol code, then render when the page reads it.
enum EnglishFailure: Equatable {
    case badResponse, serviceDown, serviceTimeout, notSetup, unreachable, unknown
    case mac(String)

    init(_ error: Error) {
        let status = FeatureContext.status(error)
        let code = FeatureContext.failureCode(error)
        if error is DecodingError { self = .badResponse }
        else if status == 502, code == "plugin-down" { self = .serviceDown }
        else if status == 504, code == "plugin-timeout" { self = .serviceTimeout }
        else if status == 404 { self = .notSetup }
        else if let status { self = .mac(code ?? String(status)) }
        else if code == "transport" { self = .unreachable }
        else { self = .unknown }
    }

    var message: String {
        switch self {
        case .badResponse: return ET.t.badResponse
        case .serviceDown: return ET.t.serviceDown
        case .serviceTimeout: return ET.t.serviceTimeout
        case .notSetup: return ET.t.notSetup
        case .unreachable: return ET.t.unreachable
        case .unknown: return ET.t.unknownError
        case let .mac(code): return ET.t.macError(code)
        }
    }
}
