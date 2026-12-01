package main

import (
	"encoding/json"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// New task's 电脑: the pick goes on the request as made, also for a
// computer gone from the list since: heya refuses that start rather than the
// App turning it into Auto.
func TestTaskComputerPick(t *testing.T) {
	one := 1
	a := &App{}
	a.computers.list = []heyaapi.Computer{
		{ID: "d_b", Name: "mac-b", Mode: "peer", Reading: &heyaapi.ComputerReading{Status: heyaapi.ComputerStatus{Capacity: &one, Running: 1}}},
		{ID: "d_c", Name: "mac-c", Mode: "ssh"},
	}
	if got := a.taskComputer(); got != "" {
		t.Fatalf("default %q, want auto", got)
	}
	a.newComputer = "d_b"
	body, _ := json.Marshal(heyaapi.CreateTaskRequest{Prompt: "x", Computer: a.taskComputer()})
	if !strings.Contains(string(body), `"computer":"d_b"`) {
		t.Fatalf("request %s", body)
	}
	if note := computerNote(a.computers.list[0]); note == "" {
		t.Fatal("a full computer says so")
	}
	if note := computerNote(heyaapi.Computer{ID: "d_x", Mode: "peer"}); note == "" {
		t.Fatal("one with no reading is offline")
	}
	a.newComputer, a.newComputerName = "d_gone", "mac-gone"
	if got := a.taskComputer(); got != "d_gone" {
		t.Fatalf("a computer gone since is still asked for: %q", got)
	}
	if got := computerLabel(a.newComputer, "mac-a", a.newComputerName, peerComputers(a.computers.list)); got != "mac-gone" {
		t.Fatalf("label %q", got)
	}
	if peers := peerComputers(a.computers.list); len(peers) != 1 || peers[0].ID != "d_b" {
		t.Fatalf("an ssh computer is not offered: %v", peers)
	}
	a.newComputer = "local"
	if got := a.taskComputer(); got != "local" {
		t.Fatalf("local %q", got)
	}
	body, _ = json.Marshal(heyaapi.CreateTaskRequest{Prompt: "x"})
	if strings.Contains(string(body), "computer") {
		t.Fatalf("auto leaves it out: %s", body)
	}
}
