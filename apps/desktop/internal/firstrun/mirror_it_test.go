//go:build !windows

package firstrun

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyacli"
)

// The real thing, by hand (HEYA_MIRROR_IT=1; downloads some 300 MB): the
// official address refuses, so Claude Code and Codex come from the real
// mirror, checked with npm's real key and the real codesign, into a home
// of the test's own, and then run.
func TestMirrorIntegration(t *testing.T) {
	if os.Getenv("HEYA_MIRROR_IT") != "1" {
		t.Skip("HEYA_MIRROR_IT=1 runs it")
	}
	home := t.TempDir()
	g := New(Options{Where: heyacli.Where{Home: home, Getenv: func(string) string { return "" }}, Again: 10 * time.Millisecond,
		OnChange: func() {}})
	for _, tool := range []Tool{ClaudeCode, CodexCLI} {
		t.Run(tool.Name, func(t *testing.T) {
			offline := tool
			offline.Script = "https://127.0.0.1:9/install.sh"
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
			defer cancel()
			if err := g.install(ctx, offline); err != nil {
				t.Fatal(err)
			}
			bin := filepath.Join(home, ".local", "bin", tool.Name)
			out, err := exec.Command(bin, "--version").CombinedOutput()
			if err != nil {
				t.Fatalf("%s --version: %v %s", bin, err, out)
			}
			to, _ := os.Readlink(bin)
			t.Logf("%s -> %s: %s", bin, to, strings.TrimSpace(string(out)))
		})
	}
}
