//go:build !windows && !js

package firstrun

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyacli"
)

func TestAgySignIn(t *testing.T) {
	for _, tc := range []struct {
		name, script string
		want         agySignInState
	}{
		{"signed in", `echo '{"command":{"name":"usage"}}'`, agySignedIn},
		{"signed out", "printf 'Authentication ' >&2; sleep 0.1; printf 'required' >&2; sleep 60", agySignedOut},
		{"wrong command", `echo '{"command":{"name":"models"}}'`, agyUnknown},
		{"invalid JSON", "echo 'not json'", agyUnknown},
		{"failed exit", `echo '{"command":{"name":"usage"}}'; exit 1`, agyUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newMac(t, "Applications")
			bin := filepath.Join(m.home, ".local", "bin", "agy")
			t.Setenv("BROWSER", "/should-be-replaced")
			write(t, bin, `#!/bin/sh
[ "$BROWSER" = /usr/bin/true ] &&
[ "$(command -v open)" = "$PWD/open" ] &&
[ "$*" = "-p /usage --output-format json" ] &&
open || exit 98
`+tc.script+"\n", 0755)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if got := m.guide.agySignIn(ctx, bin); got != tc.want || ctx.Err() != nil {
				t.Fatalf("state %v, want %v; context %v", got, tc.want, ctx.Err())
			}
		})
	}
}

func TestAgyOnboarded(t *testing.T) {
	home := t.TempDir()
	if agyOnboarded(home) {
		t.Fatal("missing file counted as completed")
	}
	for _, tc := range []struct {
		data string
		want bool
	}{
		{"post_onboarding { completed_steps: THEME }", true},
		{"post_onboarding: { completed_steps: [THEME, TERMS] }", true},
		{"post_onboarding { completed_steps: THEME", false},
		{"post_onboarding {} other { completed_steps: THEME }", false},
		{"post_onboarding { other { completed_steps: THEME } }", false},
		{"post_onboarding { # completed_steps: THEME\n }", false},
		{`note: "post_onboarding { completed_steps: THEME }"`, false},
	} {
		write(t, filepath.Join(home, ".gemini", "antigravity-cli", "jetski_state.pbtxt"), tc.data, 0600)
		if got := agyOnboarded(home); got != tc.want {
			t.Errorf("%q: got %v, want %v", tc.data, got, tc.want)
		}
	}
}

func TestAgyGuide(t *testing.T) {
	m := newMac(t, "Applications")
	want := Tool{Name: "agy", Label: "Antigravity", Script: "https://antigravity.google/cli/install.sh", Shell: "/bin/bash"}
	if Agy.Tool() != want {
		t.Fatalf("tool = %+v", Agy.Tool())
	}
	bin := filepath.Join(m.home, ".local", "bin", "agy")
	write(t, bin, "#!/bin/sh\necho '{\"command\":{\"name\":\"usage\"}}'\n", 0755)
	marker := filepath.Join(m.home, ".gemini", "antigravity-cli", "jetski_state.pbtxt")
	write(t, marker, "post_onboarding { completed_steps: THEME }", 0600)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m.guide.Begin(ctx)
	m.until("Antigravity installed and signed in", func(s Snapshot) bool {
		return s.Have["agy"] && s.Signed[Agy]
	})

	opened := make(chan [2]string, 1)
	guide := New(Options{
		Where: heyacli.Where{Home: m.home}, Poll: 10 * time.Millisecond,
		LoginPath: func(context.Context) string { return "" },
		OpenAgy:   func(bin, dir string) error { opened <- [2]string{bin, dir}; return nil },
	})
	write(t, marker, "post_onboarding {}", 0600)
	login, stop := context.WithTimeout(ctx, 5*time.Second)
	defer stop()
	done := make(chan error, 1)
	go func() { done <- guide.signIn(login, Agy) }()
	select {
	case args := <-opened:
		if args != [2]string{bin, filepath.Join(m.home, "Library", "Caches", "ai.heya.mac", "agy-login")} {
			t.Fatalf("terminal args = %v", args)
		}
	case <-login.Done():
		t.Fatal(login.Err())
	}
	select {
	case err := <-done:
		t.Fatalf("login finished without first-time setup: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	write(t, marker, "post_onboarding { completed_steps: THEME }", 0600)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
