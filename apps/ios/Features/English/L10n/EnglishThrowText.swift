import Foundation

/// 扔东西's words, zh and en.
struct EnglishThrowWords {
    let items: [String: String]
    let one: [String: String]
    let many: (String, Int) -> String
    let hit: (String, String) -> String
    let away: (String, String) -> String
    /// The next sender in a summary, after `sep`.
    let also: (String, String) -> String
    let sep: String
    let and, back, pick, noAmmo, failed, closed, settings: String
    let ammo: (Int) -> String
    let sent: (String) -> String
    let throwAt: (String, String) -> String

    static var t: EnglishThrowWords { LanguageStore.shared.effective == .en ? en : zh }

    private static let zhItems = ["egg": "鸡蛋", "leaf": "菜叶", "tomato": "番茄", "flower": "花"]
    private static let zhUnits = ["egg": "个", "leaf": "片", "tomato": "个", "flower": "朵"]
    static let zh = EnglishThrowWords(
        items: zhItems,
        one: ["egg": "一个鸡蛋", "leaf": "一片菜叶", "tomato": "一个番茄", "flower": "一朵花"],
        many: { item, n in "\(n) \(zhUnits[item] ?? "个")\(zhItems[item] ?? item)" },
        hit: { name, item in "\(name) 扔了你\(item)" },
        away: { name, items in "你不在时 \(name) 扔了你 \(items)" },
        also: { name, items in "\(name) 扔了你 \(items)" }, sep: "；",
        and: "、", back: "扔回去", pick: "扔什么", noAmmo: "每打对一题攒一个", failed: "没扔出去，再试一次",
        closed: "对方现在不收", settings: "别人扔东西给我",
        ammo: { "还能扔 \($0) 个" }, sent: { "砸中 \($0) 了" }, throwAt: { item, name in "把\(item)扔给 \(name)" })

    private static let enOne = ["egg": "an egg", "leaf": "a leaf", "tomato": "a tomato", "flower": "a flower"]
    private static let enMany = ["egg": "eggs", "leaf": "leaves", "tomato": "tomatoes", "flower": "flowers"]
    static let en = EnglishThrowWords(
        items: ["egg": "egg", "leaf": "leaf", "tomato": "tomato", "flower": "flower"],
        one: enOne,
        many: { item, n in n == 1 ? (enOne[item] ?? item) : "\(n) \(enMany[item] ?? item)" },
        hit: { name, item in "\(name) threw \(item) at you" },
        away: { name, items in "While you were away, \(name) threw \(items)" },
        also: { name, items in "\(name) threw \(items)" }, sep: "; ",
        and: ", ", back: "Throw back", pick: "What to throw", noAmmo: "Each one typed right earns one",
        failed: "Didn't go through, try again", closed: "They aren't taking throws now",
        settings: "Let others throw things at me",
        ammo: { "\($0) left to throw" }, sent: { "Hit \($0)!" }, throwAt: { item, name in "Throw \(item) at \(name)" })
}
