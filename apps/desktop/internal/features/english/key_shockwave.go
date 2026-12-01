package english

// dsh-power-type/client.js 的浅色版参数；现有 Combo 决定热度，Keys 决定发环频率。
import (
	"github.com/egoist/mygo/ui"
	"math"
)

type keySparkEmission struct {
	key       int
	milestone bool
	line      ui.Rect // 相对出生光标，覆盖当前行已经输入的文字
}

func shockHeatColor(heat float64) uint32 {
	stops := []struct {
		at  float64
		rgb uint32
	}{{0, 0xffcc70}, {0.42, 0xff923a}, {0.74, 0xff4c26}, {1, 0xff2018}}
	heat = min(1, max(0, heat))
	for n := 1; n < len(stops); n++ {
		lo, hi := stops[n-1], stops[n]
		if heat <= hi.at {
			mix := (heat - lo.at) / (hi.at - lo.at)
			var rgb uint32
			for _, shift := range []uint{16, 8, 0} {
				a, b := float64((lo.rgb>>shift)&255), float64((hi.rgb>>shift)&255)
				rgb |= uint32(math.Round(a+(b-a)*mix)) << shift
			}
			return rgb
		}
	}
	return stops[3].rgb
}

func makeShockParticles(intensity float64, combo int, glyph string, random func() float64, emission ...keySparkEmission) []keySparkParticle {
	combo = max(0, combo)
	density := 1 + 0.5*(min(5, max(1, intensity))-1)
	power := min(1.5, 0.7+float64(combo)*0.012)
	heat := math.Sqrt(min(1, float64(combo)/20))
	accent := uint32(0x4d93f8)
	if combo >= 8 {
		accent = 0xf7ad31
	}
	if combo >= 20 {
		accent = 0xf25a5a
	}
	fire := shockHeatColor(heat)
	e := keySparkEmission{key: combo, milestone: combo > 0 && combo%25 == 0, line: ui.Rect{X: -90, Y: -18, W: 100, H: 30}}
	if len(emission) > 0 {
		e = emission[0]
	}
	rangeOf := func(a, b float64) float64 { return a + (b-a)*random() }
	var out []keySparkParticle
	spawn := func(count, power, spread float64, colors []uint32) {
		for range int(math.Round(count * density)) {
			a, v := rangeOf(-math.Pi*0.94, -math.Pi*0.06), rangeOf(70, 285)*power
			kind := "square"
			if random() < 0.3 {
				kind = "streak"
			}
			p := keySparkParticle{kind: kind, x: rangeOf(-5, 5), y: rangeOf(-4, 3), vx: (math.Cos(a)*v + rangeOf(-70, 70)*spread) / 60, vy: math.Sin(a) * v * rangeOf(0.72, 1.08) / 60,
				gravity: rangeOf(700, 980) / 3600, drag: rangeOf(0.984, 0.995), radius: rangeOf(1.8, 5.4) * (0.7 + power*0.35) / 2, duration: rangeOf(0.34, 0.8), angle: rangeOf(0, 2*math.Pi), spin: rangeOf(-9, 9)}
			p.color = 0xffffff
			if random() >= 0.16 {
				p.color = colors[int(random()*float64(len(colors)))]
			}
			out = append(out, p)
		}
	}
	embers := func(x, y, count, strength, spread float64) {
		for range int(math.Round(count * density)) {
			p := keySparkParticle{kind: "ember", x: x + rangeOf(-spread, spread), y: y + rangeOf(-2, 6), vx: rangeOf(-26, 26) / 60, vy: rangeOf(-92, -34) / 60, gravity: rangeOf(-105, -38) / 3600, drag: rangeOf(0.986, 0.996), radius: rangeOf(1, 2.6) * (0.8 + strength*0.6), duration: rangeOf(0.34, 0.82), color: shockHeatColor(strength)}
			if random() < 0.22 {
				p.color = 0xfff2c9
			}
			out = append(out, p)
		}
	}
	if e.key > 0 && e.key%3 == 0 {
		out = append(out, keySparkParticle{kind: "wave", radius: 18 + power*12, duration: 0.28, lineWidth: 1 + power*0.5, color: accent})
	}
	spawn(4+min(4, float64(combo)*0.04), power, 0.85, []uint32{accent, fire, 0xf7ad31, 0xf25a5a})
	embers(float64(e.line.X)+rangeOf(float64(e.line.W)*0.1, float64(e.line.W)*0.9), float64(e.line.Y+e.line.H)-4, 2+min(6, float64(combo)*0.1), heat, 22)
	out = append(out, keySparkParticle{kind: "strike", y: -float64(e.line.H) * 0.32, radius: 1, power: power, duration: 0.2, color: accent})
	if glyph != "" {
		out = append(out, keySparkParticle{kind: "ghost", radius: 26, power: power, duration: 0.24, color: accent, glyph: glyph, angle: rangeOf(-0.08, 0.08)})
	}
	if e.milestone {
		out = append(out, keySparkParticle{kind: "wave", radius: 92, lineWidth: 2.6, duration: 0.55, color: 0xf7ad31}, keySparkParticle{kind: "strike", y: -float64(e.line.H) * 0.32, radius: 1, power: 2.8, duration: 0.2, color: 0xf7ad31})
		spawn(26, 1.8, 1.3, []uint32{0xf7ad31, 0xf25a5a, fire, 0xfff2c9})
		embers(0, -8, 20, 1, 36)
		heat = 1
	}
	if heat > 0 {
		out = append(out, keySparkParticle{kind: "heat", radius: 1, duration: 2.4, heat: heat, power: 1.05, line: e.line, tilt: 0, color: fire})
		if e.milestone {
			out[len(out)-1].tilt = 1
		}
	}
	// drawHeat 的随机补余烬按固定 60Hz 预排，刷新率变化不影响密度；新键取消尚未出生的旧行余烬。
	for frame := 1; frame < 144 && heat > 0; frame++ {
		age := float64(frame) / 60
		strength := heat * min(1, (1-age/2.4)*3)
		if strength <= 0.08 || random() >= 0.18+strength*0.22 {
			continue
		}
		begin := len(out)
		embers(float64(e.line.X)+rangeOf(float64(e.line.W)*0.08, float64(e.line.W)*0.92), float64(e.line.Y+e.line.H)-rangeOf(2, 8), 1, strength, 4)
		for n := begin; n < len(out); n++ {
			out[n].delay = age
		}
	}
	return out
}
