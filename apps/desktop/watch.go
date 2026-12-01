package main

import (
	"fmt"
	"os"
	"os/signal"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
)

// frameWatch notices a window that stopped drawing: the state changed and
// no frame came for heldAfter (— the window
// kept its last frame while the list underneath had changed). mygo holds
// frames while macOS reports the window covered (its docs/architecture.md,
// "While nothing of the window shows"), so a window behind another one
// holds them too; the log says whether the window had the focus, which a
// covered one does not.
type frameWatch struct {
	// changed is when the first change since the last frame came; drawn is
	// when the last frame built. Both are UnixNano; changed > drawn while a
	// frame is due.
	changed, drawn atomic.Int64
}

const (
	heldAfter = 15 * time.Second
	// A held window writes the stacks at most this often.
	dumpEvery = 10 * time.Minute
)

func (w *frameWatch) change(now time.Time) {
	for {
		at := w.changed.Load()
		if at > w.drawn.Load() || w.changed.CompareAndSwap(at, now.UnixNano()) {
			return
		}
	}
}

func (w *frameWatch) draw(now time.Time) { w.drawn.Store(now.UnixNano()) }

// held is how long a due frame has waited, or 0.
func (w *frameWatch) held(now time.Time) time.Duration {
	changed, drawn := w.changed.Load(), w.drawn.Load()
	if changed <= drawn {
		return 0
	}
	return now.Sub(time.Unix(0, changed))
}

// watchFrames checks the main window every few seconds and logs a hold
// once when it starts and once when it ends, writing the stacks with the
// first.
func (a *App) watchFrames() {
	var holding, covered bool
	var since time.Time
	var dumped time.Time
	for range time.Tick(5 * time.Second) {
		now := time.Now()
		held := a.frames.held(now)
		switch {
		case held >= heldAfter && !holding:
			// The window's state comes from the main thread, which may be
			// what is stuck: this waits only a little, and says "?" then.
			// One that answers without the focus is most likely covered,
			// its frames held on purpose (every hold logged up to  was
			// such): it gets a line, not the stacks, and the hold counts
			// once the window has the focus.
			focused, visible, minimized := windowState(a.mainWindow())
			if focused == "false" {
				if !covered {
					covered = true
					a.log.Info("frames held out of focus", "for", held.Round(time.Second), "visible", visible, "minimized", minimized)
				}
				continue
			}
			holding, since = true, now.Add(-held)
			stacks := ""
			if now.Sub(dumped) >= dumpEvery {
				dumped = now
				if path, err := a.logs.Hang(fmt.Sprintf("no frame for %s after a change", held.Round(time.Second))); err == nil {
					stacks = path
				}
			}
			a.log.Warn("frames held", "for", held.Round(time.Second), "focused", focused, "visible", visible, "minimized", minimized, "stacks", stacks)
		case held == 0 && (holding || covered):
			if holding {
				a.log.Info("frames resumed", "after", now.Sub(since).Round(time.Second))
			}
			holding, covered = false, false
		}
	}
}

// onSignals logs the heap and writes its profile at each SIGUSR1
// (kill -USR1 <pid>): what a long-running App holds. A SIGHUP is
// logged, not obeyed: it ends a program whose terminal hung up, and an App
// has none, yet one came from somewhere 3 to 12 minutes after it started,
// and the App went away without a word in its log (five times on
// 2026-10-30). launchd's "exited due to SIGHUP | sent by Heya" does not
// name the sender: Go raises a SIGHUP nobody waits for again on itself,
// so launchd sees the App send it (as for any Go program given kill -HUP).
func (a *App) onSignals() {
	signals := make(chan os.Signal, 1)
	if len(watchedSignals) == 0 {
		return
	}
	signal.Notify(signals, watchedSignals...)
	go func() {
		for sig := range signals {
			if sig == hangup {
				a.log.Warn("SIGHUP ignored")
				continue
			}
			if a.logs == nil {
				continue
			}
			if path, err := a.logs.Heap(); err == nil {
				a.log.Info("heap profile", "path", path)
			}
		}
	}()
}

// windowState asks the window what it is, giving up after two seconds.
func windowState(win *mygo.Window) (focused, visible, minimized string) {
	focused, visible, minimized = "?", "?", "?"
	if win == nil {
		return "no window", "no window", "no window"
	}
	type state struct{ focused, visible, minimized bool }
	answer := make(chan state, 1)
	go func() { answer <- state{win.IsFocused(), win.IsVisible(), win.IsMinimized()} }()
	select {
	case s := <-answer:
		return fmt.Sprint(s.focused), fmt.Sprint(s.visible), fmt.Sprint(s.minimized)
	case <-time.After(2 * time.Second):
		return
	}
}
