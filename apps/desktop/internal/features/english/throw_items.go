package english

import (
	"fmt"
	"github.com/egoist/mygo/ui"
	"math"
	"strings"
)

// Paths and colours from english-throw-v2-demo.html; SVG keeps the native
// renderer's gradients, outlines and highlights at every window size.
var throwArt = map[string][]*ui.SVG{
	"egg":    throwSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-55 -55 110 110"><defs><radialGradient id="g" cx="38%" cy="32%" r="65%"><stop stop-color="#fffefb"/><stop offset=".7" stop-color="#f6eede"/><stop offset="1" stop-color="#e3d3b6"/></radialGradient></defs><path d="M0 -48 C30 -48 40 5 38 18 C36 42 16 50 0 50 C-16 50 -36 42 -38 18 C-40 5 -30 -48 0 -48" fill="url(#g)" stroke="#c8b694" stroke-width="3"/><ellipse cx="-13" cy="-20" rx="7" ry="12" transform="rotate(-23 -13 -20)" fill="white" opacity=".9"/></svg>`),
	"tomato": throwSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-55 -55 110 110"><defs><radialGradient id="g" cx="35%" cy="33%" r="68%"><stop stop-color="#f6765c"/><stop offset=".6" stop-color="#dc472d"/><stop offset="1" stop-color="#b3301b"/></radialGradient></defs><ellipse cy="5" rx="47" ry="42" fill="url(#g)"/><ellipse cx="-20" cy="-10" rx="8" ry="13" fill="white" opacity=".45" transform="rotate(-34 -20 -10)"/><g fill="#4c8b3a"><path id="l" d="M0 -37 Q16 -40 24 -33 Q14 -27 0 -29"/><use href="#l" transform="rotate(72 0 -33)"/><use href="#l" transform="rotate(144 0 -33)"/><use href="#l" transform="rotate(216 0 -33)"/><use href="#l" transform="rotate(288 0 -33)"/><path d="M-2.5 -47 h5 v13 h-5z"/></g></svg>`),
	"leaf":   throwSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-55 -55 110 110"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#a6d27a"/><stop offset="1" stop-color="#4f8a37"/></linearGradient></defs><path d="M0 50 C-12 30 -42 20 -36 -10 C-44 -30 -20 -52 0 -48 C20 -52 44 -30 36 -10 C42 20 12 30 0 50" fill="url(#g)"/><g fill="none" stroke="#eef6df" stroke-linecap="round"><path d="M0 46 V-28" stroke-width="7"/><path d="M-20 5 L0 18 L20 5 M-24 -13 L0 0 L24 -13 M-18 -30 L0 -17 L18 -30" stroke-width="3"/></g></svg>`),
	"coffee": throwSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-55 -55 110 110"><defs><linearGradient id="g"><stop stop-color="#fffaf0"/><stop offset="1" stop-color="#ead9bf"/></linearGradient></defs><path d="M30 -4 A14 14 0 0 1 30 24" fill="none" stroke="#b98a5e" stroke-width="7"/><path d="M-32 -14 H32 L24 34 Q0 44 -24 34 Z" fill="url(#g)" stroke="#c8b694" stroke-width="3"/><ellipse cy="-14" rx="32" ry="9" fill="#7a4a2b" stroke="#c8b694" stroke-width="3"/><path d="M-10 -28 Q-1 -36 -10 -46 M10 -28 Q19 -36 10 -46" fill="none" stroke="#aa9682" stroke-width="4" stroke-linecap="round" opacity=".8"/></svg>`),
	"flower": throwSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-55 -55 110 110"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#f9b7cd"/><stop offset="1" stop-color="#e9749c"/></linearGradient><radialGradient id="c"><stop stop-color="#ffe38a"/><stop offset="1" stop-color="#f0b232"/></radialGradient></defs><g fill="url(#g)"><ellipse cy="-27" rx="19" ry="25"/><ellipse cy="-27" rx="19" ry="25" transform="rotate(72)"/><ellipse cy="-27" rx="19" ry="25" transform="rotate(144)"/><ellipse cy="-27" rx="19" ry="25" transform="rotate(216)"/><ellipse cy="-27" rx="19" ry="25" transform="rotate(288)"/></g><circle r="15" fill="url(#c)"/></svg>`),
}

// Same focal offset and outer radius as drawSplat's radial yolk gradient.
var throwYolk = throwSVG(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-30 -30 60 60"><defs><radialGradient id="y" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="34" fx="-8" fy="-10"><stop stop-color="#ffd75a"/><stop offset="1" stop-color="#f0a020"/></radialGradient></defs><circle r="30" fill="url(#y)"/></svg>`)

func gift(item string) bool { return item == "flower" || item == "coffee" }
func itemIcon(c *ui.Context, item string, size float32) {
	ui.Box(c).Size(size, size).IgnoreInput(true).AccessHidden(true).Draw(func(pt *ui.Painter, r ui.Rect) { drawItem(pt, item, r.X+r.W/2, r.Y+r.H/2, r.H*.9, 1) })
}
func drawItem(pt *ui.Painter, item string, x, y, s, a float32) {
	drawRotatedItem(pt, item, x, y, s, 0, a)
}
func drawRotatedItem(pt *ui.Painter, item string, x, y, s, rot, a float32) {
	if variants := throwArt[item]; variants != nil {
		art := variants[int(max(0, min(16, a*16)))]
		pt.Transform(ui.Rotation(rot*180/math.Pi), x, y, func() {
			pt.Image(art, ui.Rect{X: x - s*.55, Y: y - s*.55, W: s * 1.1, H: s * 1.1}, ui.Contain)
		})
	}
}
func dot(pt *ui.Painter, x, y, w, h float32, c ui.Color) {
	// A cubic ellipse, rather than a pill, for petals and yolk.
	var p ui.Path
	rx, ry := w/2, h/2
	p.MoveTo(x+rx, y).CubeTo(x+rx, y+ry*.5523, x+rx*.5523, y+ry, x, y+ry).CubeTo(x-rx*.5523, y+ry, x-rx, y+ry*.5523, x-rx, y).CubeTo(x-rx, y-ry*.5523, x-rx*.5523, y-ry, x, y-ry).CubeTo(x+rx*.5523, y-ry, x+rx, y-ry*.5523, x+rx, y).Close()
	pt.FillPath(&p, c)
}

// Painter.Icon is a monochrome mask. Image preserves the SVG's own colours;
// a small prebuilt opacity palette gives trails/fades without per-frame parsing.
func throwSVG(source string) []*ui.SVG {
	out := make([]*ui.SVG, 17)
	split := strings.Index(source, ">") + 1
	for i := range out {
		raw := source[:split] + fmt.Sprintf(`<g opacity="%.4f">`, float64(i)/16) + strings.TrimSuffix(source[split:], "</svg>") + "</g></svg>"
		out[i] = ui.MustParseSVG([]byte(raw))
	}
	return out
}
