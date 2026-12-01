package english

// 原生移植：dsh-power-type (MIT)、activate-power-mode (MIT)、canvas-confetti (ISC)。
// 原项目和许可见 docs/key-effects-licenses.md；烟花为原创，不使用参考 gif。
import (
	"github.com/egoist/mygo/ui"
	"math"
)

const keySparkLimit = 500

var keyEffectIDs = []string{"shockwave", "power", "confetti", "fireworks", "off"}
var confettiColors = []uint32{0x26ccff, 0xa25afd, 0xff5e7e, 0x88ff5a, 0xfcff42, 0xffa62d, 0xff36ff}

func normalizeKeyEffect(id string) string {
	for _, known := range keyEffectIDs {
		if id == known {
			return id
		}
	}
	return DefaultSettings().KeyEffect
}
func sparkColor(rgb uint32) ui.Color { return ui.RGB(byte(rgb>>16), byte(rgb>>8), byte(rgb)) }

// HSL(s=1)，与 POWERMODE.colorful 的色相 ±10、亮度 50–80% 一致。
func sparkHSL(h, l float64) uint32 {
	h = math.Mod(h+360, 360) / 60
	c := 1 - math.Abs(2*l-1)
	x := c * (1 - math.Abs(math.Mod(h, 2)-1))
	m := l - c/2
	r, g, b := 0.0, 0.0, 0.0
	switch int(h) {
	case 0:
		r, g = c, x
	case 1:
		r, g = x, c
	case 2:
		g, b = c, x
	case 3:
		g, b = x, c
	case 4:
		r, b = x, c
	default:
		r, b = c, x
	}
	return uint32(math.Round((r+m)*255))<<16 | uint32(math.Round((g+m)*255))<<8 | uint32(math.Round((b+m)*255))
}

type keySparkPoint struct{ x, y float64 }
type keySparkParticle struct {
	kind                                          string // square, streak, ember, wave, ghost, paper, firework
	x, y, vx, vy, radius, gravity, drag, duration float64
	angle, spin, wobble, wobbleSpeed, tilt        float64
	power, lineWidth, heat, delay                 float64
	line                                          ui.Rect
	color                                         uint32
	glyph                                         string
}
type keySparkState struct{ x, y, radius, life, angle float64 }

// 所有参数以 60fps 帧为单位；用等比/等差和直接求任意时刻，刷新率不改变轨迹。
func (p keySparkParticle) at(seconds float64) keySparkState {
	expired := seconds >= p.delay+p.duration
	seconds -= p.delay
	f := max(0, seconds*60)
	progress := min(1, max(0, seconds/p.duration))
	s := keySparkState{x: p.x, y: p.y, radius: p.radius, life: 1 - progress, angle: p.angle + p.spin*seconds}
	switch p.kind {
	case "wave":
		ease := 1 - math.Pow(1-progress, 3)
		s.radius = 3 + (p.radius-3)*ease
		s.life = (1 - ease) * 0.85
	case "ghost":
		s.y -= 7 + progress*13
		s.radius *= 1.6 + min(0.2, p.power*0.08) - 0.4*(1-math.Pow(1-progress, 3))
		s.angle = p.angle * math.Pow(1-progress, 3)
	case "strike":
		s.radius = (7 + 16*p.power) * (1 - progress*0.25)
	case "heat":
		s.life = min(1, (1-progress)*3)
	case "power":
		s.x += p.vx * f
		s.y += p.vy*f + 0.075*f*(f+1)/2
		s.life = math.Pow(0.96, f)
		if s.life < 0.1 {
			s.life = 0
		}
	case "paper":
		distance := (1 - math.Pow(p.drag, f)) / (1 - p.drag)
		s.x += p.vx * distance
		s.y += p.vy*distance + 2.7*f // gravity .9 * 3, drift 0
	default:
		// dsh 的顺序为重力、阻力、位移（每秒参数在生成时除以 60）。
		d := math.Pow(p.drag, f)
		distance := p.drag * (1 - d) / (1 - p.drag)
		terminal := p.gravity * p.drag / (1 - p.drag)
		s.x += p.vx * distance
		s.y += terminal*f + (p.vy-terminal)*distance
		s.life = math.Pow(1-progress, 1.35)
		if p.kind == "firework" && progress > 0.55 {
			s.life *= 0.45 + 0.55*math.Pow(math.Sin(f*1.7+p.angle), 2)
		}
	}
	if seconds < 0 || expired {
		s.life = 0
	}
	return s
}

