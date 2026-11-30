import Foundation

struct EnglishStages: Codable, Equatable {
    var word = true
    var phrase = true
    var sentence = true
    var valid: Self { word || phrase || sentence ? self : Self(word: false, phrase: false, sentence: true) }
}

struct EnglishLessonOptions: Codable, Equatable {
    var size = "5"
    var custom = "5"
    var stages = EnglishStages()
    private static let key = "english.lessonOptions.v1"
    init() {
        if let data = UserDefaults.standard.data(forKey: Self.key),
           let saved = try? JSONDecoder().decode(Self.self, from: data) { self = saved }
    }
    func save() {
        if let data = try? JSONEncoder().encode(self) { UserDefaults.standard.set(data, forKey: Self.key) }
    }
    func limit(count: Int) -> Int? {
        switch size {
        case "all": return 0
        case "custom": guard let n = Int(custom), n >= 1, n <= count else { return nil }; return n
        case "10": return 10
        case "20": return 20
        default: return 5
        }
    }
}

struct EnglishPack: Decodable, Equatable, Identifiable {
    let id: String
    let title: String
    let count: Int
    var position: Int = 0
    var studied: Int = 0
    init(id: String, title: String, count: Int, position: Int = 0, studied: Int = 0) {
        self.id = id; self.title = title; self.count = count; self.position = position; self.studied = studied
    }
    enum CodingKeys: String, CodingKey { case id, title, count, position, studied }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        count = try c.decode(Int.self, forKey: .count)
        position = try c.decodeIfPresent(Int.self, forKey: .position) ?? 0
        studied = try c.decodeIfPresent(Int.self, forKey: .studied) ?? 0
    }
}
struct EnglishLesson: Decodable, Equatable, Identifiable {
    let pack: String
    let lesson: Int
    let title: String
    let count: Int
    let position: Int
    let studied: Int
    var id: String { pack }
    var asPack: EnglishPack { EnglishPack(id: pack, title: title, count: count, position: position, studied: studied) }
    var label: String { ET.t.lessonInfo(lesson, count > 0 ? position * 100 / count : 0, studied) }
}
struct EnglishCourse: Decodable, Equatable, Identifiable {
    let id: String
    let title: String
    var lessons: [EnglishLesson]
}
struct EnglishCatalog: Decodable {
    let courses: [EnglishCourse]
    let packs: [EnglishPack]
    let current: String?
    enum CodingKeys: String, CodingKey { case courses, packs, current }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        courses = try c.decodeIfPresent([EnglishCourse].self, forKey: .courses) ?? []
        packs = try c.decode([EnglishPack].self, forKey: .packs)
        current = try c.decodeIfPresent(String.self, forKey: .current)
    }
}
