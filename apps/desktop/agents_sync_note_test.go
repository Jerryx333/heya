package main

import (
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// The Agent page says its switches follow on the other computers, naming
// them; with none to follow on it says nothing of the kind.
func TestAgentsSyncNoteNamesOtherComputers(t *testing.T) {
	api := agentsFixture()
	takes := &heyaapi.ComputerReading{Status: heyaapi.ComputerStatus{Features: []string{"exact-v1", "pause-sync-v1"}}}
	older := &heyaapi.ComputerReading{Status: heyaapi.ComputerStatus{Features: []string{"exact-v1"}}}
	api.computers = &heyaapi.Computers{Computers: []heyaapi.Computer{{ID: "d_1", Name: "example-mac-a", Mode: "peer", Reading: takes},
		{ID: "d_2", Name: "old-heya", Mode: "peer", Reading: older}, {ID: "d_3", Name: "unread", Mode: "peer"}, {ID: "d_4", Name: "ssh-mac", Mode: "ssh", Reading: takes}}}
	_, tt := readyAgents(t, api)
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "开关和 example-mac-a 同步：两台都有的工具、账号和模型，在一台打开或关掉，另一台跟着变；只有一台有的不受影响")

	// Only computers that cannot take them (an older heya, one not read yet): nothing said.
	api = agentsFixture()
	api.computers = &heyaapi.Computers{Computers: []heyaapi.Computer{{ID: "d_2", Name: "old-heya", Mode: "peer", Reading: older}, {ID: "d_3", Name: "unread", Mode: "peer"}}}
	_, tt = readyAgents(t, api)
	tt.Frame()
	tt.Frame()
	for _, text := range tt.Texts() {
		if strings.Contains(text, "同步：两台都有") {
			t.Fatalf("none takes switches, yet: %q", text)
		}
	}
}
