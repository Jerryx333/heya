package today

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

const todayStep = 2 * math.Pi / 96

// Geometry uses the C1 SVG's 510 × 500 coordinate space, scaled uniformly.
func todayPoint(radius, angle float64) (float32, float32) {
	return float32(255 + radius*math.Sin(angle)), float32(250 - radius*math.Cos(angle))
}

func todayGeometry(r ui.Rect) (scale, x, y float32) {
	scale = min(r.W/510, r.H/500)
	return scale, r.X + (r.W-510*scale)/2, r.Y + (r.H-500*scale)/2
}

// A physical gap belongs to neither cell. The same radii/gap are used to paint.
func todayHit(x, y float32, r ui.Rect, rings int) (ring, cell int, ok bool) {
	s, ox, oy := todayGeometry(r)
	if s <= 0 {
		return 0, 0, false
	}
	dx, dy := float64((x-ox)/s-255), float64((y-oy)/s-250)
	radius := math.Hypot(dx, dy)
	ring = int(math.Round((207 - radius) / 20))
	if ring < 0 || ring >= rings || math.Abs(radius-(207-float64(ring)*20)) > 5 {
		return 0, 0, false
	}
	angle := math.Mod(math.Atan2(dx, -dy)+2*math.Pi, 2*math.Pi)
	cell = min(95, int(angle/todayStep))
	inside := angle - float64(cell)*todayStep
	gap := .5 / (207 - float64(ring)*20)
	return ring, cell, inside >= gap && inside <= todayStep-gap
}

func todayHasWork(v heyaapi.TodayView) bool {
	for _, ring := range v.Rings {
		for _, ms := range ring.Cells {
			if ms > 0 {
				return true
			}
		}
	}
	return false
}

