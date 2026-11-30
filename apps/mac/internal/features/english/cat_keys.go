package english

// The typing cat's mini keyboard: a real 60% board, 5 rows of 15
// letter keys wide, drawn in the web sample the boss approved (// 「现在这版非常好，上线吧」). All the geometry below is in the sample's 512
// square: the bust picture fills it, its bottom 71.5% cut where the board
// sits, and everything scales with the picture.

const (
	catRefW    float32 = 512
	catSceneW          = catRefW
	catCatPX   float32 = 288 // the sample draws the cat 288 page px wide: 8 page px is 8*512/288 units
	catCutY            = 0.715 * catRefW
	catHeadW           = 0.52 * catRefW // the face's width, 120..388 in the picture
	catBodyW           = 0.40 * catRefW // the body at the cut, 152..358 in the picture
	catKBRatio         = 1.6            // the board is 1.6 times the body at the cut

	catCasePadSide   float32 = 0.45 // the case around the keys, in u
	catCasePadTop    float32 = 0.55
	catCasePadBottom float32 = 0.55
	catTotalU                = 15 + 2*catCasePadSide // the keys are 15u wide
	catKBW                   = catBodyW * catKBRatio
	catU                     = catKBW / catTotalU
	catKBX                   = catRefW/2 - catKBW/2
	catKeyGap                = 0.16 * catU // the air between two caps

	// The case's top edge covers the picture's cut by 8 page px, so no seam
	// shows between the cat and its board.
	catCaseTop  = catCutY - 8*catRefW/catCatPX
	catCaseH    = (catCasePadTop + 5 + catCasePadBottom) * catU
	catKeyTop   = catCaseTop + catCasePadTop*catU
	catKeyLeft  = catKBX + catCasePadSide*catU
	catKeyH     = catU
	catStroke   = 1.7 * catRefW / catCatPX // the caps' and the case's outline
	catSceneH   = catCaseTop + catCaseH
	catCaseR    = 0.5 * catU
	catCapR     = 0.18 * catU
	catSideStep = 0.15 * catU // the pale thickness under a cap
	catSinkY    = 1.5 * catRefW / catCatPX

	// The shoulders: the body's edges 0.08 of the picture's height above the
	// cut (the sample's ?debug=arms dots: x 160 and 350 at y 325).
	catShoulderY = (0.715 - 0.08) * catRefW
	catArmW      = 0.16 * catHeadW
	catArmRimW   = 2 * catRefW / catCatPX
	catPawR      = 0.625 * catU
	catPawStroke = 1.4 * catRefW / catCatPX
	catToeStroke = 1.0 * catRefW / catCatPX
	catPawRestIn = 0.6 * catU
	catPawRestY  = catKeyTop - catPawR
	catSleepIn   = 0.9 * catU
)

var (
	catShoulderL = catPoint{160, catShoulderY}
	catShoulderR = catPoint{350, catShoulderY}
)

// catKeyDef is one key of the board: the id the page sounds it by, its width in
// letter keys, what its cap says (empty for a cap with an icon), and the few
// keys drawn differently: the orange Esc and Enter, the wide named keys, the
// backspace and enter arrows, and the backquote beside Esc.
type catKeyDef struct {
	id     string
	w      float32
	label  string
	orange bool
	wide   bool
	icon   string // "backspace" or "enter"
	sub    string // the little backquote on Esc
}

func catLetterKey(id string) catKeyDef { return catKeyDef{id: id, w: 1, label: id} }

// catKeyboard is the 60% ANSI board row by row, top to bottom: the number row
// with Esc and a 2u backspace, QWERTY with tab and a 1.5u backslash, the home
// row with caps and a 2.25u Enter, the bottom letter row with both shifts, and
// the modifiers around a 6.25u space bar.
var catKeyboard = [][]catKeyDef{
	{
		{id: "esc", w: 1, label: "esc", orange: true, wide: true, sub: "`"},
		catLetterKey("1"), catLetterKey("2"), catLetterKey("3"), catLetterKey("4"),
		catLetterKey("5"), catLetterKey("6"), catLetterKey("7"), catLetterKey("8"),
		catLetterKey("9"), catLetterKey("0"), catLetterKey("-"), catLetterKey("="),
		{id: "backspace", w: 2, icon: "backspace", wide: true},
	},
	{
		{id: "tab", w: 1.5, label: "tab", wide: true},
		catLetterKey("q"), catLetterKey("w"), catLetterKey("e"), catLetterKey("r"),
		catLetterKey("t"), catLetterKey("y"), catLetterKey("u"), catLetterKey("i"),
		catLetterKey("o"), catLetterKey("p"), catLetterKey("["), catLetterKey("]"),
		{id: "backslash", w: 1.5, label: "\\"},
	},
	{
		{id: "caps", w: 1.75, label: "caps", wide: true},
		catLetterKey("a"), catLetterKey("s"), catLetterKey("d"), catLetterKey("f"),
		catLetterKey("g"), catLetterKey("h"), catLetterKey("j"), catLetterKey("k"),
		catLetterKey("l"), catLetterKey(";"), catLetterKey("'"),
		{id: "enter", w: 2.25, orange: true, icon: "enter", wide: true},
	},
	{
		{id: "shift-left", w: 2.25, label: "shift", wide: true},
		catLetterKey("z"), catLetterKey("x"), catLetterKey("c"), catLetterKey("v"),
		catLetterKey("b"), catLetterKey("n"), catLetterKey("m"),
		catLetterKey(","), catLetterKey("."), catLetterKey("/"),
		{id: "shift-right", w: 1.75, label: "shift", wide: true},
		{id: "fn-right", w: 1, label: "fn", wide: true},
	},
	{
		{id: "ctrl-left", w: 1.5, label: "ctrl", wide: true},
		{id: "opt-left", w: 1.25, label: "opt", wide: true},
		{id: "cmd-left", w: 1.25, label: "cmd", wide: true},
		{id: "space", w: 6.25},
		{id: "cmd-right", w: 1.25, label: "cmd", wide: true},
		{id: "opt-right", w: 1.25, label: "opt", wide: true},
		{id: "fn-bottom", w: 1, label: "fn", wide: true},
		{id: "ctrl-right", w: 1.25, label: "ctrl", wide: true},
	},
}

