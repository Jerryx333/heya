package heyacli

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

func touch(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
}

func plist(node, cli string) string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ai.heya.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>` + node + `</string>
    <string>` + cli + `</string>
    <string>daemon</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/usr/bin:/bin</string></dict>
</dict>
</plist>
`
}

func noEnv(string) string { return "" }

func TestProgramArguments(t *testing.T) {
	got := programArguments([]byte(plist("/a &amp; b/node", "/x/src/cli.ts")))
	if want := []string{"/a & b/node", "/x/src/cli.ts", "daemon"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q", got)
	}
	if got := programArguments([]byte("<plist><dict><key>Label</key><string>x</string></dict></plist>")); got != nil {
		t.Fatalf("no ProgramArguments: %q", got)
	}
	if got := programArguments([]byte("not xml")); got != nil {
		t.Fatalf("garbage: %q", got)
	}
}

// The heya to run: the daemon's while its files are there, else the app's own
// engine, else the owner's checkout; the environment names one outright.
func TestLocate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires the macOS LaunchAgent and application bundle layout")
	}
	// The program's path comes back with links resolved (/tmp is /private/tmp).
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(root, "home")
	app := filepath.Join(root, "Applications", "Heya.app")
	exe := filepath.Join(app, "Contents", "MacOS", "Heya")
	touch(t, exe)
	w := Where{Home: home, Executable: exe, Getenv: noEnv}

	// A build without an engine on a Mac without heya: the owner's defaults.
	if got := w.Locate(); got.Node != "/opt/homebrew/bin/node" || got.Repo != filepath.Join(home, "code", "ai", "heya") || got.Bundled {
		t.Fatalf("defaults: %+v", got)
	}
	if _, ok := w.Bundled(); ok {
		t.Fatal("no engine in the app")
	}

	engine := filepath.Join(app, "Contents", "Resources", "engine")
	touch(t, filepath.Join(engine, "node"))
	touch(t, filepath.Join(engine, "heya", "src", "cli.ts"))
	got := w.Locate()
	if !got.Bundled || got.CLI() != filepath.Join(engine, "heya", "src", "cli.ts") {
		t.Fatalf("bundled: %+v", got)
	}

	// The daemon's LaunchAgent wins: the owner's checkout.
	checkout := filepath.Join(home, "code", "ai", "heya")
	touch(t, filepath.Join(checkout, "src", "cli.ts"))
	node := filepath.Join(root, "node")
	touch(t, node)
	touch(t, DaemonPlist(home))
	if err := os.WriteFile(DaemonPlist(home), []byte(plist(node, filepath.Join(checkout, "src", "cli.ts"))), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := w.Locate(); got.Node != node || got.Repo != checkout || got.Bundled {
		t.Fatalf("daemon: %+v", got)
	}

	// A friend's Mac after setup: the LaunchAgent starts the app's engine.
	if err := os.WriteFile(DaemonPlist(home), []byte(plist(filepath.Join(engine, "node"), filepath.Join(engine, "heya", "src", "cli.ts"))), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := w.Locate(); !got.Bundled || got.Node != filepath.Join(engine, "node") {
		t.Fatalf("set up from the app: %+v", got)
	}

	// Its files gone (the app moved): the app's own engine again.
	if err := os.WriteFile(DaemonPlist(home), []byte(plist(filepath.Join(root, "gone", "node"), filepath.Join(root, "gone", "src", "cli.ts"))), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := w.Locate(); !got.Bundled {
		t.Fatalf("dangling: %+v", got)
	}

	w.Getenv = func(key string) string {
		return map[string]string{"HEYA_MAC_NODE": "/x/node", "HEYA_MAC_REPO": "/x/heya"}[key]
	}
	if got := w.Locate(); got.Node != "/x/node" || got.Repo != "/x/heya" || got.Bundled {
		t.Fatalf("environment: %+v", got)
	}
}
