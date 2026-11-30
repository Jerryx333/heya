package ui

import (
	"testing"
	"time"
)

func TestPresenceRequiresAppKeyAndRecentInput(t *testing.T) {
	for _, q := range []struct {
		app, key bool
		idle     time.Duration
		want     bool
	}{{true, true, 119 * time.Second, true}, {false, true, 0, false}, {true, false, 0, false}, {true, true, 120 * time.Second, false}} {
		if got := present(q.app, q.key, q.idle); got != q.want {
			t.Fatal(q, got)
		}
	}
}

func Test807IdleTimeReadAtMostOncePerSecond(t *testing.T) {
	var cache idleCache
	now := time.Now()
	calls := 0
	read := func() time.Duration { calls++; return time.Duration(calls) * time.Second }
	for i := 0; i < 60; i++ {
		if got := cache.get(now.Add(time.Duration(i)*16*time.Millisecond), read); got != time.Second {
			t.Fatal(got)
		}
	}
	if calls != 1 {
		t.Fatalf("reads = %d", calls)
	}
	if got := cache.get(now.Add(time.Second), read); got != 2*time.Second || calls != 2 {
		t.Fatal(got, calls)
	}
}
