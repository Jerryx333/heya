package english

import (
	"github.com/egoist/mygo/ui"
	"hash/fnv"
	"math"
	"math/rand/v2"
	"strconv"
	"time"
)

// All distances/times follow the approved demo. A fixed 120 Hz integration
// keeps gravity and piles identical in screenshots and at different FPS.
type throwPart struct {
	kind                                            string
	x, y, vx, vy, rot, vr, size, life, phase, stick float64
	rest                                            bool
	col                                             int
	rise                                            float64
}
type throwEffect struct {
	sounded                                bool
	item                                   string
	x, y, s, k, duration, spin, delay, age float64
	radii, inner                           []float64
	seeds                                  [][3]float64
	power                                  float64
	drips                                  [][4]float64
	parts                                  []*throwPart
}
type throwScene struct {
	landed        bool
	effects       []*throwEffect
	at            float64
	width, height float64
}

func throwScale(w, h float32) float64 { return max(1, min(2.2, float64(min(w, h))/430)) }
func easeThrow(t float64) float64     { return 1 - math.Pow(1-max(0, min(1, t)), 3) }
func seeded(id string) *rand.Rand {
	h := fnv.New64a()
	h.Write([]byte(id))
	return rand.New(rand.NewPCG(h.Sum64(), 17))
}
func (scene *throwScene) init(h hit, r ui.Rect) {
	scene.width, scene.height = float64(r.W), float64(r.H)
	for i := 0; i < max(1, h.N); i++ {
		rng := seeded(h.ID + strconv.Itoa(i))
		rnd := func(lo, hi float64) float64 { return lo + rng.Float64()*(hi-lo) }
		k, power := throwScale(r.W, r.H), 1.0
		if h.N > 3 {
			power = 1.1
		}
		if h.ID == "preview" {
			k, power = 1, .62
		}
		e := &throwEffect{power: power, age: -1, item: h.Item, x: rnd(.08, .92) * scene.width, y: rnd(.18, .72) * scene.height, k: k, s: 46 * power * k, duration: rnd(.5, .62), spin: rnd(4, 9), delay: float64(i) * .12}
		if h.N > 3 {
			e.delay = float64(i) * .09
		}
		if rng.IntN(2) == 0 {
			e.spin = -e.spin
		}
		for j := 0; j < 13; j++ {
			v := rnd(.62, .95)
			if rng.Float64() < .28 {
				v *= 1.35
			}
			e.radii = append(e.radii, v)
		}
		for j := 0; j < 5; j++ {
			e.drips = append(e.drips, [4]float64{rnd(-.6, .6), rnd(.1, .18), rnd(1.1, 2.6), rnd(0, .3)})
		}
		add := func(kind string, size, life, vx, vy, vr float64) *throwPart {
			p := &throwPart{kind: kind, x: e.x, y: e.y, size: size, life: life, vx: vx, vy: vy, vr: vr, rot: rnd(0, 2*math.Pi), phase: rnd(0, 2*math.Pi)}
			e.parts = append(e.parts, p)
			return p
		}
		switch h.Item {
		case "egg", "tomato":
			n, kind := 7, "shell"
			if h.Item == "tomato" {
				n, kind = 9, "pulp"
			}
			for j := 0; j < n; j++ {
				an, sp := rnd(-math.Pi, 0), rnd(120, 380)*power*k
				add(kind, rnd(5, 11)*power*k, rnd(4.5, 6), math.Cos(an)*sp, math.Sin(an)*sp-60, rnd(-9, 9))
			}
		case "leaf":
			p := add("leaf", e.s*1.25, 6.5, 0, 0, rnd(-1.5, 1.5))
			p.rot = rnd(-.6, .6)
			p.stick = .75
			for j := 0; j < 4; j++ {
				add("leafbit", rnd(7, 12), rnd(4.5, 6), rnd(-200, 200), rnd(-260, -60), rnd(-8, 8))
			}
		case "coffee":
			p := add("cup", e.s*1.1, 6.5, 0, 0, 0)
			p.rot = 0
			for j := 0; j < 7; j++ {
				p := add("steam", rnd(5, 10), rnd(1.4, 2.2), 0, 0, 0)
				p.x += rnd(-14, 14)
				p.y -= e.s * .5
			}
		case "flower":
			for j := 0; j < 16; j++ {
				an, sp := rnd(0, 2*math.Pi), rnd(60, 260)*k
				add("petal", rnd(8, 13)*k, rnd(5, 6.5), math.Cos(an)*sp, math.Sin(an)*sp-90, rnd(-4, 4))
			}
			add("core", 9, 5.5, rnd(-40, 40), -120, 3)
		}
		if h.ID == "preview" {
			// Keep every landing near the centered face; the scene is clipped
			// above the name and status by throwDetails.
			dx, dy := scene.width*.5+rnd(-12, 12)-e.x, 32+rnd(-6, 6)-e.y
			e.x += dx
			e.y += dy
			for _, p := range e.parts {
				p.x += dx
				p.y += dy
			}
		}
		for j := 0; j < 9; j++ {
			v := rnd(.3, .5)
			if rng.Float64() < .28 {
				v *= 1.35
			}
			e.inner = append(e.inner, v)
		}
		for j := 0; j < 6; j++ {
			e.seeds = append(e.seeds, [3]float64{rnd(-.45, .45), rnd(-.3, .3), rnd(0, 2*math.Pi)})
		}
		scene.effects = append(scene.effects, e)
	}
}
func (scene *throwScene) advance(to float64) {
	for scene.at < to {
		dt := min(1.0/120, to-scene.at)
		scene.at += dt
		heights := map[int]float64{}
		for _, e := range scene.effects {
			age := scene.at - e.delay - e.duration
			for _, p := range e.parts {
				if p.rest && age < p.life {
					heights[p.col] += p.rise
				}
			}
		}
		for _, e := range scene.effects {
			age := scene.at - e.delay - e.duration
			e.age = age
			if age < 0 {
				continue
			}
			for _, p := range e.parts {
				if age >= p.life || p.rest {
					continue
				}
				if p.kind == "steam" {
					p.y -= 34 * dt
					p.x += math.Sin(age*4+p.phase) * 14 * dt
					continue
				}
				if age < p.stick {
					p.y += 14 * dt
					continue
				}
				soft := p.kind == "petal" || p.kind == "leaf" || p.kind == "cup"
				gravity := 1500.0
				if soft {
					gravity = 420
				}
				p.vy += gravity * dt
				if soft && p.kind != "cup" {
					p.vx += math.Sin(age*3+p.phase) * 260 * dt
					p.vx *= 1 - 1.6*dt
					cap := 130.0
					if p.kind == "leaf" {
						cap = 300
					}
					p.vy = min(p.vy, cap)
				}
				if p.kind == "cup" {
					p.vy = min(p.vy, 150)
				}
				p.x += p.vx * dt
				p.y += p.vy * dt
				p.rot += p.vr * dt
				if p.x < p.size {
					p.x = p.size
					p.vx = math.Abs(p.vx) * .4
				}
				if p.x > scene.width-p.size {
					p.x = scene.width - p.size
					p.vx = -math.Abs(p.vx) * .4
				}
				col := int(p.x / 10)
				floor := scene.height - heights[col] - p.size*.4
				if p.y >= floor && p.vy > 0 {
					p.y = floor
					if !soft && p.vy > 220 {
						p.vy = -p.vy * .32
						p.vx *= .6
						p.vr *= .5
					} else {
						p.rest = true
						p.col = col
						p.rise = max(0, min(p.size*.45, 34-heights[col]))
						heights[col] += p.rise
						if p.kind == "leaf" {
							p.rot = math.Pi / 2
						}
					}
				}
			}
		}
	}
}
func (scene *throwScene) draw(pt *ui.Painter, r ui.Rect, h hit, t float64, calm bool) {
	if scene.effects == nil {
		scene.init(h, r)
	}
	scene.advance(t)
	pt.Clip(r, 0, func() {
		for _, e := range scene.effects {
			age := t - e.delay - e.duration
			if age < 0 {
				q := (t - e.delay) / e.duration
				if q < 0 {
					continue
				}
				for g := 3; g >= 0; g-- {
					u := q - float64(g)*.035
					if u < 0 {
						continue
					}
					v := u*u*.45 + u*.55
					x0, y0 := scene.width*.85, scene.height*.95
					cx := (x0 + e.x) / 2
					cy := max(24, min(y0, e.y)-math.Hypot(e.x-x0, e.y-y0)*.32)
					x := (1-v)*(1-v)*x0 + 2*(1-v)*v*cx + v*v*e.x
					y := (1-v)*(1-v)*y0 + 2*(1-v)*v*cy + v*v*e.y
					a := float32(1)
					if g > 0 {
						a = .16
					}
					rot := v * e.spin
					if calm {
						x, y, rot = e.x, e.y, 0
					}
					flightScale := 1.0
					if h.ID == "preview" {
						flightScale = .3
					}
					drawRotatedItem(pt, e.item, r.X+float32(x), r.Y+float32(y), float32((34+v*30*e.power*flightScale)*(1+v*(e.k-1))), float32(rot), a)
				}
				continue
			}
			if t >= scene.effects[len(scene.effects)-1].delay+scene.effects[len(scene.effects)-1].duration {
				scene.landed = true
			}
			dx, dy := float32(0), float32(0)
			if !gift(e.item) && !calm && age < .42 {
				q := age / .42
				amp := 9.0
				if e.item == "leaf" {
					amp = 4
				}
				d := (1 - q) * (1 - q) * amp * math.Sqrt(e.k)
				dx = float32(math.Sin(q*38) * d)
				dy = float32(math.Cos(q*31) * d * .6)
			}
			pt.Transform(ui.Translation(dx, dy), 0, 0, func() {
				if age < .28 {
					q := age / .28
					ink := ui.Hex("#f6d77a")
					if gift(e.item) {
						ink = ui.Hex("#f08fb0")
					}
					for i := 0; i < 9; i++ {
						an := float64(i) * 2 * math.Pi / 9
						a := 30 + q*55
						b := a + 16*(1-q)
						var ray ui.Path
						ray.MoveTo(r.X+float32(e.x+math.Cos(an)*a), r.Y+float32(e.y+math.Sin(an)*a)).LineTo(r.X+float32(e.x+math.Cos(an)*b), r.Y+float32(e.y+math.Sin(an)*b))
						pt.StrokePath(&ray, 3, ink.Alpha(float32((1-q)*.8)))
					}
				}
				drawStain(pt, r, e, age)
				for _, p := range e.parts {
					if age < p.life {
						drawPart(pt, r, p, float32(min(1, p.life-age)))
					}
				}
			})
		}
	})
}
func drawStain(pt *ui.Painter, r ui.Rect, e *throwEffect, age float64) {
	if gift(e.item) || age > 4.6 {
		return
	}
	a := float32(min(1, (4.6-age)/.8))
	pop := 1.0
	if age < .14 {
		pop = .35 + .8*age/.14
	} else {
		pop += .15 * max(0, 1-(age-.14)/.12)
	}
	x, y, s := r.X+float32(e.x), r.Y+float32(e.y), float32(e.s)
	if e.item == "leaf" {
		if age > 2.2 {
			return
		}
		blob(pt, x, y, s*.8, float32(pop), e.radii, ui.Hex("#6fa84e").Alpha(.22*float32(min(1, (2.2-age)/.8))), ui.Color{})
		return
	}
	main, edge := ui.Hex("#d9452b"), ui.Hex("#a92c18")
	if e.item == "egg" {
		main, edge = ui.Hex("#fffdf6"), ui.Hex("#c8b694")
	}
	main, edge = fade(main, a), fade(edge, a)
	for _, d := range e.drips {
		length := s * float32(d[2]*easeThrow((age-d[3])/2.2))
		if length <= 0 {
			continue
		}
		w := s * float32(d[1])
		xx, yy := x+s*float32(d[0]), y+s*.3+length
		radius := w * .75
		var drips ui.Path
		// Closed filled path with a wider, round droplet at the tip.
		drips.MoveTo(xx-w/2, y).LineTo(xx-w/2, yy).LineTo(xx-radius, yy).
			CubeTo(xx-radius, yy+radius*.5523, xx-radius*.5523, yy+radius, xx, yy+radius).
			CubeTo(xx+radius*.5523, yy+radius, xx+radius, yy+radius*.5523, xx+radius, yy).
			LineTo(xx+w/2, y).Close()
		pt.StrokePath(&drips, 3, edge)
		pt.FillPath(&drips, main)
	}
	blob(pt, x, y, s, float32(pop), e.radii, main, edge)
	run := float32(easeThrow(age / 2.4))
	if e.item == "egg" {
		yy := y + run*s*.55
		art := throwYolk[int(max(0, min(16, a*16)))]
		// The SVG is a unit circle. Stretch its vertical radius as it runs.
		pt.Transform(ui.Scaling(1, (.28+run*.05)/.3), x, yy, func() {
			d := s * .6 * float32(pop)
			pt.Image(art, ui.Rect{X: x - d/2, Y: yy - d/2, W: d, H: d}, ui.Contain)
		})
		shineX, shineY := x-s*.1, yy-s*.1
		pt.Transform(ui.Rotation(-.5*180/math.Pi), shineX, shineY, func() {
			dot(pt, shineX, shineY, s*.14, s*.1, ui.Hex("#ffffff").Alpha(.75*a))
		})
	} else {
		blob(pt, x, y, s, float32(pop), e.inner, fade(ui.Hex("#b8321c"), a), ui.Color{})
		for _, d := range e.seeds {
			xx, yy := x+float32(d[0])*s*float32(pop), y+float32(d[1])*s*float32(pop)+run*s*.12
			pt.Transform(ui.Rotation(float32(d[2])*180/math.Pi), xx, yy, func() {
				dot(pt, xx, yy, s*.09, s*.14, fade(ui.Hex("#f6d77a"), a))
			})
		}
		xx, yy := x-s*.3, y-s*.28
		pt.Transform(ui.Rotation(-.5*180/math.Pi), xx, yy, func() {
			dot(pt, xx, yy, s*.32, s*.16, ui.Hex("#ffffff").Alpha(.35*a))
		})
	}
}
func blob(pt *ui.Painter, x, y, s, pop float32, radii []float64, main, edge ui.Color) {
	points := make([]ui.Point, len(radii))
	for i, r := range radii {
		an := float64(i) * 2 * math.Pi / float64(len(radii))
		points[i] = ui.Point{X: x + float32(math.Cos(an)*r)*s*pop, Y: y + float32(math.Sin(an)*r*.88)*s*pop}
	}
	var path ui.Path
	last := points[len(points)-1]
	path.MoveTo((last.X+points[0].X)/2, (last.Y+points[0].Y)/2)
	for i, p := range points {
		q := points[(i+1)%len(points)]
		path.QuadTo(p.X, p.Y, (p.X+q.X)/2, (p.Y+q.Y)/2)
	}
	path.Close()
	if edge.A > 0 {
		pt.StrokePath(&path, 3, edge)
	}
	pt.FillPath(&path, main)
}
func drawPart(pt *ui.Painter, r ui.Rect, p *throwPart, a float32) {
	x, y, s := r.X+float32(p.x), r.Y+float32(p.y), float32(p.size)
	if p.kind == "leaf" || p.kind == "cup" {
		item := "leaf"
		if p.kind == "cup" {
			item = "coffee"
		}
		drawRotatedItem(pt, item, x, y, s, float32(p.rot), a)
		return
	}
	pt.Transform(ui.Rotation(float32(p.rot)*180/math.Pi), x, y, func() {
		switch p.kind {
		case "shell":
			var q ui.Path
			q.MoveTo(x-s*.6, y+s*.3).LineTo(x-s*.1, y-s*.5).LineTo(x+s*.6, y-s*.1).LineTo(x+s*.3, y+s*.45).Close()
			pt.FillPath(&q, fade(ui.Hex("#f7efe0"), a))
			pt.StrokePath(&q, 1, fade(ui.Hex("#c8b694"), a))
		case "pulp":
			dot(pt, x, y, s*1.2, s*.9, fade(ui.Hex("#d9452b"), a))
			dot(pt, x-s*.15, y-s*.1, s*.3, s*.2, ui.Hex("#ffffff").Alpha(.35*a))
		case "steam":
			dot(pt, x, y, s*2, s*2, ui.Hex("#b4a08c").Alpha(.35*a))
		default:
			color := ui.Hex("#f08fb0")
			if p.kind == "leafbit" {
				color = ui.Hex("#7fb85a")
			}
			if p.kind == "core" {
				color = ui.Hex("#f0b232")
			}
			dot(pt, x, y, s*1.2, s*.76, fade(color, a))
		}
	})
}

func (p *page) OverlayOffset(c *ui.Context) (float32, float32) {
	if c.Preferences().ReduceMotion {
		return 0, 0
	}
	for _, h := range p.m.Throws.hits {
		if h.fx == nil || gift(h.Item) {
			continue
		}
		for _, e := range h.fx.effects {
			age := c.Now().Sub(h.shown).Seconds() - e.delay - e.duration
			if age < 0 || age >= .42 {
				continue
			}
			q := age / .42
			amp := 9.0
			if h.Item == "leaf" {
				amp = 4
			}
			if h.N > 3 {
				amp *= 1.1
			}
			d := (1 - q) * (1 - q) * amp * math.Sqrt(e.k)
			c.After(16 * time.Millisecond)
			return float32(math.Sin(q*38) * d), float32(math.Cos(q*31) * d * .6)
		}
	}
	return 0, 0
}
