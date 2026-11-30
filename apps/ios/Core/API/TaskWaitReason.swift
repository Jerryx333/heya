import Foundation

struct TaskWaitReason: Equatable, Decodable {
    enum Kind: String, Decodable {
        case approval, question, `do`, auth, error, stuck, external
    }

    let kind: Kind
    let machineName: String?
    let stale: Bool

    private enum CodingKeys: String, CodingKey { case kind, machineName, stale }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        kind = try fields.decode(Kind.self, forKey: .kind)
        machineName = try fields.decodeIfPresent(String.self, forKey: .machineName)
        stale = try fields.decodeIfPresent(Bool.self, forKey: .stale) ?? false
        if kind == .auth, machineName?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
            throw DecodingError.dataCorruptedError(forKey: .machineName, in: fields, debugDescription: "Missing execution machine")
        }
    }
}
