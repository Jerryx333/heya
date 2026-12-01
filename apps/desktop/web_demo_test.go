package main

import (
	"os/exec"
	"strings"
	"testing"
)

// TestNativeBuildHasNoDemo keeps the website demo's made-up heya (// internal/demo, js && wasm only) out of the App people install.
func TestNativeBuildHasNoDemo(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatalf("go list: %v", err)
	}
	for _, pkg := range strings.Fields(string(out)) {
		if pkg == "heya/apps/desktop/internal/demo" {
			t.Fatal("the Mac build depends on internal/demo")
		}
	}
}
