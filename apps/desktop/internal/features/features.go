// Package features is what a feature module gets from Heya on the Mac
// (docs/design/app.md「功能模块」): its own service on this Mac, through
// heya, signed as everything else, and the look. A feature uses this and
// mygo's ui, nothing of the chat, the tasks or the app's state; boundary_test.go
// checks that, as scripts/feature-boundary.ts does for the iPhone.
package features

import (
	"context"
	"errors"
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

// Context is a feature's way to its service and to the window. Get and Post
// block; call them from Run, and bring what they read back with Update.
type Context struct {
	Get  func(ctx context.Context, path string) ([]byte, error)
	Post func(ctx context.Context, path string, body []byte) ([]byte, error)
	// Run runs fn off the main thread; Update runs fn on it and builds a frame.
	Run    func(fn func())
	Update func(fn func())
	// Open shows the feature's page (its right column for a RightPane one),
	// from the main thread; for an Overlay's click.
	Open func()
	// WindowKey reports the host window, not a settings window or flyout.
	WindowKey func() bool
	// Present reports that someone is at this Mac and looking at Heya: the
	// app is frontmost, a window has the keyboard, input in the last 2 minutes.
	// The host supplies it, so a feature package does not link the app runtime.
	Present func(*ui.Context) bool
	// InputIdle reports seconds since the last keyboard/mouse input and whether
	// the screen is locked. The host supplies it so a feature package
	// does not link CoreGraphics or purego; nil/unavailable means treat as recent input.
	InputIdle func() (idleSeconds float64, locked bool)
}

// Overlay is a page that also draws over the whole window and hears the
// live frames its Feature.Events names (: someone's egg hitting it,
// whichever page is open). Event comes on the main thread; Overlay is drawn
// last in every frame of the main window, the window hidden drawing none.
type Overlay interface {
	Event(name string, data []byte)
	Overlay(c *ui.Context, colors Colors)
}

// Colors are the window's theme, as the feature draws with it.
// The corner radii of Heya's boxes, the same two
// numbers as the iPhone's Metrics: cards, frames and fields 8; the small
// buttons, keys and icon squares inside them 6. Dots and round keys keep
// their own.
const (
	BoxRadius     = 8
	ControlRadius = 6
)

type Colors struct {
	Ground, Card, Line, ButtonLine ui.Color
	Ink, InkStrong, Ink2, Ink3     ui.Color
	Accent, OnAccent, Danger       ui.Color
	// Card2, Nav, Online and Amber since: a key's or a bar's ground, a
	// right answer's green, a long streak's amber.
	Card2, Nav, Online, Amber ui.Color
}

// Page is a feature's page in the right column. Shown comes each time the
// owner opens it, Hidden when they leave it.
type Page interface {
	View(c *ui.Context, colors Colors)
	Shown()
	Hidden()
}

// Feature is one built into Heya: its name in heya's app.plugins, its row in
// the left column's Apps group, and its page.
type Feature struct {
	Name          string
	Title, Detail func() string
	Icon          *ui.SVG
	New           func(Context) Page
	// Top puts the Apps group under New task and 要事, not at the column's
	// end; RightPane opens the page in a column of its own at the window's
	// right, the task or page chosen on the left staying as it is (	// 2026-11-06「我可以边干任务边学习」). Where a feature sits is its own
	// say, never the shell's.
	Top, RightPane bool
	// Events are the live frames its page (an Overlay) hears; the page is
	// made for the first one even if never opened.
	Events []string
}

// ErrBadAnswer is a service's answer not in the shape the feature reads.
var ErrBadAnswer = heyaapi.ErrBadResponse

// Status is the HTTP status the feature's own service answered with, when
// that is why the call failed (0 otherwise).
func Status(err error) int {
	var api *heyaapi.Error
	if errors.As(err, &api) {
		return api.Status
	}
	return 0
}

// Code returns the service's protocol error code, never its displayed words.
func Code(err error) string {
	var api *heyaapi.Error
	if errors.As(err, &api) {
		return api.Code
	}
	return ""
}

// FailureKind classifies failures without comparing their displayed descriptions.
func FailureKind(err error) string {
	var transport *heyaapi.TransportError
	switch {
	case Status(err) == 502 && Code(err) == "plugin-down":
		return "down"
	case Status(err) == 504 && Code(err) == "plugin-timeout":
		return "timeout"
	case Status(err) == 404:
		return "missing"
	case Status(err) != 0:
		return "api"
	case errors.As(err, &transport):
		return "unreachable"
	case errors.Is(err, ErrBadAnswer):
		return "bad-answer"
	default:
		return "unknown"
	}
}

// OverlayMotion offsets content for a transient overlay effect. The host
// translates its content only; it never moves the native window.
type OverlayMotion interface {
	OverlayOffset(*ui.Context) (float32, float32)
}

// ConfigFile gives a feature a local preference file in this build's own
// directory, keeping preview preferences separate without exposing flavor
// to feature modules. name is a filename supplied by the feature registry.
func ConfigFile(name string) string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), name)
}
