package english

import (
	"math"
	"math/rand/v2"
	"time"

	"github.com/egoist/mygo/ui"
)

// 与 iPhone 一样：首次按键按慢打，连击只读已有答对计数。
func keySparkIntensity(deltaMilliseconds float64, combo int) float64 {
	if math.IsNaN(deltaMilliseconds) {
		deltaMilliseconds = 500
	}
	speed := min(1, max(0, (500-max(0, deltaMilliseconds))/450))
	return 1 + 2*speed + 2*min(1, max(0, float64(combo)/20))
}

type keySparkBurst struct {
	at        time.Time
	slot      int
	intensity float64
	origin    keySparkPoint
	particles []keySparkParticle
}

func (m *Model) noteKeySpark(slot int) {
	now := m.now()
	delta := 500.0
	if !m.lastSparkKey.IsZero() {
		delta = now.Sub(m.lastSparkKey).Seconds() * 1000
	}
	m.lastSparkKey = now
	if normalizeKeyEffect(m.Settings.KeyEffect) == "off" {
		m.keyBursts = nil
		return
	}
	intensity := keySparkIntensity(delta, m.Combo)
	glyph := ""
	if slot >= 0 && slot < len(m.Slots.Inputs) {
		letters := []rune(m.Slots.Inputs[slot])
		if len(letters) > 0 {
			glyph = string(letters[len(letters)-1])
		}
	}
	// dsh 同时只保留一个残影字形，避免看起来像错字。
	for b := range m.keyBursts {
		particles := m.keyBursts[b].particles[:0]
		for _, p := range m.keyBursts[b].particles {
			if p.kind != "ghost" && p.kind != "heat" && now.Sub(m.keyBursts[b].at).Seconds() >= p.delay {
				particles = append(particles, p)
			}
		}
		m.keyBursts[b].particles = particles
	}
	origin := m.sparkOrigins[slot]
	line := m.sparkLines[slot]
	for i, r := range m.sparkLines {
		if i != slot && i < len(m.Slots.Inputs) && m.Slots.Inputs[i] != "" && r.W > 0 && math.Abs(float64(r.Y-line.Y)) < 4 {
			right := max(line.X+line.W, r.X+r.W)
			line.X = min(line.X, r.X)
			line.W = right - line.X
		}
	}
	if line.H <= 0 {
		line = ui.Rect{X: float32(origin.x) - 80, Y: float32(origin.y) - 18, W: 90, H: 30}
	}
	line.X -= float32(origin.x)
	line.Y -= float32(origin.y)
	emission := keySparkEmission{key: m.Keys, line: line, milestone: m.Combo > 0 && m.Combo%25 == 0 && m.Combo != m.lastShockCombo}
	m.lastShockCombo = m.Combo
	rng := rand.New(rand.NewPCG(uint64(m.Keys), 57))
	m.keyBursts = append(m.keyBursts, keySparkBurst{
		at: now, slot: slot, intensity: intensity, origin: m.sparkOrigins[slot],
		particles: makeKeySparkParticles(m.Settings.KeyEffect, intensity, m.Combo, glyph, rng.Float64, emission),
	})
	m.pruneKeySparks(now)
}

// 按粒子而非按批次限额；过期粒子与最旧的超额粒子都及时移除。
func (m *Model) pruneKeySparks(now time.Time) {
	live, count := m.keyBursts[:0], 0
	for _, burst := range m.keyBursts {
		particles := burst.particles[:0]
		age := now.Sub(burst.at).Seconds()
		for _, p := range burst.particles {
			state := p.at(age)
			if age >= 0 && (age < p.delay || (state.life > 0 && state.radius >= 0.1)) {
				particles = append(particles, p)
			}
		}
		burst.particles = particles
		if len(particles) > 0 {
			live = append(live, burst)
			count += len(particles)
		}
	}
	for count > keySparkLimit {
		drop := min(count-keySparkLimit, len(live[0].particles))
		live[0].particles = live[0].particles[drop:]
		count -= drop
		if len(live[0].particles) == 0 {
			live = live[1:]
		}
	}
	m.keyBursts = live
}

// 练习区的最后一层，裁在工具栏上沿；不继承格子或滚动区的裁切。
func (p *page) keySparks(c *ui.Context) {
	if normalizeKeyEffect(p.m.Settings.KeyEffect) == "off" || c.Preferences().ReduceMotion {
		p.m.keyBursts = nil
		return
	}
	overlay := ui.Box(c.Key("key-sparks")).Absolute().Left(0).Top(0).Right(0).Bottom(0).IgnoreInput(true).AccessHidden(true).Clip()
	overlay.Draw(func(pt *ui.Painter, r ui.Rect) {
		p.m.pruneKeySparks(pt.Now())
		pt.Clip(r, 0, func() {
			for _, burst := range p.m.keyBursts {
				age := pt.Now().Sub(burst.at).Seconds()
				for _, particle := range burst.particles {
					drawKeyParticle(pt, particle, burst.origin, age)
				}
			}
		})
		if len(p.m.keyBursts) > 0 {
			pt.AnimationFrame()
		}
	}).Children(func() {
		for _, burst := range p.m.keyBursts {
			for _, particle := range burst.particles {
				keyGhost(c, particle, keySparkPoint{burst.origin.x - float64(overlay.Bounds().X), burst.origin.y - float64(overlay.Bounds().Y)}, p.m.now().Sub(burst.at).Seconds())
			}
		}
	})
}
