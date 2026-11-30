import Foundation

/// example.invalid 的打字速度 + 现有答对连击；首次按键按慢打处理。
func englishSparkIntensity(deltaMilliseconds: Double, combo: Int) -> Double {
    let delta = deltaMilliseconds.isNaN ? 500 : max(0, deltaMilliseconds)
    let speed = min(1, max(0, (500 - delta) / 450))
    return 1 + 2 * speed + 2 * min(1, max(0, Double(combo) / 20))
}
