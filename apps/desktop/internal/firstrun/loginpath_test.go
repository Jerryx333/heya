//go:build !windows

package firstrun

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Decision: Claude Code the friend installed with npm under nvm is on
// their PATH, not heya's. The guide finds it there, signed in, and goes on
// with it: nothing installed again, its node (beside it) found.
func TestGuideGoesOnWithTheAgentOnTheUsersPath(t *testing.T) {
	m := newMac(t, "Applications")
	nvm := filepath.Join(m.home, ".nvm", "versions", "node", "v22.1.0", "bin")
	write(t, filepath.Join(nvm, "claude"), "#!/bin/sh\nexec fake-node-claude \"$@\"\n", 0o755)
	write(t, filepath.Join(nvm, "fake-node-claude"), fakeClaude, 0o755)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	m.user = "/usr/bin:" + nvm + ":relative/bin"
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("sees it installed and signed in", func(s Snapshot) bool {
		return s.Step == Choose && s.Have["claude"] && s.Signed[Claude]
	})
	m.guide.Choose(ctx, Claude)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	if s := m.guide.Snapshot(); s.Step != Done || s.Error != "" {
		t.Fatalf("done: %+v", s)
	}
	if _, err := os.Stat(filepath.Join(m.home, ".local", "bin", "claude")); err == nil {
		t.Fatal("Claude Code installed a second time")
	}
	if got := m.guide.path(); !strings.HasSuffix(got, ":"+nvm) || strings.Contains(got, "relative") || strings.Count(got, "/usr/bin") != 1 {
		t.Fatalf("PATH: %q", got)
	}
}

// The login shell's PATH comes on fd 3: what its startup files print is not it.
func TestShellPathReadsTheLoginShellsPATH(t *testing.T) {
	m := newMac(t, "Applications")
	shell := filepath.Join(m.root, "shell")
	write(t, shell, "#!/bin/sh\necho 'Welcome back!'\nprintf '\\033]7;file://localhost/tmp\\a' >&3\n[ \"$1 $2 $3\" = '-l -i -c' ] || exit 2\nPATH=\"/from/zshrc:$PATH\"\neval \"$4\"\n", 0o755)
	t.Setenv("SHELL", shell)
	if got := m.guide.shellPath(context.Background()); !strings.HasPrefix(got, "/from/zshrc:") || strings.Contains(got, "Welcome") {
		t.Fatalf("PATH: %q", got)
	}
	t.Setenv("SHELL", filepath.Join(m.root, "none"))
	if got := m.guide.shellPath(context.Background()); got != "" {
		t.Fatalf("no shell: %q", got)
	}
}

// A startup that closes fd 3 and goes on (codex-sol) is not waited for past the timeout.
func TestShellPathGivesUpOnAShellThatStays(t *testing.T) {
	m := newMac(t, "Applications")
	shell := filepath.Join(m.root, "shell")
	write(t, shell, "#!/bin/sh\nexec 3>&-\nsleep 30\n", 0o755)
	t.Setenv("SHELL", shell)
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	if got := m.guide.shellPath(ctx); got != "" || time.Since(start) > 3*time.Second {
		t.Fatalf("%q after %v", got, time.Since(start))
	}
}

//: Codex a friend installed long ago (0.149.1) was gone on with, and
// ChatGPT refused it the model. One under the floor is installed anew; the
// guide goes on once the login shell finds the new one.
func TestGuideInstallsAnewOverAnAgentTooOld(t *testing.T) {
	m := newMac(t, "Applications")
	brew := filepath.Join(m.home, "brew", "bin")
	write(t, filepath.Join(brew, "codex"), "#!/bin/sh\nexit 2\n", 0o755)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	m.user = brew
	fresh := filepath.Join(m.home, ".local", "bin", "codex")
	asked := 0
	m.version = func(tool Tool) (string, string) {
		asked++
		if tool.Name != "codex" {
			t.Errorf("asked of %s", tool.Name)
		}
		if _, err := os.Stat(fresh); err == nil {
			return "0.166.0", fresh
		}
		return "0.149.1", filepath.Join(brew, "codex")
	}
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("choose", func(s Snapshot) bool { return s.Step == Choose })
	m.guide.Choose(ctx, Codex)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	if s := m.guide.Snapshot(); s.Step != Done || s.Error != "" {
		t.Fatalf("done: %+v", s)
	}
	if _, err := os.Stat(fresh); err != nil || asked != 2 {
		t.Fatalf("not installed anew: %v, asked %d", err, asked)
	}
}