// catKeyBox is a key's cap on the board, in the sample's units.
type catKeyBox struct {
	row    int
	def    catKeyDef
	x0, y0 float32
	x1, y1 float32
}

func (b catKeyBox) center() catPoint { return catPoint{(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2} }

// catKeys is every key on the board, built once.
var catKeys = func() []catKeyBox {
	var out []catKeyBox
	for row, defs := range catKeyboard {
		x := catKeyLeft
		for _, d := range defs {
			out = append(out, catKeyBox{
				row: row, def: d,
				x0: x + catKeyGap/2, x1: x + d.w*catU - catKeyGap/2,
				y0: catKeyTop + float32(row)*catU + catKeyGap/2,
				y1: catKeyTop + float32(row+1)*catU - catKeyGap/2,
			})
			x += d.w * catU
		}
	}
	return out
}()

// catKeyID is the key as the board names it by the key as the page sounds it: a
// letter or a digit, space, back and enter, and the punctuation.
func catKeyID(key string) string {
	switch key {
	case "back":
		return "backspace"
	case "\\":
		return "backslash"
	}
	return key
}

// catKeyBoxFor is the key a page key lands on, and whether the board has it.
func catKeyBoxFor(key string) (catKeyBox, bool) {
	if key == "" {
		return catKeyBox{}, false
	}
	id := catKeyID(key)
	for _, b := range catKeys {
		if b.def.id == id {
			return b, true
		}
	}
	return catKeyBox{}, false
}

// catKeyCenter is where a key's cap is on the board: the paw lands a little
// above it.
func catKeyCenter(key string) (catPoint, bool) {
	b, ok := catKeyBoxFor(key)
	if !ok {
		return catPoint{}, false
	}
	return b.center(), true
}

// catDropPoint is where the paw's middle goes: the key's middle, a fifth of
// the key's height up (the sample's fingertip press).
func catDropPoint(b catKeyBox) catPoint {
	c := b.center()
	return catPoint{c.x, c.y - catKeyH*0.2}
}

// catPawHome is where a paw waits: on the board's dark top edge, its foot on
// the number row's caps' top, a little in from its shoulder.
func catPawHome(p CatPaw) catPoint {
	if p == CatLeft {
		return catPoint{catShoulderL.x + catPawRestIn, catPawRestY}
	}
	return catPoint{catShoulderR.x - catPawRestIn, catPawRestY}
}

// catPawSleep is where a sleeping cat's paw rests: the middle of the board's
// top edge, the two close together.
func catPawSleep(p CatPaw) catPoint {
	if p == CatLeft {
		return catPoint{catRefW/2 - catSleepIn, catPawRestY}
	}
	return catPoint{catRefW/2 + catSleepIn, catPawRestY}
}

// catKeycapText is what a flying keycap says: the letter or digit uppercased,
// ⌫ for backspace, ↵ for enter, and nothing on the long space bar.
func catKeycapText(key string) string {
	switch key {
	case "space":
		return ""
	case "back":
		return "⌫"
	case "enter":
		return "↵"
	}
	if len(key) == 1 {
		if key[0] >= 'a' && key[0] <= 'z' {
			return string(key[0] - 'a' + 'A')
		}
		return key
	}
	return ""
}

// catCapWidth is how wide a flying keycap is: a key and a bit; the space bar's
// is 1.85 times as wide, as the sample draws it.
func catCapWidth(key string) float32 {
	if key == "space" {
		return catCapSize * 1.85
	}
	return catCapSize
}

// catCapSize is the flying keycap's side: 1.3 keys, but no smaller than 5.2% of
// the picture's height.
const catCapSize = max(1.3*catU, 0.052*catRefW)

// catCapTarget is where a keycap comes to rest: above the board's top edge by
// 1.2 key heights, over its own key, a little higher for the top rows so caps
// of neighbouring keys don't hide each other.
func catCapTarget(b catKeyBox) catPoint {
	c := b.center()
	float := (float32(b.row) - 2) * catCapSize * 0.30
	return catPoint{c.x, catCaseTop - catKeyH*1.2 - catCapSize/2 + float}
}
