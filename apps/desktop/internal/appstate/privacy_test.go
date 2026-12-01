package appstate

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestReadPrivacy(t *testing.T) {
	dir := t.TempDir()
	if got := readPrivacy(filepath.Join(dir, "missing")); got != nil {
		t.Fatalf("missing dir: %v", got)
	}
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("node.json", `{"responsible":"/opt/node","checkedAt":2,"permissions":{"fullDiskAccess":"granted"}}`)
	write("herdr-core.json", `{"responsible":"/x/herdr-core","checkedAt":1,"permissions":{"fullDiskAccess":"denied"}}`)
	write("broken.json", `{`)
	write(".tmp-1", `{"responsible":"/tmp","permissions":{}}`)
	got := readPrivacy(dir)
	if len(got) != 2 || got[0].Responsible != "/opt/node" || got[1].Permissions["fullDiskAccess"] != "denied" {
		t.Fatalf("records: %+v", got)
	}
}

// TestPrivacyPlaces: the records are read where this Mac's daemons
// keep them. A second Mac's daemon has its own HEYA_HOME (~/.heya-peer), and
// reading only the default showed it 「还没读到」; a Mac with no daemon says
// so and gets no directory made for it.
func TestPrivacyPlaces(t *testing.T) {
	agents, fallback, peer := t.TempDir(), filepath.Join(t.TempDir(), "privacy"), t.TempDir()
	deps := Deps{PrivacyDir: fallback, LaunchAgents: agents}
	if dirs, daemon := privacyPlaces(deps); daemon || len(dirs) != 1 || dirs[0] != fallback {
		t.Fatalf("没有启动项：%v %v", dirs, daemon)
	}
	s := New(deps)
	s.CheckPrivacy(canceled())
	if _, err := os.Stat(fallback); err == nil {
		t.Fatal("没装后台的电脑不该被建出记录目录")
	}
	if !s.Snapshot().PrivacyNoDaemon {
		t.Fatal("读过了、没有后台，该标出来")
	}

	plist := `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>ai.heya.peer-daemon</string>
<key>EnvironmentVariables</key><dict><key>HEYA_HOME</key><string>` + peer + `</string><key>PATH</key><string>/usr/bin</string></dict></dict></plist>`
	if err := os.WriteFile(filepath.Join(agents, "ai.heya.peer-daemon.plist"), []byte(plist), 0o600); err != nil {
		t.Fatal(err)
	}
	// The main daemon's plist names no HEYA_HOME: the default place.
	if err := os.WriteFile(filepath.Join(agents, "ai.heya.daemon.plist"), []byte(`<plist><dict><key>Label</key><string>ai.heya.daemon</string></dict></plist>`), 0o600); err != nil {
		t.Fatal(err)
	}
	dirs, daemon := privacyPlaces(deps)
	if !daemon || len(dirs) != 2 || dirs[0] != fallback || dirs[1] != filepath.Join(peer, "privacy") {
		t.Fatalf("两个后台各自的目录：%v %v", dirs, daemon)
	}
	for dir, at := range map[string]string{dirs[0]: "1", dirs[1]: "2"} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		body := `{"responsible":"/bin/node","checkedAt":` + at + `,"permissions":{"fullDiskAccess":"denied"}}`
		if err := os.WriteFile(filepath.Join(dir, "node.json"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s.CheckPrivacy(canceled())
	got := s.Snapshot()
	if got.PrivacyNoDaemon || len(got.Privacy) != 1 || got.Privacy[0].CheckedAt != 2 {
		t.Fatalf("同一个程序留最新那条：%+v", got.Privacy)
	}
	for _, dir := range dirs {
		if _, err := os.Stat(filepath.Join(dir, ".refresh")); err != nil {
			t.Fatalf("没请 %s 的后台重查", dir)
		}
	}
}

func canceled() context.Context {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	return ctx
}

// TestPrivacyOfADaemonStartedByHand: no LaunchAgent, but records
// are there: that daemon is still asked to check again; and only the HEYA_HOME
// under EnvironmentVariables counts.
func TestPrivacyOfADaemonStartedByHand(t *testing.T) {
	fallback := filepath.Join(t.TempDir(), "privacy")
	if err := os.MkdirAll(fallback, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fallback, "node.json"), []byte(`{"responsible":"/bin/node","checkedAt":1,"permissions":{"fullDiskAccess":"denied"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	s := New(Deps{PrivacyDir: fallback, LaunchAgents: t.TempDir()})
	s.CheckPrivacy(canceled())
	if _, err := os.Stat(filepath.Join(fallback, ".refresh")); err != nil {
		t.Fatal("手动起的后台有记录，也该请它重查")
	}
	plist := `<plist><dict><key>Other</key><dict><key>HEYA_HOME</key><string>/wrong</string></dict>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/bin</string><key>HEYA_HOME</key><string>/right</string></dict></dict></plist>`
	if got := plistHeyaHome([]byte(plist)); got != "/right" {
		t.Fatalf("只认 EnvironmentVariables 里的 HEYA_HOME：%q", got)
	}
	if got := plistHeyaHome([]byte(`<plist><dict><key>Other</key><dict><key>HEYA_HOME</key><string>/wrong</string></dict></dict></plist>`)); got != "" {
		t.Fatalf("别的字典里的不算：%q", got)
	}
}
