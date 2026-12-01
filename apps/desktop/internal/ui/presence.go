// Package ui contains read-only host UI queries shared by feature adapters.
package ui

import (
	"github.com/egoist/mygo"
	view "github.com/egoist/mygo/ui"
	"time"
)

// Present reads the OS state on the UI thread. Context reads subscribe the
// view to activation changes; the host supplies the actual window's key state.
func Present(c *view.Context) bool {
	if c.WindowHidden() || !c.WindowActive() {
		return false
	}
	return present(mygo.App.IsActive(), mygo.FocusedWindow() != nil, systemIdle.get(c.Now(), mygo.Power.IdleTime))
}
func present(active, key bool, idle time.Duration) bool {
	return active && key && idle < 120*time.Second
}

// UI-thread only; activation/key reads remain live, OS idle reads are cached.
type idleCache struct {
	at   time.Time
	idle time.Duration
}

var systemIdle idleCache

func (cache *idleCache) get(now time.Time, read func() time.Duration) time.Duration {
	if cache.at.IsZero() || now.Before(cache.at) || now.Sub(cache.at) >= time.Second {
		cache.at, cache.idle = now, read()
	}
	return cache.idle
}