func todayRings(v heyaapi.TodayView) []heyaapi.TodayRing {
	rings := slices.Clone(v.Rings)
	if len(rings) == 0 {
		rings = []heyaapi.TodayRing{{Key: "heya", Name: "Heya"}}
	}
	slices.SortStableFunc(rings, func(a, b heyaapi.TodayRing) int {
		if a.Key == "heya" {
			if b.Key == "heya" {
				return 0
			}
			return -1
		}
		if b.Key == "heya" {
			return 1
		}
		if todayTotal(a) > todayTotal(b) {
			return -1
		}
		if todayTotal(a) < todayTotal(b) {
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	return rings
}

func todayTotal(r heyaapi.TodayRing) (total float64) {
	for _, ms := range r.Cells {
		total += ms
	}
	return
}
func todayCell(values []float64, cell int) float64 {
	if cell >= 0 && cell < len(values) {
		return values[cell]
	}
	return 0
}
func todayLevel(ms float64, levels []float64) int {
	if ms <= 0 || len(levels) != 3 {
		return 0
	}
	for i, q := range levels {
		if ms <= q {
			return i + 1
		}
	}
	return 4
}

func todayHeat(p kit.Palette) []ui.Color {
	if p.Dark {
		return []ui.Color{p.Card2, p.Accent.Alpha(.22), p.Accent.Alpha(.45), p.Accent.Alpha(.7), p.Accent}
	}
	return []ui.Color{ui.Hex("#e5e5e5"), ui.Hex("#f6ddd5"), ui.Hex("#e7aa97"), ui.Hex("#d97759"), ui.Hex("#bb4a2a")}
}

func todayPeriod(cell int) string {
	minutes := cell * 15
	return fmt.Sprintf("%02d:%02d–%02d:%02d", minutes/60, minutes%60, (minutes+15)/60, (minutes+15)%60)
}

func todayTip(r heyaapi.TodayRing, cell int) string {
	name := todayName(r.Key, r.Name)
	ms, wait := todayCell(r.Cells, cell), todayCell(r.Wait, cell)
	header := name + " · " + todayPeriod(cell)
	if ms <= 0 && (r.Key != "heya" || wait <= 0) {
		return header + " · " + locales.TodayNoWork()
	}
	lines := []string{header, locales.TodayWorked(fmt.Sprint(int(math.Round(ms / 60000))))}
	if cell < len(r.Tasks) && len(r.Tasks[cell]) > 0 {
		tasks := make([]string, len(r.Tasks[cell]))
		for i, id := range r.Tasks[cell] {
			tasks[i] = fmt.Sprintf("#%d", id)
		}
		lines = append(lines, locales.TodayTasks(strings.Join(tasks, locales.CommonListSeparator())))
	}
	if cell >= 0 && cell < len(r.OtherTasks) && r.OtherTasks[cell] > 0 {
		lines = append(lines, locales.TodayOtherTasks(r.OtherTasks[cell]))
	}
	if r.Key == "heya" && wait > 0 {
		lines = append(lines, locales.TodayApproval(fmt.Sprint(int(math.Round(wait/60000)))))
	}
	return strings.Join(lines, "\n")
}

// Each cell has a focusable native element, a polar hit shape and a native
// tooltip (mygo shows tooltips on keyboard focus as well as hover).
func todayClock(c *ui.Context, v heyaapi.TodayView, now time.Time) {
	p := kit.Colors(c.Theme().Dark)
	rings, heat, work := todayRings(v), todayHeat(p), todayHasWork(v)
	ui.Box(c).FillWidth().MaxWidth(440).AspectRatio(510.0/500).Margin(0, ui.Auto).Children(func() {
		ui.Box(c).Absolute().Fill().Draw(func(painter *ui.Painter, rect ui.Rect) {
			todayPaintClock(painter, rect, p, rings, v.Levels, heat, now, work)
		})
		for ri, ring := range rings {
			for cell := range 96 {
				tip := todayTip(ring, cell)
				e := ui.Box(c).Key(fmt.Sprintf("today/%s/%d", ring.Key, cell)).Absolute().Fill().Focusable().FocusRing(false).Label(tip).
					HitTest(func(x, y float32, rect ui.Rect) bool {
						r, n, ok := todayHit(x, y, rect, len(rings))
						return ok && r == ri && n == cell
					}).Tooltip(tip)
				if e.Focused() || e.Hovered() {
					e.Draw(func(painter *ui.Painter, rect ui.Rect) {
						path := todayArc(rect, ri, cell)
						s, _, _ := todayGeometry(rect)
						painter.StrokePath(path, 12*s, p.Ink.Alpha(.65))
						painter.StrokePath(path, 8*s, heat[todayLevel(todayCell(ring.Cells, cell), v.Levels)])
						if work && ring.Key == "heya" && todayCell(ring.Wait, cell) > 0 {
							todayHatch(painter, rect, ri, cell, p.Ink.Alpha(.65))
						}
					})
				}
			}
		}
		// The design used 10 SVG units (~9 points); 11 points keeps ring names readable.
		for i, ring := range rings {
			ui.Text(c, todayName(ring.Key, ring.Name)+" "+todayDuration(todayTotal(ring))).FontSize(kit.FontCaption).TextColor(p.Ink).
				Background(p.Card).Absolute().RightPercent(50.6).TopPercent(float32(250-(207-i*20)-16) / 5).SingleLine()
		}
		for i, label := range []string{"00", "06", "12", "18"} {
			x, y := todayPoint(242, float64(i)*math.Pi/2)
			ui.Text(c, label).FontSize(kit.FontEmphasis).FontWeight(600).TextColor(p.Ink).Absolute().Width(28).TextAlign(ui.Center).LeftPercent(x/510*100).Margin(0, 0, 0, -14).TopPercent((y - 9) / 5)
		}
		ui.Column(c).Absolute().LeftPercent(20).TopPercent(44).WidthPercent(60).Gap(3).AlignItems(ui.Center).Children(func() {
			if !work {
				ui.Text(c, locales.TodayEmpty()).FontSize(kit.FontCaption).TextColor(p.Ink2).TextAlign(ui.Center)
				return
			}
			if v.Busiest != nil {
				todaySmall(c, locales.TodayBusiest()).FontSize(kit.FontCaption)
				ui.Text(c, todayPeriod(v.Busiest.Cell)).FontSize(kit.FontBody).Bold().TextColor(p.Ink)
				todaySmall(c, locales.TodayCombined(fmt.Sprint(int(math.Round(v.Busiest.Ms/60000))))).FontSize(kit.FontCaption)
			}
		})
		angle := todayNowAngle(now)
		x, y := todayPoint(235, angle)
		ui.Text(c, locales.TodayNow(now.Format("15:04"))).FontSize(kit.FontCaption).TextColor(p.Accent).Background(p.Card).
			Absolute().LeftPercent(max(0, min(78, x/510*100-12))).TopPercent(max(2, min(95, y/5))).SingleLine()
	})
}

func todayNowAngle(now time.Time) float64 {
	return float64(now.Hour()*3600+now.Minute()*60+now.Second()) / 86400 * 2 * math.Pi
}

func todayArc(rect ui.Rect, ring, cell int) *ui.Path {
	s, ox, oy := todayGeometry(rect)
	r := float64(207 - ring*20)
	start, end := float64(cell)*todayStep+.5/r, float64(cell+1)*todayStep-.5/r
	x0, y0 := todayPoint(r, start)
	x1, y1 := todayPoint(r, end)
	k := float32(4.0 / 3 * math.Tan((end-start)/4) * r)
	var path ui.Path
	path.MoveTo(ox+s*x0, oy+s*y0).CubeTo(
		ox+s*(x0+k*float32(math.Cos(start))), oy+s*(y0+k*float32(math.Sin(start))),
		ox+s*(x1-k*float32(math.Cos(end))), oy+s*(y1-k*float32(math.Sin(end))), ox+s*x1, oy+s*y1)
	return path.Cap(ui.ButtCap)
}

func todayPaintClock(painter *ui.Painter, rect ui.Rect, p kit.Palette, rings []heyaapi.TodayRing, levels []float64, heat []ui.Color, now time.Time, work bool) {
	s, ox, oy := todayGeometry(rect)
	for hour := range 24 {
		angle := float64(hour) * math.Pi / 12
		end, width := 225.0, float32(1)
		if hour%6 == 0 {
			end, width = 229, 2
		}
		x0, y0 := todayPoint(218, angle)
		x1, y1 := todayPoint(end, angle)
		todayLine(painter, ox+s*x0, oy+s*y0, ox+s*x1, oy+s*y1, width*s, p.Line)
	}
	for ri, ring := range rings {
		for cell := range 96 {
			path := todayArc(rect, ri, cell)
			painter.StrokePath(path, 10*s, heat[todayLevel(todayCell(ring.Cells, cell), levels)])
			if work && ring.Key == "heya" && todayCell(ring.Wait, cell) > 0 {
				// Clip diagonal strokes against the actual arc band, so no stripe
				// leaks into a neighboring cell or the spaces between rings.
				todayHatch(painter, rect, ri, cell, p.Ink.Alpha(.65))
			}
		}
	}
	angle := todayNowAngle(now)
	x0, y0 := todayPoint(62, angle)
	x1, y1 := todayPoint(216, angle)
	var hand ui.Path
	hand.MoveTo(ox+s*x0, oy+s*y0).LineTo(ox+s*x1, oy+s*y1).Dash(0, 4*s, 3*s)
	painter.StrokePath(&hand, 1.5*s, p.Accent)
}

func todayHatch(p *ui.Painter, rect ui.Rect, ring, cell int, ink ui.Color) {
	s, ox, oy := todayGeometry(rect)
	r := float64(207 - ring*20)
	start, end := float64(cell)*todayStep+.5/r, float64(cell+1)*todayStep-.5/r
	var band ui.Path
	// Short polygon edges approximate the 3.5-degree band to far below a pixel.
	for i := range 5 {
		x, y := todayPoint(r+5, start+(end-start)*float64(i)/4)
		if i == 0 {
			band.MoveTo(ox+x*s, oy+y*s)
		} else {
			band.LineTo(ox+x*s, oy+y*s)
		}
	}
	for i := 4; i >= 0; i-- {
		x, y := todayPoint(r-5, start+(end-start)*float64(i)/4)
		band.LineTo(ox+x*s, oy+y*s)
	}
	band.Close()
	b := band.Bounds()
	p.ClipPath(&band, func() {
		for x := b.X - b.H; x < b.X+b.W; x += 5 * s {
			todayLine(p, x, b.Y+b.H, x+b.H, b.Y, 1.2*s, ink)
		}
	})
}

func todayLegend(c *ui.Context, levels []float64) {
	if len(levels) != 3 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Justify(ui.End).Gap(5).AlignItems(ui.Center).Wrap().Children(func() {
		todaySmall(c, locales.TodayLegend())
		for _, ink := range todayHeat(p) {
			ui.Box(c).Size(14, 14).Radius(2).Background(ink).Border(1, p.Line)
		}
		todaySmall(c, locales.TodayMore())
	})
	// Durations stay in whole seconds/minutes even for fractional quartiles.
	ranges := []string{locales.TodayNoWork(), locales.TodayBelow(todayDuration(levels[0])), todayDuration(levels[0]) + "–" + todayDuration(levels[1]), todayDuration(levels[1]) + "–" + todayDuration(levels[2]), locales.TodayAbove(todayDuration(levels[2]))}
	todaySmall(c, strings.Join(ranges, "  ·  ")).FontSize(kit.FontCaption).FillWidth().TextAlign(ui.End)
}

func todayLine(p *ui.Painter, x0, y0, x1, y1, width float32, ink ui.Color) {
	var line ui.Path
	line.MoveTo(x0, y0).LineTo(x1, y1).Cap(ui.ButtCap)
	p.StrokePath(&line, width, ink)
}
