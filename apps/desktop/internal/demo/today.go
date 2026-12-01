//go:build js && wasm

package demo

import (
	"heya/apps/desktop/internal/heyaapi"
	"time"
)

// The browser demo has no usage ledger. Return the contract's empty day rather
// than inventing durations for its scripted tasks, or logging a missing route.
func demoToday(now time.Time) heyaapi.TodayView {
	from := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	return heyaapi.TodayView{
		UpdatedAt: now.UnixMilli(), From: from.UnixMilli(), To: now.UnixMilli(), Complete: true,
		Rings:  []heyaapi.TodayRing{{Key: "heya", Name: "Heya", Cells: make([]float64, 96), Wait: make([]float64, 96), Tasks: make([][]int64, 96)}},
		Levels: []float64{}, Agents: []heyaapi.TodayAgent{}, Issues: []string{},
		Machines: []heyaapi.TodayMachine{},
	}
}
