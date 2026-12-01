package english

import (
	"github.com/egoist/mygo/ui"
	"math"
	"math/rand/v2"
)

func drawKeyParticle(pt *ui.Painter, p keySparkParticle, origin keySparkPoint, age float64) {
	s := p.at(age)
	if s.life <= 0 {
		return
	}
	age -= p.delay
	x, y, r := float32(origin.x+s.x), float32(origin.y+s.y), float32(s.radius)
	color := fade(sparkColor(p.color), float32(s.life))
	switch p.kind {
	case "wave":
		path := &ui.Path{}
		for n := 0; n <= 48; n++ {
			a := float64(n) * 2 * math.Pi / 48
			px, py := x+r*float32(math.Cos(a)), y+r*0.72*float32(math.Sin(a))
			if n == 0 {
				path.MoveTo(px, py)
			} else {
				path.LineTo(px, py)
			}
		}
		pt.StrokePath(path, float32(p.lineWidth)*(0.45+float32(s.life/0.85)*0.55), color)
	case "ghost":
		// 描边字形由同一覆盖层的原生 TextStroke 绘制。
	case "heat":
		drawShockHeat(pt, p, origin, age)
	case "strike":
		pt.StrokePath((&ui.Path{}).MoveTo(x-r, y).LineTo(x+r, y), 1.4, fade(color, 0.9))
		pt.StrokePath((&ui.Path{}).MoveTo(x, y-r*0.7).LineTo(x, y+r*0.22), 1.4, fade(color, 0.55))
	case "streak":
		d := math.Pow(p.drag, age*60)
		terminal := p.gravity * p.drag / (1 - p.drag)
		vx, vy := p.vx*d, terminal+(p.vy-terminal)*d
		pt.StrokePath((&ui.Path{}).MoveTo(x, y).LineTo(x-float32(vx*60*0.018), y-float32(vy*60*0.018)), max(1, r*1.5), color)
	case "firework":
		for n := 3; n >= 1; n-- {
			previous := p.at(max(0, age-float64(n)*0.018))
			path := (&ui.Path{}).MoveTo(float32(origin.x+previous.x), float32(origin.y+previous.y)).LineTo(x, y)
			pt.StrokePath(path, max(1, r), fade(color, 1/float32(n)))
		}
		pt.Fill(ui.Rect{X: x - r/2, Y: y - r/2, W: r, H: r}, fade(ui.RGB(255, 255, 255), float32(s.life)), r/2)
	case "paper":
		corners := p.paperCorners(age)
		path := &ui.Path{}
		for n, corner := range corners {
			px, py := float32(origin.x+corner.x), float32(origin.y+corner.y)
			if n == 0 {
				path.MoveTo(px, py)
			} else {
				path.LineTo(px, py)
			}
		}
		pt.FillPath(path.Close(), color)
	case "ember":
		color = fade(sparkColor(p.color), float32(math.Pow(1-age/p.duration, 1.2)*0.95))
		pt.Shadow(ui.Rect{X: x - r, Y: y - r, W: r * 2, H: r * 2}, r, 0, 0, 8+r*2, 0, color)
		pt.Fill(ui.Rect{X: x - r, Y: y - r, W: r * 2, H: r * 2}, color, r)
	case "power":
		pt.Fill(ui.Rect{X: x - 1.5, Y: y - 1.5, W: 3, H: 3}, color, 0)
	default:
		r *= float32(1 - age/p.duration*0.45)
		pt.Transform(ui.Rotation(float32(s.angle*180/math.Pi)), x, y, func() {
			pt.Fill(ui.Rect{X: x - r*2, Y: y - r*2, W: r * 4, H: r * 4}, fade(color, 0.2), 0)
			pt.Fill(ui.Rect{X: x - r, Y: y - r, W: r * 2, H: r * 2}, color, 0)
		})
	}
}

func keyEffectPicks() []Pick {
	picks := make([]Pick, len(keyEffectIDs))
	for i, id := range keyEffectIDs {
		picks[i] = Pick{ID: id, Name: t().KeyEffectNames[i]}
	}
	return picks
}
func (p *page) previewKeyEffect(effect string, reduce bool) {
	p.m.keyBursts = nil
	p.effectPreview = keySparkBurst{}
	if reduce {
		return
	}
	p.effectPreview = keySparkBurst{at: p.m.now(), particles: makeKeySparkParticles(effect, 5, 20, "a", rand.Float64)}
}
func (p *page) keyEffectPreview(c *ui.Context) {
	// Keep the drawing area, but anchor its particle origin to the settings row.
	preview := ui.Box(c.Key("key-effect-preview")).Absolute().Left(0).TopPercent(50).
		FillWidth().Height(110).TranslatePercent(0, -70).IgnoreInput(true).AccessHidden(true).Clip()
	preview.Draw(func(pt *ui.Painter, r ui.Rect) {
		if c.Preferences().ReduceMotion {
			p.effectPreview = keySparkBurst{}
			return
		}
		age := pt.Now().Sub(p.effectPreview.at).Seconds()
		if age > 1.2 {
			p.effectPreview = keySparkBurst{}
			return
		}
		pt.Clip(r, 0, func() {
			for _, particle := range p.effectPreview.particles {
				drawKeyParticle(pt, particle, keySparkPoint{float64(r.X + r.W/2), float64(r.Y + r.H*0.7)}, age)
			}
		})
		if len(p.effectPreview.particles) > 0 {
			pt.AnimationFrame()
		}
	}).Children(func() {
		age := p.m.now().Sub(p.effectPreview.at).Seconds()
		for _, particle := range p.effectPreview.particles {
			keyGhost(c, particle, keySparkPoint{float64(preview.Bounds().W / 2), float64(preview.Bounds().H * 0.7)}, age)
		}
	})
}