// The user's PATH still finds the old one first: the guide stops and says
// which, and does not start heya on it.
func TestGuideStopsWhenTheOldAgentIsStillFound(t *testing.T) {
	m := newMac(t, "Applications")
	brew := filepath.Join(m.home, "brew", "bin")
	write(t, filepath.Join(brew, "codex"), "#!/bin/sh\nexit 2\n", 0o755)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	m.user = brew
	m.version = func(Tool) (string, string) { return "0.149.1", filepath.Join(brew, "codex") }
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("choose", func(s Snapshot) bool { return s.Step == Choose })
	m.guide.Choose(ctx, Codex)
	s := m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	if s.Have["codex"] {
		t.Fatal("the old Codex still shown as there")
	}
	// Its row says the new one is in, not「待安装」.
	if s.Shadowed != "codex" {
		t.Fatalf("shadowed: %q", s.Shadowed)
	}
	said := s.Error
	if !strings.Contains(said, "0.149.1") || !strings.Contains(said, "0.160.0") || !strings.Contains(said, filepath.Join(brew, "codex")) {
		t.Fatalf("error: %q", said)
	}
	if _, err := os.Stat(filepath.Join(m.home, ".heya", "config.json")); err == nil {
		t.Fatal("heya set up on the old agent")
	}
}

// What the login shell finds and its version, read off fd 3; none when the
// agent says no version.
func TestShellVersionAsksTheLoginShell(t *testing.T) {
	m := newMac(t, "Applications")
	bin := filepath.Join(m.root, "bin")
	write(t, filepath.Join(bin, "codex"), "#!/bin/sh\necho 'codex-cli 0.149.1'\n", 0o755)
	write(t, filepath.Join(bin, "claude"), "#!/bin/sh\nexit 2\n", 0o755)
	shell := filepath.Join(m.root, "shell")
	write(t, shell, "#!/bin/sh\necho 'Welcome back!'\nPATH=\""+bin+":$PATH\"\nscript=$4\nshift 5\neval \"$script\"\n", 0o755)
	t.Setenv("SHELL", shell)
	if version, path := m.guide.shellVersion(context.Background(), CodexCLI); version != "0.149.1" || path != filepath.Join(bin, "codex") {
		t.Fatalf("codex: %q at %q", version, path)
	}
	if version, _ := m.guide.shellVersion(context.Background(), ClaudeCode); version != "" {
		t.Fatalf("claude: %q", version)
	}
	// A function of the agent's name is not what heya's exec runs: the program on PATH is asked.
	rc := filepath.Join(m.root, "rc")
	write(t, rc, "PATH=\""+bin+":$PATH\"\ncodex() { echo 'codex-cli 9.9.9'; }\n", 0o644)
	bash := filepath.Join(m.root, "bash")
	write(t, bash, "#!/bin/sh\nshift 2\nexec /bin/bash --noprofile --rcfile \""+rc+"\" -i \"$@\"\n", 0o755)
	t.Setenv("SHELL", bash)
	if version, path := m.guide.shellVersion(context.Background(), CodexCLI); version != "0.149.1" || path != filepath.Join(bin, "codex") {
		t.Fatalf("bash with a function: %q at %q", version, path)
	}
}

//: a friend's zsh startup file that clears the positional parameters
// (`set --`) must not hide the tool: the name is inlined into the -c line, not
// read from $1. The login shell here is the real /bin/zsh.
func TestShellVersionWhenZshrcClearsPositionalParameters(t *testing.T) {
	root := t.TempDir()
	bin := filepath.Join(root, "bin")
	write(t, filepath.Join(bin, "codex"), "#!/bin/sh\necho 'codex-cli 0.149.1'\n", 0o755)
	zdot := filepath.Join(root, "zdot")
	write(t, filepath.Join(zdot, ".zshrc"), "set --\n", 0o644)
	// /etc/zprofile runs path_helper before this: set PATH after it.
	write(t, filepath.Join(zdot, ".zprofile"), "PATH=\""+bin+":$PATH\"\n", 0o644)
	t.Setenv("SHELL", "/bin/zsh")
	t.Setenv("ZDOTDIR", zdot)
	// shellVersion only needs home: build the Guide directly, without the guide fixture.
	g := &Guide{home: filepath.Join(root, "home")}
	if version, path := g.shellVersion(context.Background(), CodexCLI); version != "0.149.1" || path != filepath.Join(bin, "codex") {
		t.Fatalf("codex: %q at %q", version, path)
	}
}