// canvas-confetti 的四角投影：wobble 与 tilt 分别推进，纸面会变窄并翻转。
func (p keySparkParticle) paperCorners(seconds float64) [4]keySparkPoint {
	s := p.at(seconds)
	f := max(0, seconds*60)
	w := p.wobble + p.wobbleSpeed*f
	tilt := p.tilt + 0.1*f
	wx, wy := s.x+5.5*math.Cos(w), s.y+5.5*math.Sin(w)
	// 原版逐帧随机 2–3；用相位函数替代，保证任意帧率下取样一致。
	j := 2.5 + 0.5*math.Sin(p.angle+f*2.17)
	tx, ty := j*math.Cos(tilt), j*math.Sin(tilt)
	return [4]keySparkPoint{{s.x, s.y}, {wx, s.y + ty}, {wx + tx, wy + ty}, {s.x + tx, wy}}
}

func makeKeySparkParticles(effect string, intensity float64, combo int, glyph string, random func() float64, emission ...keySparkEmission) []keySparkParticle {
	effect = normalizeKeyEffect(effect)
	if effect == "off" {
		return nil
	}
	if effect == "shockwave" {
		return makeShockParticles(intensity, combo, glyph, random, emission...)
	}
	i := min(5, max(1, intensity))
	combo = min(20, max(0, combo))
	scale := 1 + 0.12*(i-1)
	var out []keySparkParticle
	rangeOf := func(a, b float64) float64 { return a + (b-a)*random() }
	palette := func(colors []uint32) uint32 { return colors[int(random()*float64(len(colors)))] }
	switch effect {
	case "power":
		n := int(math.Round((5 + math.Round(random()*10)) * (1 + 0.15*(i-1))))
		color := sparkHSL(random()*360+rangeOf(-10, 10), rangeOf(0.5, 0.8))
		for range n {
			out = append(out, keySparkParticle{kind: "power", vx: rangeOf(-1, 1) * scale, vy: rangeOf(-3.5, -1.5) * scale, radius: 1.5, duration: math.Log(0.1) / math.Log(0.96) / 60, color: color})
		}
	case "confetti":
		n := int(math.Round(float64(6+min(combo, 14)) * (1 + 0.05*(i-1))))
		for range n {
			a := -math.Pi/2 + rangeOf(-35, 35)*math.Pi/180
			v := (14 + float64(combo)*0.4) * rangeOf(0.5, 1.5) * scale
			out = append(out, keySparkParticle{kind: "paper", vx: math.Cos(a) * v, vy: math.Sin(a) * v, radius: 2.75, drag: 0.9, duration: 70.0 / 60, color: palette(confettiColors), wobble: random() * 10, wobbleSpeed: min(0.11, rangeOf(0.05, 0.15)), tilt: rangeOf(0.25, 0.75) * math.Pi, angle: random() * 2 * math.Pi})
		}
	case "fireworks":
		flowers := 1 + int((i-1)/2)
		rays := 20 + int((i-1)*5)
		for flower := range flowers {
			x := float64(flower-(flowers-1)/2) * 28
			y := -28 - float64(flower%2)*18
			color := sparkHSL(random()*360, 0.65)
			duration := rangeOf(0.8, 1.2)
			for ray := range rays {
				a := 2 * math.Pi * (float64(ray) + random()*0.4) / float64(rays)
				v := rangeOf(1.8, 3.6) * scale
				out = append(out, keySparkParticle{kind: "firework", x: x, y: y, vx: math.Cos(a) * v, vy: math.Sin(a) * v, radius: rangeOf(0.65, 1.2), gravity: 0.025, drag: 0.975, duration: duration, color: color, angle: a})
			}
		}
	}
	return out
}
