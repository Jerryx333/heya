package kit

import (
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Palette is one appearance of a theme: grounds, ink, hairlines and an
// accent kept to primary buttons, switches and badges. Status is a small
// Dot or a shape; everything else is a hairline.
type Palette struct {
	Dark bool

	Ground    ui.Color
	Nav       ui.Color
	Card      ui.Color
	Card2     ui.Color
	Ink       ui.Color
	InkStrong ui.Color
	Ink2      ui.Color
	Ink3      ui.Color

	Line       ui.Color
	ButtonLine ui.Color

	Accent     ui.Color
	AccentSoft ui.Color
	AccentLine ui.Color
	OnAccent   ui.Color
	Sand       ui.Color

	Online ui.Color
	Amber  ui.Color
	Danger ui.Color

	// For the window's theme: rows under the pointer and pressed, the
	// accent under the pointer and pressed, the focus ring, scrollbars.
	Hover, Pressed             ui.Color
	AccentHover, AccentPressed ui.Color
	Focus, Scrollbar           ui.Color
}

// HeyaTheme is one look the owner picks in Settings (「可以做成
// 主题吗？每种都做一下」), light and dark following the system. Text on each
// ground is at least 4.5:1 in the new ones (the design skills' floor).
type HeyaTheme struct {
	Key         string
	Name        func() string
	Light, Dark Palette
	// darkOnly themes have no light look:
	// picking one keeps all of Heya dark, whatever Settings' Mode says;
	// their light is their dark.
	DarkOnly bool
	// emblem is the little pixel picture in the corner of the theme's card
	// in Settings: rows of pixels, '.' empty, 'a' the accent, 'b' amber, 'i'
	// the ink, 'g' the ground.
	Emblem []string
}

// darkTheme is a theme that is only ever dark.
func darkTheme(key string, name func() string, look Palette, emblem ...string) HeyaTheme {
	return HeyaTheme{Key: key, Name: name, Light: look, Dark: look, DarkOnly: true, Emblem: emblem}
}

// ActiveTheme is the theme in use, an index into themes; only the UI
// thread changes it (App.setTheme).
var activeTheme int

// ActiveTheme returns the currently selected theme's index.
func ActiveTheme() int { return activeTheme }

// SetActiveTheme selects a theme by index on the UI thread.
func SetActiveTheme(index int) { activeTheme = index }

func Colors(dark bool) Palette {
	if dark || Themes[activeTheme].DarkOnly {
		return Themes[activeTheme].Dark
	}
	return Themes[activeTheme].Light
}

// ThemeIndex is the theme saved as key, else the first.
func ThemeIndex(key string) int {
	for i, t := range Themes {
		if t.Key == key {
			return i
		}
	}
	return 0
}

// neutral fills a palette from its grounds, ink and accent; the hairlines
// are the line color at.09 and.18 (light.10 and.18), the accent's soft
// layer.12 and line.40, the owner's bubble card2.
func neutral(dark bool, ground, nav, card, card2, ink, inkStrong, ink2, ink3, line, accent, accentHover, onAccent, online, amber, danger, hover, pressed string) Palette {
	a := ui.Hex(accent)
	hairline, button := float32(0.09), float32(0.18)
	if !dark {
		hairline = 0.10
	}
	return Palette{
		Dark: dark, Ground: ui.Hex(ground), Nav: ui.Hex(nav), Card: ui.Hex(card), Card2: ui.Hex(card2),
		Ink: ui.Hex(ink), InkStrong: strongInk(dark, ink, inkStrong), Ink2: ui.Hex(ink2), Ink3: ui.Hex(ink3),
		Line: ui.Hex(line).Alpha(hairline), ButtonLine: ui.Hex(line).Alpha(button),
		Accent: a, AccentSoft: a.Alpha(0.12), AccentLine: a.Alpha(0.40), OnAccent: ui.Hex(onAccent), Sand: ui.Hex(card2),
		Online: ui.Hex(online), Amber: ui.Hex(amber), Danger: ui.Hex(danger),
		Hover: ui.Hex(hover), Pressed: ui.Hex(pressed), AccentHover: ui.Hex(accentHover), AccentPressed: ui.Hex(accentHover),
		Focus: a.Alpha(0.55), Scrollbar: ui.Hex(ink2).Alpha(0.35),
	}
}

// strongInk is the titles' ink: in the dark the body's own, since bold
// large type in a brighter ink glares.
func strongInk(dark bool, ink, inkStrong string) ui.Color {
	if dark {
		return ui.Hex(ink)
	}
	return ui.Hex(inkStrong)
}

// warmPalette adapts the shared design tokens without changing palette's API.
// Hover/press mix in sRGB, matching index.html's interactive rule.
func warmPalette(dark bool) Palette {
	t := tokenLight
	hover, press, focus := float32(tokenLightHoverMix), float32(tokenLightPressMix), float32(tokenLightFocusAlpha)
	lineAlpha := float32(0.35) // accent outlines, as before: tokens have no accent-line yet
	if dark {
		t = tokenDark
		hover, press, focus = tokenDarkHoverMix, tokenDarkPressMix, tokenDarkFocusAlpha
		lineAlpha = 0.40
	}
	return Palette{
		Dark: dark, Ground: t.Ground, Nav: t.Nav, Card: t.Card, Card2: t.Card2,
		// Titles: a step darker than the body in light, a step dimmer in dark.
		Ink: t.Text, InkStrong: t.TextStrong, Ink2: t.Text2, Ink3: t.Text3,
		Line: t.Line, ButtonLine: t.Edge, Accent: t.Accent, AccentSoft: t.AccentSoft,
		AccentLine: t.Accent.Alpha(lineAlpha), OnAccent: t.OnAccent,
		Sand:   t.Card2, // the owner's bubble: no sand token, it is a second-level surface like card2
		Online: t.Online, Amber: t.Warning, Danger: t.Danger,
		Hover: t.Card2.Mix(t.Text, hover), Pressed: t.Card2.Mix(t.Text, press),
		AccentHover: t.Accent.Mix(t.Text, hover), AccentPressed: t.Accent.Mix(t.Text, press),
		Focus: t.Accent.Alpha(focus), Scrollbar: t.Text3.Alpha(0.35), // no scrollbar token: the faint ink, as translucent as before
	}
}

var Themes = []HeyaTheme{
	{
		// Warm: the paper look Heya began with, terracotta accent.
		Key: "warm", Name: locales.ThemeWarm,
		Light: warmPalette(false),
		Dark:  warmPalette(true),
	},
	{
		// Indigo: graphite and a low indigo, as the iOS App.
		Key: "indigo", Name: locales.ThemeIndigo,
		Light: neutral(false, "#F5F6F8", "#EDEFF2", "#FFFFFF", "#ECEEF2", "#1E2228", "#15181D", "#4F5764", "#636B78", "#1E2838", "#4A5AA8", "#3F4E96", "#FFFFFF", "#4A5AA8", "#8C6418", "#A93D4C", "#E4E7EC", "#DCE0E6"),
		Dark:  neutral(true, "#14161A", "#111316", "#181B20", "#22262D", "#C9CED6", "#DDE1E7", "#A7AEB8", "#868D97", "#BECDE1", "#93A3DC", "#A5B3E4", "#14161A", "#93A3DC", "#D4B27A", "#D98E9C", "#282C34", "#2E333C"),
	},
	{
		// Mist: neutral graphite and Anthropic's mist blue.
		Key: "mist", Name: locales.ThemeMist,
		Light: neutral(false, "#F6F6F7", "#EEEEF0", "#FFFFFF", "#EDEDEF", "#1E1F22", "#141517", "#52555B", "#66696F", "#000000", "#376896", "#2F5B84", "#FFFFFF", "#376896", "#8A6416", "#A8433F", "#E6E6E9", "#DEDEE2"),
		Dark:  neutral(true, "#1C1D20", "#18191B", "#232428", "#2B2D31", "#D4D6DA", "#E6E7EA", "#ACAFB5", "#93969D", "#FFFFFF", "#6A9BCC", "#7DAAD6", "#16171A", "#6A9BCC", "#D2AE6E", "#D98A8A", "#323439", "#383A3F"),
	},
	{
		// Slate: cool blue-grey and a grey teal.
		Key: "slate", Name: locales.ThemeSlate,
		Light: neutral(false, "#F3F5F8", "#EBEEF2", "#FFFFFF", "#E8ECF1", "#1B222B", "#12171D", "#4C5766", "#606B7A", "#1E2A3A", "#2A6A7B", "#225A69", "#FFFFFF", "#2A6A7B", "#8A6416", "#A93D4C", "#E1E6EC", "#D9DFE6"),
		Dark:  neutral(true, "#191E25", "#161A20", "#1F252D", "#272E38", "#CDD4DE", "#E0E5EC", "#A3ADBA", "#8D98A6", "#BED2EB", "#7DB4C4", "#90C2D0", "#191E25", "#7DB4C4", "#D2AE6E", "#D98E9C", "#2D3540", "#333B47"),
	},
	{
		// Mono: graphite only; color is left to errors and warnings.
		Key: "mono", Name: locales.ThemeMono,
		Light: neutral(false, "#F6F6F6", "#EEEEEE", "#FFFFFF", "#EDEDED", "#1F1F21", "#141415", "#535357", "#67676C", "#000000", "#2A2A2D", "#3A3A3E", "#FFFFFF", "#4F6A8C", "#8A6416", "#A8433F", "#E6E6E6", "#DEDEDE"),
		Dark:  neutral(true, "#1E1E20", "#1A1A1C", "#252527", "#2D2D30", "#D6D6D8", "#E8E8EA", "#ADADB1", "#95959A", "#FFFFFF", "#D9DBDF", "#E6E8EB", "#1E1E20", "#8FA8C8", "#D2AE6E", "#D98A8A", "#333336", "#39393C"),
	},
	{
		// Night Violet: the website's violet graph, with a light lavender palette.
		Key: "orchestra", Name: locales.ThemeNightViolet,
		Light: neutral(false, "#F7F5FC", "#EFEBF7", "#FFFFFF", "#EBE6F5", "#29233A", "#1D1732", "#504763", "#605671", "#3F3A57", "#6142A3", "#503486", "#FFFFFF", "#356450", "#79551D", "#A33150", "#E4DDF1", "#DCD3EC"),
		Dark:  neutral(true, "#151521", "#12121D", "#201E32", "#2C2942", "#DED8F2", "#DED8F2", "#BEB5D8", "#AEA5C9", "#D1C2FF", "#C5B4FF", "#DACFEF", "#1D1732", "#9DCDB7", "#DCB778", "#F19DB4", "#352F4D", "#3F3A57"),
	},
	// The dark-only themes after Mayoi's: a look each, no light
	// one. Ink about 9.5:1 on the ground like Warm's dark, no green.
	darkTheme("purplegold", locales.ThemePurpleGold,
		neutral(true, "#1B1626", "#171320", "#221C2F", "#2A2339", "#C2B9D0", "#C2B9D0", "#A99FBB", "#9488A8", "#E8DCFF", "#D6B25E", "#E0BF70", "#1B1626", "#8FB0D8", "#E0A85A", "#E08A96", "#322A42", "#3A3149"),
		"a.a.a.a", "aaaaaaa", "abaaaba", "aaaaaaa"),
	darkTheme("pumpkin", locales.ThemePumpkin,
		neutral(true, "#1C1611", "#18130E", "#241D16", "#2D241C", "#C8BBA9", "#C8BBA9", "#AE9F8C", "#998A77", "#FFE6C8", "#E58A3A", "#EC9A50", "#1C1611", "#9DB4D0", "#D9B25A", "#E0806E", "#362B21", "#3E3227"),
		"...b...", ".aaaaa.", "agaaaga", "aaaaaaa", "aagggaa", ".aaaaa."),
	darkTheme("potion", locales.ThemePotion,
		neutral(true, "#15142A", "#121124", "#1C1A33", "#24213F", "#BDB9D6", "#BDB9D6", "#A6A0C8", "#918AB6", "#DCD6FF", "#B394F0", "#C2A7F5", "#15142A", "#8FC0D8", "#D9B06A", "#E58FA8", "#2B2849", "#332F52"),
		"..a.b..", ".b...a.", "iiiiiii", ".aaaaa.", ".aaaaa.", "..aaa.."),
	darkTheme("bloodmoon", locales.ThemeBloodMoon,
		neutral(true, "#1A1215", "#160F12", "#22181C", "#2B1F24", "#C8BABD", "#C8BABD", "#B09DA2", "#9C878D", "#FFD8DE", "#E0606C", "#E8767F", "#1A1215", "#9DB4D0", "#D9AE6A", "#F08A70", "#33252A", "#3B2B31"),
		"..aaa..", ".aaaaa.", "aaaagaa", "aaaaaaa", ".aaaaa.", "..aaa.."),
	darkTheme("abyss", locales.ThemeAbyss,
		neutral(true, "#0F1724", "#0C131E", "#15202F", "#1C293A", "#B3C0CF", "#B3C0CF", "#9DAEC2", "#8899AF", "#CFE3FF", "#5EB8D8", "#78C6E2", "#0F1724", "#8FB5E0", "#D6B06A", "#E58F95", "#223244", "#293A4E"),
		".......", "a..aaa.", "aaaaaga", "aaaaaaa", "a..aaa.", "......."),
	// Christmas: pine near black, cranberry
	// buttons, gold; the green stays in the ground, never a button.
	darkTheme("christmas", locales.ThemeChristmas,
		neutral(true, "#121A16", "#0F1612", "#18221D", "#1F2A24", "#BEC2B6", "#BEC2B6", "#A3AA9E", "#8F978A", "#E8F5EC", "#EC706C", "#F08480", "#121A16", "#9DB4D0", "#DDB45E", "#F0906E", "#26322B", "#2D3A32"),
		".b...b.", "..b.b..", "aaabaaa", "bbbbbbb", "aaabaaa", "aaabaaa"),
}

// UsePalette sets the window's theme to the active palette and returns it.
func UsePalette(c *ui.Context) Palette {
	base := c.Theme()
	p := Colors(base.Dark)
	theme := *base
	theme.Background = p.Ground
	theme.Surface = p.Card2
	theme.SurfaceHover = p.Hover
	theme.SurfacePressed = p.Pressed
	theme.Border = p.Line
	theme.Text = p.Ink
	theme.TextMuted = p.Ink2
	theme.Accent = p.Accent
	theme.AccentHover = p.AccentHover
	theme.AccentPressed = p.AccentPressed
	theme.AccentText = p.OnAccent
	theme.Danger = p.Danger
	theme.Warning = p.Amber
	theme.Success = p.Online
	theme.Selection = p.AccentSoft
	theme.Focus = p.Focus
	theme.Scrollbar = p.Scrollbar
	theme.Radius = 10
	theme.Spacing = 4
	theme.FontSize = FontBody
	c.SetTheme(&theme)
	return p
}

// OutlineButton is a secondary action: a thin outline, no fill.
func OutlineButton(c *ui.Context, label string) ui.Element {
	return outlinedButton(c, label, 6, 14)
}

// CompactOutlineButton leaves 4pt above and below the label and 12pt on
// either side so the outline has room in compact rows and toolbars.
func CompactOutlineButton(c *ui.Context, label string) ui.Element {
	return outlinedButton(c, label, 4, 12)
}

func outlinedButton(c *ui.Context, label string, vertical, horizontal float32) ui.Element {
	p := Colors(c.Theme().Dark)
	button := ui.Button(c, label).
		Background(ui.Color{}).
		Border(1, p.ButtonLine).
		TextColor(p.Ink).
		FontSize(FontBody).
		Padding(vertical, horizontal).
		Radius(RadiusControl)
	return PressFeedback(c, button)
}

// QuietButton is an unframed icon action (✕, ‹, or ›).
func QuietButton(c *ui.Context, label string) ui.Element {
	p := Colors(c.Theme().Dark)
	button := ui.Button(c, label).
		Background(ui.Color{}).
		Border(0, ui.Color{}).
		TextColor(p.Ink2).
		FontSize(FontBody).
		Padding(2, 6).
		Radius(RadiusControl)
	return PressFeedback(c, button)
}

// RetryButton is Retry on a failed attachment: framed in the accent color,
// so that it reads as a button beside the thumbnail.
func RetryButton(c *ui.Context) ui.Element {
	p := Colors(c.Theme().Dark)
	button := ui.Button(c, locales.ThemeRetry()).
		Background(ui.Color{}).
		Border(1, p.Accent).
		TextColor(p.Accent).
		FontSize(FontBody).
		Padding(3, 9).
		Radius(RadiusControl)
	return PressFeedback(c, button)
}

var IconCross = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg>`))

// RemoveBadge is × as a dark disc over an attachment's top right corner.
func RemoveBadge(c *ui.Context) ui.Element {
	p := Colors(c.Theme().Dark)
	badge := ui.ButtonBase(c).
		Absolute().Top(-8).Right(-8).
		Size(20, 20).Radius(10).Center().
		Background(p.Ink).
		Border(1.5, p.Card).
		TextColor(p.Card)
	badge.Children(func() { ui.Icon(c, IconCross).FontSize(10) })
	return badge
}

// AccentTextButton is a small action in the accent color, for "查看".
func AccentTextButton(c *ui.Context, label string) ui.Element {
	p := Colors(c.Theme().Dark)
	button := ui.Button(c, label).
		Background(ui.Color{}).
		Border(0, ui.Color{}).
		TextColor(p.Accent).
		FontSize(FontBody).
		Padding(2, 6).
		Radius(RadiusControl)
	return PressFeedback(c, button)
}

// PrimaryButton is the one solid terracotta action of a card or form.
func PrimaryButton(c *ui.Context, label string) ui.Element {
	// 1 more padding than OutlineButton, which has a 1px border: side by side
	// they are one height ( 细节普查: 28 against 30). Not a clear border:
	// in a window not active mygo gives it the theme's border.
	return PressFeedback(c, ui.PrimaryButton(c, label).FontSize(FontBody).Padding(7, 15).Radius(RadiusControl))
}

// IconButton is a button showing only an SVG, named for assistive
// technology.
func IconButton(c *ui.Context, icon *ui.SVG, label string) ui.Element {
	p := Colors(c.Theme().Dark)
	button := ui.Button(c, "").
		Label(label).
		Tooltip(label).
		Background(ui.Color{}).
		Border(0, ui.Color{}).
		TextColor(p.Ink2).
		Padding(6).
		Radius(RadiusControl)
	button.Children(func() { ui.Icon(c, icon).FontSize(16) })
	return PressFeedback(c, button)
}

// FieldInput is a single-line field on the card color.
func FieldInput(c *ui.Context, value *string, placeholder string) ui.Element {
	p := Colors(c.Theme().Dark)
	return ui.TextInput(c, value).
		Placeholder(placeholder).
		Background(p.Card).
		Border(1, p.ButtonLine).
		Radius(RadiusControl).
		Padding(6, 10).
		FontSize(FontBody)
}

// Corners, kept small,
// as the iPhone's Metrics: a card, box, dialog, menu or multi-line field; a
// control in one or on its own, a button, chip, tab, field or icon square.
// Tags stay at 5 and dots and avatars round.
const (
	RadiusBox     = 8
	RadiusControl = 6
)

// InsetRing draws the focus ring inside a row instead of around it: rows sit
// flush in a clipped group or a menu, where a ring around them is cut off or
// runs into the next row.
func InsetRing(row ui.Element, radius float32) ui.Element {
	visible := row.FocusVisible()
	return row.FocusRing(false).DrawOver(func(p *ui.Painter, r ui.Rect) {
		if visible {
			// Painter.FocusRing strokes 3 points outside the box it is given.
			const in = 4
			p.FocusRing(ui.Rect{X: r.X + in, Y: r.Y + in, W: r.W - 2*in, H: r.H - 2*in},
				[4]float32{radius, radius, radius, radius})
		}
	})
}

// FieldArea is a multi-line field on the card color, growing with its text.
func FieldArea(c *ui.Context, value *string, placeholder string, min, maxLines int) ui.Element {
	p := Colors(c.Theme().Dark)
	return ui.TextArea(c, value).
		Placeholder(placeholder).
		Lines(min, maxLines).
		Background(p.Card).
		Border(1, p.ButtonLine).
		Radius(RadiusBox).
		Padding(8, 10).
		FontSize(FontBody)
}

// The seven type sizes every text in Heya uses ( 统一设计稿「7 档字号」,
//): caption, body, emphasis, section, title, display and
// the big number. Icons keep their own sizes; they are not text.
// TestTypeTiers keeps every text on them.
const (
	FontCaption  = 11
	FontBody     = 13
	FontEmphasis = 15
	FontSection  = 17
	FontTitle    = 21
	FontDisplay  = 27
	FontNumber   = 29
)

// MonoText is a time, a directory or a preview: monospaced, quiet.
func MonoText(c *ui.Context, text string, size float32) ui.Element {
	p := Colors(c.Theme().Dark)
	return ui.Text(c, text).Font("monospace").FontSize(size).TextColor(p.Ink2)
}

// Dot is a status dot: the only place a state shows in color.
func Dot(c *ui.Context, color ui.Color, size float32) ui.Element {
	return ui.Box(c).Size(size, size).Radius(size / 2).Background(color)
}

// TagText is Heya's one tag ( 统一设计稿「Tag」): a word or two in
// the caption size, in a box of the controls' corner, the same padding and
// a hairline edge, every kind only its colors: a card's source, a state, a
// key, a count. An empty edge or ground leaves it clear. A state that is
// the owner's turn adds Bold.
func TagText(c *ui.Context, text string, ink, ground, edge ui.Color) ui.Element {
	return ui.Text(c, text).FontSize(FontCaption).TextColor(ink).Background(ground).
		Padding(1, 6).Radius(RadiusControl).Border(1, edge).SingleLine()
}

// Tag is a small muted label, as the source of a card.
func Tag(c *ui.Context, text string) ui.Element {
	p := Colors(c.Theme().Dark)
	return TagText(c, text, p.Ink2, p.Card2, ui.Color{})
}
