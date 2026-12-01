package main

import (
	"testing"
	"time"
)

func TestFrameWatchHeld(t *testing.T) {
	var w frameWatch
	start := time.Date(2026, 10, 29, 20, 0, 0, 0, time.UTC)
	w.draw(start)
	if w.held(start.Add(time.Minute)) != 0 {
		t.Error("没变化也算挂起")
	}
	w.change(start.Add(time.Second))
	// Later changes keep the first one's time.
	w.change(start.Add(10 * time.Second))
	if got := w.held(start.Add(21 * time.Second)); got != 20*time.Second {
		t.Errorf("挂起时长 %v，想要 20s", got)
	}
	w.draw(start.Add(22 * time.Second))
	if w.held(start.Add(time.Minute)) != 0 {
		t.Error("出帧后还算挂起")
	}
}
