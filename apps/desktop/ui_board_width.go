package main

import (
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The subtask board's width: 340 until the pointer drags its left edge,
// held between 280 and 560. A window too narrow to leave sideMinContent for
// the conversation draws the board smaller without changing what is saved.
const (
	boardWidthDefault = 340
	boardWidthMin     = 280
	boardWidthMax     = 560
)

// defaultBoardWidthFile is ~/.config/heya/board-width, next to the nav width.
func defaultBoardWidthFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "board-width")
}

// boardWidth is the width the owner last chose; 0 is the default.
func (a *App) boardWidth() float32 {
	if a.boardW == 0 {
		return boardWidthDefault
	}
	return a.boardW
}

// boardDrawWidth is how wide the board is drawn in a window w wide: the
// chosen width, cut so the page between the columns keeps sideMinContent,
// but never under boardWidthMin. A narrow window leaves the saved width alone.
func (a *App) boardDrawWidth(w float32) float32 {
	return max(boardWidthMin, min(a.boardWidth(), w-a.navWidth()-sideMinContent))
}

// loadBoardWidth uses the width saved last; none, or one out of range, is
// the default.
func (a *App) loadBoardWidth() {
	if a.boardWidthFile == "" {
		return
	}
	data, err := os.ReadFile(a.boardWidthFile)
	if err != nil {
		return
	}
	w, err := strconv.ParseFloat(strings.TrimSpace(string(data)), 32)
	if err != nil || w < boardWidthMin || w > boardWidthMax {
		return
	}
	a.boardW = float32(w)
}

// boardResizer is the board's left edge, over both the page and the board:
// dragging left widens it, right narrows it, a double click goes back to the
// default; the width is kept once let go. w is the window's content width.
func (a *App) boardResizer(c *ui.Context, w float32) {
	bw := a.boardDrawWidth(w)
	edge := ui.Box(c).Absolute().Right(bw - 3).Top(0).Width(6).FillHeight().Cursor(ui.CursorResizeEW)
	if dx, _, ok := edge.Dragged(); ok && dx != 0 {
		a.boardW = min(max(a.boardWidth()-dx, boardWidthMin), boardWidthMax)
		a.boardWidthDirty = true
	}
	if edge.DoubleClicked() {
		a.boardW = boardWidthDefault
		a.boardWidthDirty = true
	}
	if a.boardWidthDirty && !edge.Pressed() {
		a.boardWidthDirty = false
		a.saveBoardWidth()
	}
}

// saveBoardWidth keeps the width for the next start; a failed save only means
// the next start uses the default.
func (a *App) saveBoardWidth() {
	if a.boardWidthFile == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(a.boardWidthFile), 0o700); err != nil {
		return
	}
	tmp := a.boardWidthFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(strconv.Itoa(int(a.boardWidth()))+"\n"), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.boardWidthFile); err != nil {
		_ = os.Remove(tmp)
	}
}
