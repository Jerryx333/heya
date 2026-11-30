import SwiftUI
import CoreText

func englishSparkLine(_ rects: [Int: CGRect], slot: Int) -> CGRect? {
    guard var line = rects[slot] else { return nil }
    for rect in rects.values where rect.width > 0 && abs(rect.minY-line.minY) < 4 { line = line.union(rect) }
    return line
}

private func shockColor(_ rgb: UInt32) -> Color {
    Color(red: Double((rgb >> 16)&255)/255, green: Double((rgb >> 8)&255)/255, blue: Double(rgb&255)/255)
}

// 用原生字体轮廓，低透明填充和描边各自保留；仅残影旋转，正文不变色。
func englishDrawGhost(_ p: EnglishSparkParticle, state: EnglishSparkParticle.State,
                      x: Double, y: Double, context: GraphicsContext) {
    let font = CTFontCreateWithName("Geist-Regular" as CFString, state.radius, nil)
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: p.glyph, attributes: [.font: font]))
    var bit = context
    bit.translateBy(x: x-state.radius*0.3, y: y)
    bit.rotate(by: .radians(state.angle)); bit.scaleBy(x: 1, y: -1)
    for run in CTLineGetGlyphRuns(line) as! [CTRun] {
        let count = CTRunGetGlyphCount(run)
        var glyphs = [CGGlyph](repeating: 0, count: count), positions = [CGPoint](repeating: .zero, count: count)
        CTRunGetGlyphs(run, CFRange(location: 0, length: 0), &glyphs)
        CTRunGetPositions(run, CFRange(location: 0, length: 0), &positions)
        let runFont = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
        for i in 0..<count {
            var transform = CGAffineTransform(translationX: positions[i].x, y: positions[i].y)
            guard let outline = CTFontCreatePathForGlyph(runFont, glyphs[i], &transform) else { continue }
            let path = Path(outline), color = shockColor(p.color)
            var glow = bit; glow.opacity = state.life*0.18
            glow.addFilter(.shadow(color: color, radius: 14*state.life))
            glow.fill(path, with: .color(color))
            bit.opacity = state.life*0.92; bit.stroke(path, with: .color(color), lineWidth: 1.35)
        }
    }
}

func englishDrawHeat(_ p: EnglishSparkParticle, origin: CGPoint, age: Double, time: Double, context: GraphicsContext) {
    let life = p.at(seconds: age).life, heat = p.heat*life, impact = p.tilt*pow(0.02,age)
    guard heat >= 0.01 || impact >= 0.01 else { return }
    let left = origin.x+p.line.minX, top = origin.y+p.line.minY, width = p.line.width
    let shimmer = shockColor(englishHeatColor(heat*0.62))
    func stroke(_ path: Path, _ color: Color, _ width: Double, _ alpha: Double) {
        var bit = context; bit.opacity = alpha*life
        bit.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: width, lineCap: .round))
    }
    for band in 0..<2 {
        let b = Double(band), base = top-2-b*4+sin(time*2.2+b*1.7)*1.4
        var path = Path()
        for x in stride(from:left-4, through:left+width+4, by:5) {
            let y = base+sin((x-left)*0.038+time*(2.6+b)+b*1.4)*1.1
            if x == left-4 { path.move(to:CGPoint(x:x,y:y)) } else { path.addLine(to:CGPoint(x:x,y:y)) }
        }
        stroke(path,shimmer,1.1+heat*0.3,(0.2+heat*0.26)*(1-b*0.16))
    }
    let wisps = max(4,min(10,Int((width/70).rounded())))
    for index in 0..<wisps {
        let phase = time*(1.7+heat*1.4)+Double(index)*1.9
        let x = left+(Double(index)+0.5)*width/Double(wisps)+sin(phase*0.7)*3
        let height = (7+heat*21+impact*10)*(0.38+0.62*abs(sin(phase*1.2)))*p.power
        var path = Path(); path.move(to:CGPoint(x:x,y:top))
        path.addCurve(to:CGPoint(x:x+sin(phase*1.7)*5,y:top-height),
                      control1:CGPoint(x:x+sin(phase)*3,y:top-height*0.35),
                      control2:CGPoint(x:x-sin(phase*1.3)*4,y:top-height*0.7))
        stroke(path,shimmer,1.1+heat*0.9,0.24+heat*0.34)
    }
    var path = Path()
    for x in stride(from:left, through:left+width, by:4) {
        let y = origin.y+p.line.maxY-1.5+sin((x-left)*0.045+time*3.4)*1.4
        if x == left { path.move(to:CGPoint(x:x,y:y)) } else { path.addLine(to:CGPoint(x:x,y:y)) }
    }
    stroke(path,shockColor(englishHeatColor(heat)),1.4+heat*1.1,0.22+heat*0.36)
}
