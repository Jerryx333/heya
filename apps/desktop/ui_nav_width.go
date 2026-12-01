package main

import (
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The left column's width: 320 until the pointer drags its right edge,
// held so the window's narrowest (900) still leaves the right pane room.
const (
	navWidthDefault = 320
	navWidthMin     = 240
	navWidthMax     = 480
)

// defaultNavWidthFile is ~/.config/heya/nav-width, next to the theme.
func defaultNavWidthFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "nav-width")
}

// navWidth is the left column's width now.
func (a *App) navWidth() float32 {
	if a.navW == 0 {
		return navWidthDefault
	}
	return a.navW
}

// loadNavWidth uses the width saved last; none, or one out of range, is
// the default.
func (a *App) loadNavWidth() {
	if a.navWidthFile == "" {
		return
	}
	data, err := os.ReadFile(a.navWidthFile)
	if err != nil {
		return
	}
	w, err := strconv.ParseFloat(strings.TrimSpace(string(data)), 32)
	if err != nil || w < navWidthMin || w > navWidthMax {
		return
	}
	a.navW = float32(w)
}

// navResizer is the column's right edge, over both columns so the right
// one does not cover half of it: dragging it sets the width, a double click
// goes back to the default; the width is kept once let go.
func (a *App) navResizer(c *ui.Context) {
	edge := ui.Box(c).Absolute().Left(a.navWidth() - 3).Top(0).Width(6).FillHeight().Cursor(ui.CursorResizeEW)
	if dx, _, ok := edge.Dragged(); ok && dx != 0 {
		a.navW = min(max(a.navWidth()+dx, navWidthMin), navWidthMax)
		a.navWidthDirty = true
	}
	if edge.DoubleClicked() {
		a.navW = navWidthDefault
		a.navWidthDirty = true
	}
	if a.navWidthDirty && !edge.Pressed() {
		a.navWidthDirty = false
		a.saveNavWidth()
	}
}

// saveNavWidth keeps the width for the next start; a failed save only means
// the next start uses the default.
func (a *App) saveNavWidth() {
	if a.navWidthFile == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(a.navWidthFile), 0o700); err != nil {
		return
	}
	tmp := a.navWidthFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(strconv.Itoa(int(a.navWidth()))+"\n"), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.navWidthFile); err != nil {
		_ = os.Remove(tmp)
	}
}
