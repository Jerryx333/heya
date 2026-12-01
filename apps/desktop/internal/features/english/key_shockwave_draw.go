package english

import (
	"github.com/egoist/mygo/ui"
	"math"
)

func keyGhost(c *ui.Context, p keySparkParticle, origin keySparkPoint, age float64) {
	if p.kind != "ghost" || c.Preferences().ReduceMotion {
		return
	}
	s := p.at(age)
	if s.life <= 0 {
		return
	}
	color := sparkColor(p.color)
	ui.Text(c, p.glyph).Absolute().Left(float32(origin.x+s.x-s.radius*0.3)).Top(float32(origin.y+s.y-s.radius)).
		FontSize(float32(s.radius)).TextColor(fade(color, float32(s.life)*0.18)).TextStroke(1.35, fade(color, float32(s.life)*0.92)).
		TextShadow(0, 0, float32(14*s.life), fade(color, float32(s.life)*0.18)).
		Rotate(float32(s.angle * 180 / math.Pi)).IgnoreInput(true).AccessHidden(true)
}

// 参考 drawHeat：上方两带 + 上升细丝 + 下方波纹，共三条行向热纹。
func drawShockHeat(pt *ui.Painter, p keySparkParticle, origin keySparkPoint, age float64) {
	s := p.at(age)
	heat := p.heat * s.life
	impact := p.tilt * math.Pow(0.02, age)
	if heat < 0.01 && impact < 0.01 {
		return
	}
	t := float64(pt.Now().UnixNano()) / 1e9
	left, top := origin.x+float64(p.line.X), origin.y+float64(p.line.Y)
	width, height := float64(p.line.W), float64(p.line.H)
	shimmer := sparkColor(shockHeatColor(heat * 0.62))
	for band := 0; band < 2; band++ {
		b := float64(band)
		base := top - 2 - b*4 + math.Sin(t*2.2+b*1.7)*1.4
		path := &ui.Path{}
		for x := left - 4; x <= left+width+4; x += 5 {
			y := base + math.Sin((x-left)*0.038+t*(2.6+b)+b*1.4)*1.1
			if x == left-4 {
				path.MoveTo(float32(x), float32(y))
			} else {
				path.LineTo(float32(x), float32(y))
			}
		}
		pt.StrokePath(path, float32(1.1+heat*0.3), fade(shimmer, float32((0.2+heat*0.26)*(1-b*0.16)*s.life)))
	}
	wisps := max(4, min(10, int(math.Round(width/70))))
	for index := 0; index < wisps; index++ {
		phase := t*(1.7+heat*1.4) + float64(index)*1.9
		x := left + (float64(index)+0.5)*width/float64(wisps) + math.Sin(phase*0.7)*3
		h := (7 + heat*21 + impact*10) * (0.38 + 0.62*math.Abs(math.Sin(phase*1.2))) * p.power
		path := (&ui.Path{}).MoveTo(float32(x), float32(top)).CubeTo(float32(x+math.Sin(phase)*3), float32(top-h*0.35), float32(x-math.Sin(phase*1.3)*4), float32(top-h*0.7), float32(x+math.Sin(phase*1.7)*5), float32(top-h))
		pt.StrokePath(path, float32(1.1+heat*0.9), fade(shimmer, float32((0.24+heat*0.34)*s.life)))
	}
	path := &ui.Path{}
	for x := left; x <= left+width; x += 4 {
		y := top + height - 1.5 + math.Sin((x-left)*0.045+t*3.4)*1.4
		if x == left {
			path.MoveTo(float32(x), float32(y))
		} else {
			path.LineTo(float32(x), float32(y))
		}
	}
	pt.StrokePath(path, float32(1.4+heat*1.1), fade(sparkColor(shockHeatColor(heat)), float32((0.22+heat*0.36)*s.life)))
}
