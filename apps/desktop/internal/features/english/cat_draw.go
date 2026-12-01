package english

import (
	"math"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// The cat's own colours, from the approved web sample: a deep near-black body
// and arms, a slightly lighter outline so an arm still reads against the body,
// an ivory paw and keycap, the board's dark case with warm white caps, orange
// Esc and Enter, and the sample's green for a key being typed.
var (
	catArmFill    = ui.RGBA(0x14, 0x10, 0x10, 1)
	catArmRim     = ui.RGBA(0x3D, 0x34, 0x34, 1)
	catPawFill    = ui.RGBA(0xFF, 0xFD, 0xF8, 1)
	catPawInk     = ui.RGBA(0x1A, 0x14, 0x14, 1)
	catCaseFill   = ui.RGBA(0x2F, 0x28, 0x25, 1)
	catCaseInk    = ui.RGBA(0x1A, 0x14, 0x14, 1)
	catCaseShine  = ui.RGBA(0xFF, 0xF6, 0xEC, 0.10)
	catCapFill    = ui.RGBA(0xFF, 0xFD, 0xF8, 1)
	catCapSide    = ui.RGBA(0xDE, 0xD3, 0xC4, 1)
	catCapInk     = ui.RGBA(0x3D, 0x35, 0x31, 1)
	catCapSub     = ui.RGBA(0x6D, 0x64, 0x5C, 1)
	catOrangeFill = ui.RGBA(0xF0, 0x7A, 0x1C, 1)
	catOrangeSide = ui.RGBA(0xBD, 0x5A, 0x10, 1)
	catOrangeInk  = ui.RGBA(0xFF, 0xF8, 0xF0, 1)
	catZzzColor   = ui.RGBA(0x9C, 0x91, 0x86, 1)
	catCapShade   = ui.RGBA(0x46, 0x36, 0x26, 0.18)
)

// drawCat draws the cat's picture, its 60% keyboard over the picture's cut, its
// front arms and paws, and the keycaps and stars its keys sent up: the scene's
// 512 wide by catSceneH tall units, its foot on the lane's foot, at the right.
func drawCat(pt *ui.Painter, r ui.Rect, pose catPose, keys []CatKeycap, col features.Colors, now time.Time) {
	k := min(r.H/catSceneH, r.W/catSceneW)
	if r.H < 34 || k <= 0 {
		return
	}
	w, h := catSceneW*k, catSceneH*k
	x0, y0 := r.X+r.W-w-6, r.Y+r.H-h
	X := func(x float32) float32 { return x0 + x*k }
	Y := func(y float32) float32 { return y0 + y*k }
	box := func(x, y, w, h float32) ui.Rect { return ui.Rect{X: X(x), Y: Y(y), W: w * k, H: h * k} }

	// The picture: pressed down when a paw lands, lifted for a right screen,
	// shaken side to side at a wrong word.
	pt.Transform(ui.Translation(pose.shake*k, (pose.press-pose.hop)*k), 0, 0, func() {
		if b := catFaceBitmap(pose.face); b != nil {
			pt.Image(b, box(0, 0, catRefW, catRefW), ui.Contain)
		}
		if pose.asleep {
			catText(pt, "Zzz", X(0.72*catRefW), Y(0.13*catRefW), 18, k, catZzzColor)
		}
	})

	drawCatBoard(pt, X, Y, box, k, keys, col, now)
	drawCatArms(pt, X, Y, k, pose)
	drawCatKeycaps(pt, X, Y, k, keys, now)
	drawCatStars(pt, X, Y, k, keys, col, now)
}

// drawCatBoard is the 60% board: its dark case, its caps with the pale thickness
// under each, the orange Esc and Enter, the little letters, the backspace and
// enter arrows, and the green glow and green cap of a key just typed.
func drawCatBoard(pt *ui.Painter, X, Y func(float32) float32, box func(x, y, w, h float32) ui.Rect, k float32, keys []CatKeycap, col features.Colors, now time.Time) {
	caseRect := box(catKBX, catCaseTop, catKBW, catCaseH)
	pt.Fill(caseRect, catCaseFill, catCaseR*k)
	pt.Stroke(caseRect, catCaseInk, catCaseR*k, catStroke*k)
	// A faint inner line, so the case doesn't read as a flat slab.
	pt.Stroke(ui.Rect{
		X: caseRect.X + catStroke*k*1.2, Y: caseRect.Y + catStroke*k*1.2,
		W: caseRect.W - catStroke*k*2.4, H: caseRect.H - catStroke*k*2.4,
	}, catCaseShine, catCaseR*k*0.84, catStroke*k*0.8)

	hits := catHits(now, keys)
	for _, b := range catKeys {
		hit, wrong := hits[b.def.id]
		kw, kh := (b.x1-b.x0)*k, (b.y1-b.y0)*k
		px := ui.Rect{X: X(b.x0), Y: Y(b.y0), W: kw, H: kh}
		radius := min(catCapR, (b.x1-b.x0)*0.2) * k

		lit := ui.Color{}
		if hit {
			lit = catLit(wrong, col)
			// The paw covers most of the key: a halo shows around it.
			for i := 3; i >= 1; i-- {
				pad := float32(i) * 0.30 * catU * k
				pt.Fill(ui.Rect{X: px.X - pad, Y: px.Y - pad, W: px.W + 2*pad, H: px.H + 2*pad},
					fade(lit, 0.12), radius+pad*0.6)
			}
		}

		side := catCapSide
		top := catCapFill
		ink := catCapInk
		if b.def.orange {
			side, top, ink = catOrangeSide, catOrangeFill, catOrangeInk
		}
		pt.Fill(ui.Rect{X: px.X, Y: px.Y + catSideStep*k, W: px.W, H: px.H}, side, radius)

		sink := float32(0)
		if hit {
			sink, top = catSinkY*k, lit // a typed key sinks and turns green, or red for the wrong letter
		}
		cap := ui.Rect{X: px.X, Y: px.Y + sink, W: px.W, H: px.H}
		pt.Fill(cap, top, radius)
		pt.Stroke(cap, catCaseInk, radius, catStroke*k)

		cx, cy := X(b.center().x), Y(b.center().y)+sink
		switch {
		case b.def.icon == "backspace":
			catBackspaceIcon(pt, cx, cy, k, ink)
		case b.def.icon == "enter":
			catEnterIcon(pt, cx, cy, k, ink)
		case b.def.label != "":
			size := catU * 0.55
			if b.def.wide {
				size = catU * 0.30
			}
			catText(pt, strings.ToUpper(b.def.label), cx, cy, size, k, ink)
		}
		if b.def.sub != "" {
			sub := catCapSub
			if b.def.orange {
				sub = ui.RGBA(0xFF, 0xF8, 0xF0, 0.85)
			}
			catText(pt, b.def.sub, cx, Y(b.y0+catU*0.27), catU*0.30, k, sub)
		}
	}
}

// catHits is which keys are lit at now, and whether each was the wrong letter:
// a key lights 70 ms after the tap (as the paw lands) and stays 250 ms.
func catHits(now time.Time, keys []CatKeycap) map[string]bool {
	hits := map[string]bool{}
	for _, kc := range keys {
		id := catKeyID(kc.Key)
		if id == "" {
			continue
		}
		age := now.Sub(kc.At.Add(catDropTime))
		if age < 0 || age >= catHitTime {
			continue
		}
		hits[id] = kc.Wrong
	}
	return hits
}

// catBackspaceIcon draws the backspace arrow on its wide cap.
func catBackspaceIcon(pt *ui.Painter, cx, cy, k float32, c ui.Color) {
	u := catU * k
	p := (&ui.Path{}).MoveTo(cx+0.20*u, cy-0.16*u).
		LineTo(cx, cy-0.16*u).
		LineTo(cx-0.17*u, cy).
		LineTo(cx, cy+0.16*u).
		LineTo(cx+0.20*u, cy+0.16*u).
		Close()
	pt.StrokePath(p, 0.085*u, c)
}

// catEnterIcon draws the return arrow on the orange enter cap.
func catEnterIcon(pt *ui.Painter, cx, cy, k float32, c ui.Color) {
	u := catU * k
	p := (&ui.Path{}).MoveTo(cx+0.22*u, cy-0.14*u).
		LineTo(cx+0.22*u, cy+0.02*u).
		LineTo(cx-0.14*u, cy+0.02*u)
	pt.StrokePath(p, 0.085*u, c)
	p = (&ui.Path{}).MoveTo(cx-0.01*u, cy-0.10*u).
		LineTo(cx-0.14*u, cy+0.02*u).
		LineTo(cx-0.01*u, cy+0.14*u)
	pt.StrokePath(p, 0.085*u, c)
}

// drawCatArms is the two thick front arms, a hair lighter rim around the black,
// from the body's sides to their paws; the paw is ivory with a dark edge and
// three toe seams, pressed a little flatter when it lands.
func drawCatArms(pt *ui.Painter, X, Y func(float32) float32, k float32, pose catPose) {
	for _, a := range []struct {
		paw      CatPaw
		pos      catPoint
		sx, sy   float32
		shoulder catPoint
	}{
		{CatLeft, pose.left, pose.leftSX, pose.leftSY, catShoulderL},
		{CatRight, pose.right, pose.rightSX, pose.rightSY, catShoulderR},
	} {
		s, p := a.shoulder, a.pos
		// The control point: down while the paw rests, almost straight when it
		// is out on a key, so the arm never hides the paw from the side.
		c1 := catPoint{s.x + (p.x-s.x)*0.50, s.y + (p.y-s.y)*0.62}
		dx, dy := p.x-c1.x, p.y-c1.y
		l := float32(math.Hypot(float64(dx), float64(dy)))
		if l == 0 {
			l = 1
		}
		back := catPawR * 0.45
		end := catPoint{p.x - dx/l*back, p.y - dy/l*back}

		pt.FillPath(catArmPath(s, end, c1, catArmW/2+catArmRimW, catPawR*0.98+catArmRimW, X, Y, k), catArmRim)
		pt.FillPath(catArmPath(s, end, c1, catArmW/2, catPawR*0.98, X, Y, k), catArmFill)
		// The shoulder: a round of the arm's own width, filling the cut where it
		// leaves the body.
		catEllipse(pt, X(s.x), Y(s.y), catArmW/2*k, catArmW/2*k, catArmFill)
		drawCatPaw(pt, X(p.x), Y(p.y), catPawR*a.sx*k, catPawR*a.sy*k)
	}
}

// catArmPath is an arm along the quadratic from s towards p with control c1,
// widening from the wrist to the shoulder: the two sides sampled and joined.
func catArmPath(s, p, c1 catPoint, r0, r1 float32, X, Y func(float32) float32, k float32) *ui.Path {
	const n = 26
	var left, right []catPoint
	for i := 0; i <= n; i++ {
		t := float32(i) / n
		mt := 1 - t
		x := mt*mt*s.x + 2*mt*t*c1.x + t*t*p.x
		y := mt*mt*s.y + 2*mt*t*c1.y + t*t*p.y
		dx := 2*mt*(c1.x-s.x) + 2*t*(p.x-c1.x)
		dy := 2*mt*(c1.y-s.y) + 2*t*(p.y-c1.y)
		l := float32(math.Hypot(float64(dx), float64(dy)))
		if l == 0 {
			l = 1
		}
		nx, ny := -dy/l, dx/l
		// The wrist taper starts two thirds of the way down.
		u := max(0, (t-0.62)/0.38)
		u = u * u * (3 - 2*u)
		r := r0 + (r1-r0)*u
		left = append(left, catPoint{x + nx*r, y + ny*r})
		right = append(right, catPoint{x - nx*r, y - ny*r})
	}
	path := (&ui.Path{}).MoveTo(X(left[0].x), Y(left[0].y))
	for _, q := range left[1:] {
		path.LineTo(X(q.x), Y(q.y))
	}
	for i := len(right) - 1; i >= 0; i-- {
		path.LineTo(X(right[i].x), Y(right[i].y))
	}
	return path.Close()
}

// drawCatPaw is a paw: ivory, a dark edge, and three lines for its toes.
func drawCatPaw(pt *ui.Painter, cx, cy, rx, ry float32) {
	p := catEllipsePath(cx, cy, rx, ry)
	pt.FillPath(p, catPawFill)
	pt.StrokePath(p, catPawStroke, catPawInk)
	for _, fx := range []float32{-0.40, 0, 0.40} {
		top := -ry * float32(math.Sqrt(math.Max(0, 1-float64(fx*fx)))) * 0.88
		bottom := -ry * 0.34
		line := (&ui.Path{}).MoveTo(cx+rx*fx, cy+top).
			LineTo(cx+rx*fx*0.82, cy+bottom)
		pt.StrokePath(line, catToeStroke, catPawInk)
	}
}

// catEllipsePath is an ellipse as four cubic arcs.
func catEllipsePath(cx, cy, rx, ry float32) *ui.Path {
	const k = 0.5523
	return (&ui.Path{}).MoveTo(cx-rx, cy).
		CubeTo(cx-rx, cy-ry*k, cx-rx*k, cy-ry, cx, cy-ry).
		CubeTo(cx+rx*k, cy-ry, cx+rx, cy-ry*k, cx+rx, cy).
		CubeTo(cx+rx, cy+ry*k, cx+rx*k, cy+ry, cx, cy+ry).
		CubeTo(cx-rx*k, cy+ry, cx-rx, cy+ry*k, cx-rx, cy).Close()
}

// catEllipse fills an ellipse.
func catEllipse(pt *ui.Painter, cx, cy, rx, ry float32, c ui.Color) {
	pt.FillPath(catEllipsePath(cx, cy, rx, ry), c)
}

// drawCatKeycaps is the little white caps that pop out of the keys typed: from
// the key to just above the board in 340 ms, resting 700 ms, then fading and
// drifting up in 300 ms.
func drawCatKeycaps(pt *ui.Painter, X, Y func(float32) float32, k float32, keys []CatKeycap, now time.Time) {
	for _, kc := range keys {
		b, ok := catKeyBoxFor(kc.Key)
		if !ok {
			continue
		}
		age := now.Sub(kc.At)
		if age < 0 || age >= catCapTime {
			continue
		}
		from := b.center()
		to := catCapTarget(b)
		pos, scale, alpha := to, float32(1), float32(1)
		switch {
		case age < catCapPop:
			u := float32(age) / float32(catCapPop)
			e := float32(catEaseOutBack(float64(u)))
			pos = catLerp(from, to, float64(e))
			scale = 0.6 + 0.4*e
			alpha = 0.5 + 0.5*min(1, u*2)
		case age < catCapPop+catCapHold:
			pos = to
		default:
			u := float32(age-catCapPop-catCapHold) / float32(catCapFade)
			pos = catPoint{to.x, to.y - catCapSize*0.4*u}
			scale = 1 - 0.06*u
			alpha = 1 - u
		}
		cw, ch := catCapWidth(kc.Key)*scale*k, catCapSize*scale*k
		cx, cy := X(pos.x), Y(pos.y)
		rot := catCapTilt(kc)
		pt.Transform(ui.Rotation(rot), cx, cy, func() {
			// The shade under the cap, so it reads as a cap lifted off the page.
			pt.Fill(ui.Rect{X: cx - cw/2, Y: cy - ch/2 + 2*k, W: cw, H: ch}, fade(catCapShade, alpha), ch*0.24)
			cap := ui.Rect{X: cx - cw/2, Y: cy - ch/2, W: cw, H: ch}
			pt.Fill(cap, fade(catCapFill, alpha), ch*0.24)
			pt.Stroke(cap, fade(catPawInk, alpha), ch*0.24, catStroke*k)
			if label := catKeycapText(kc.Key); label != "" {
				catText(pt, label, cx, cy, catCapSize*0.58, k*scale, fade(catCapInk, alpha))
			} else if kc.Key == "space" {
				bar := ui.Rect{X: cx - cw*0.23, Y: cy - ch*0.06, W: cw * 0.46, H: ch * 0.12}
				pt.Fill(bar, fade(catCapInk, alpha), bar.H/2)
			}
		})
	}
}

// catCapTilt is the small tilt a keycap pops out with: up to six degrees either
// way, always the same for one cap.
func catCapTilt(kc CatKeycap) float32 {
	n := uint64(kc.At.UnixNano()) ^ (uint64(len(kc.Key)) * 0x2545F4914F6CDD1D)
	n ^= n >> 33
	return (float32(n%121)/10 - 6)
}

// catEaseOutBack is the pop's ease: most of the way at once, a little past, back.
func catEaseOutBack(u float64) float64 {
	const c1 = 1.70158
	const c3 = c1 + 1
	return 1 + c3*math.Pow(u-1, 3) + c1*math.Pow(u-1, 2)
}

// drawCatStars is the little green star that rises from a key just typed and
// fades, 700 ms.
func drawCatStars(pt *ui.Painter, X, Y func(float32) float32, k float32, keys []CatKeycap, col features.Colors, now time.Time) {
	for _, kc := range keys {
		b, ok := catKeyBoxFor(kc.Key)
		if !ok {
			continue
		}
		age := now.Sub(kc.At.Add(catDropTime))
		if age < 0 || age >= catStarTime {
			continue
		}
		u := float32(age) / float32(catStarTime)
		size := catU * 0.8
		x := b.center().x
		y := b.y0 + (b.y1-b.y0)*0.35 - size*3.4*float32(catEaseOut(float64(u)))
		r := size * 0.5 * (0.5 + 0.65*float32(catEaseOut(float64(u))))
		alpha := min(1, u/0.22) * (1 - u)
		catStar5(pt, X(x), Y(y), r*k, float32(u)*50, fade(col.Online, alpha))
	}
}

// catStar5 fills a five-pointed star of radius r at (cx, cy), turned by deg.
func catStar5(pt *ui.Painter, cx, cy, r, deg float32, c ui.Color) {
	if r <= 0.2 {
		return
	}
	pt.Transform(ui.Rotation(deg), cx, cy, func() {
		p := &ui.Path{}
		for i := 0; i < 10; i++ {
			rad := r
			if i%2 == 1 {
				rad = r * 0.38
			}
			a := -math.Pi/2 + float64(i)*math.Pi/5
			x, y := cx+rad*float32(math.Cos(a)), cy+rad*float32(math.Sin(a))
			if i == 0 {
				p.MoveTo(x, y)
			} else {
				p.LineTo(x, y)
			}
		}
		pt.FillPath(p.Close(), c)
	})
}

// catGlyph is text shaped once for a size: the board draws the same few labels
// every frame.
type catGlyph struct {
	glyphs []ui.Glyph
	width  float32
}

var catGlyphs = struct {
	sync.Mutex
	m map[catGlyphKey]catGlyph
}{m: map[catGlyphKey]catGlyph{}}

type catGlyphKey struct {
	text string
	size float32
}

// catText draws s with its middle at (cx, cy), in the picture's units scaled by k.
func catText(pt *ui.Painter, s string, cx, cy, size float32, k float32, c ui.Color) {
	if s == "" || size <= 0.2 || k <= 0 {
		return
	}
	px := float32(math.Round(float64(size*k*2))) / 2 // shaped per half point, so resizing doesn't shape afresh
	if px < 1 {
		return
	}
	key := catGlyphKey{text: s, size: px}
	catGlyphs.Lock()
	g, ok := catGlyphs.m[key]
	if !ok {
		if len(catGlyphs.m) > 240 {
			catGlyphs.m = map[catGlyphKey]catGlyph{}
		}
		glyphs := ui.Shape(s, ui.Font{Size: px, Weight: 700})
		width := float32(0)
		for _, gl := range glyphs {
			width = max(width, gl.X+gl.Advance)
		}
		g = catGlyph{glyphs: glyphs, width: width}
		catGlyphs.m[key] = g
	}
	catGlyphs.Unlock()
	pt.Glyphs(g.glyphs, cx-g.width/2, cy+px*0.34, c)
}

// catLit is the color a typed key turns: the theme's green, or red for the wrong letter.
func catLit(wrong bool, col features.Colors) ui.Color {
	if wrong {
		return col.Danger
	}
	return col.Online
}
