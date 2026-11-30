package main

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWindowsUpdateManifestSignature(t *testing.T) {
	pub, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	m := updateManifest{Version: "1.23.0", Channel: "friend", Platform: "win-x64",
		Commit: strings.Repeat("a", 40), URL: "https://example.com/update.zip",
		SHA256: strings.Repeat("b", 64), Size: 100, MinHost: 1}
	sign := func(m updateManifest) updateEnvelope {
		data, _ := json.Marshal(m)
		return updateEnvelope{Manifest: data, Signature: base64.StdEncoding.EncodeToString(ed25519.Sign(private, data))}
	}
	envelope := sign(m)
	data, _ := json.Marshal(envelope)
	if got, err := verifyUpdate(data, pub); err != nil || got != m {
		t.Fatalf("signed manifest = %+v, %v", got, err)
	}
	envelope.Manifest = bytes.Replace(envelope.Manifest, []byte("1.23.0"), []byte("1.24.0"), 1)
	data, _ = json.Marshal(envelope)
	if _, err := verifyUpdate(data, pub); err == nil {
		t.Fatal("verified altered manifest")
	}
	m.Channel = "preview"
	data, _ = json.Marshal(sign(m))
	if _, err := verifyUpdate(data, pub); err == nil {
		t.Fatal("verified preview release on friend channel")
	}
}

func TestWindowsUpdateChecksArchiveSizeAndSHA256(t *testing.T) {
	body := "complete archive"
	hash := sha256.Sum256([]byte(body))
	m := updateManifest{Size: int64(len(body)), SHA256: hex.EncodeToString(hash[:])}
	for _, test := range []struct {
		body string
		ok   bool
	}{
		{body, true}, {"tampered archiv!", false}, {body + "x", false}, {body[:len(body)-1], false},
	} {
		if err := copyVerifiedUpdate(&bytes.Buffer{}, strings.NewReader(test.body), m); (err == nil) != test.ok {
			t.Errorf("verification of %q: %v", test.body, err)
		}
	}
}

func TestWindowsUpdateRejectsUnsafeZipPaths(t *testing.T) {
	for _, entries := range [][]string{{"../outside"}, {"dir/CoN.txt"}, {"dir/file:ads"},
		{"Dir/one", "dir/two"}, {"dir/one", "dir/one"}, {`dir\one`}, {"LONGFI~1.EXE"},
	} {
		name := filepath.Join(t.TempDir(), "package.zip")
		file, err := os.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w := zip.NewWriter(file)
		for _, entry := range entries {
			if _, err := w.Create(entry); err != nil {
				t.Fatal(err)
			}
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		if err := file.Close(); err != nil {
			t.Fatal(err)
		}
		if err := extractUpdate(name, t.TempDir()); err == nil {
			t.Errorf("accepted paths %v", entries)
		}
	}
}

func TestWindowsPendingCommitAndRollback(t *testing.T) {
	queued := []byte(`{"active":"old","previous":"older","pending":"new","generation":5,"testing":true}`)
	for _, good := range []bool{false, true} {
		before, err := parseActivation(queued)
		if err != nil {
			t.Fatal(err)
		}
		after, err := finishTrial(before, good)
		if err != nil || before.Active != "old" || pendingID(before) != "new" ||
			pendingID(after) != "" || after.Testing {
			t.Fatalf("invalid trial result: %+v to %+v, %v", before, after, err)
		}
		if good {
			if after.Active != "new" || string(after.Previous) != `"old"` || *after.Generation != 6 || len(after.Failed) != 0 {
				t.Fatalf("invalid successful activation: %+v", after)
			}
		} else if after.Active != "old" || string(after.Previous) != `"older"` || *after.Generation != 5 ||
			len(after.Failed) != 1 || after.Failed[0] != "new" {
			t.Fatalf("invalid rollback: %+v", after)
		}
	}
}

func TestWindowsPruneKeepsActivePreviousAndPending(t *testing.T) {
	state, err := parseActivation([]byte(`{"active":"current","previous":"previous","pending":"candidate","generation":8}`))
	if err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]bool{"CURRENT": true, "previous": true, "candidate": true, "stale": false} {
		if got := retainVersion(state, id); got != want {
			t.Errorf("retainVersion(%q) = %t, want %t", id, got, want)
		}
	}
}

func TestWindowsTrialTimeoutBackoffAndBudget(t *testing.T) {
	now := time.Unix(1800000000, 0)
	generation := uint64(1)
	state := activation{Active: "stable", Previous: []byte("null"), Pending: []byte(`"candidate"`), Testing: true, TrialSnapshot: true, Generation: &generation}
	for attempt, minutes := range []int{5, 10} {
		next, err := deferTrial(state, now)
		if err != nil || next.Testing || next.TrialSnapshot || len(next.Failed) != 0 || next.RetryCount != attempt+1 ||
			next.RetryAfter != now.Add(time.Duration(minutes)*time.Minute).Unix() || pendingID(next) != "candidate" {
			t.Fatalf("unexpected retry: %+v, %v", next, err)
		}
		encoded, err := json.Marshal(next)
		if err != nil {
			t.Fatal(err)
		}
		state, err = parseActivation(encoded)
		if err != nil {
			t.Fatal(err)
		}
		state.Testing = true
	}
	next, err := deferTrial(state, now)
	if err != nil || next.RetryCount != 0 || next.RetryAfter != 0 || pendingID(next) != "" ||
		len(next.Failed) != 1 || next.Failed[0] != "candidate" {
		t.Fatalf("timeout budget did not settle: %+v, %v", next, err)
	}
}

func TestWindowsUpdateRequiresChannelEngineShape(t *testing.T) {
	root := t.TempDir()
	engine := filepath.Join(root, "engine")
	dist := filepath.Join(engine, "heya", "dist")
	if err := os.MkdirAll(dist, 0700); err != nil {
		t.Fatal(err)
	}
	put := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	manifest := filepath.Join(engine, "engine.json")
	for _, name := range []string{"cli", "agent-hook-cli", "agent-remote-relay", "outer-cli", "compile-cache"} {
		put(filepath.Join(dist, name+".cjs"), "test")
	}
	put(manifest, `{"arch":"win-x64","bytecode":false}`)
	if err := requireEngineShape(root, false); err != nil {
		t.Fatal(err)
	}
	if err := requireEngineShape(root, true); err == nil {
		t.Fatal("bytecode channel accepted a JS engine")
	}
	put(manifest, `{"arch":"win-x64"}`)
	if err := requireEngineShape(root, false); err == nil {
		t.Fatal("missing bytecode field accepted")
	}
	put(manifest, `{"arch":"win-x64","bytecode":false}`)
	put(filepath.Join(dist, "mixed.jsc"), "test")
	if err := requireEngineShape(root, false); err == nil {
		t.Fatal("mixed engine accepted")
	}
}

func TestWindowsChannelEngineBuildShape(t *testing.T) {
	original := windowsUpdateEngineShape
	t.Cleanup(func() { windowsUpdateEngineShape = original })
	if original != "bytecode" {
		t.Fatal("default Windows release channel must require bytecode")
	}
	root := t.TempDir()
	engine := filepath.Join(root, "engine")
	dist := filepath.Join(engine, "heya", "dist")
	for _, bytecode := range []bool{false, true} {
		if err := os.RemoveAll(dist); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(dist, 0700); err != nil {
			t.Fatal(err)
		}
		put := func(path, contents string) {
			t.Helper()
			if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
				t.Fatal(err)
			}
		}
		extension := ".cjs"
		manifest := `{"arch":"win-x64","bytecode":false}`
		if bytecode {
			extension = ".jsc"
			manifest = `{"arch":"win-x64","bytecode":true}`
			put(filepath.Join(dist, "load.cjs"), "test")
		}
		put(filepath.Join(engine, "engine.json"), manifest)
		for _, name := range []string{"cli", "agent-hook-cli", "agent-remote-relay", "outer-cli", "compile-cache"} {
			put(filepath.Join(dist, name+extension), "test")
		}
		for _, shape := range []string{"js", "bytecode", "unknown"} {
			windowsUpdateEngineShape = shape
			want := shape == "bytecode" && bytecode || shape == "js" && !bytecode
			if err := requireChannelEngine(root); (err == nil) != want {
				t.Errorf("shape %s, bytecode %t: got %v, want accepted %t", shape, bytecode, err, want)
			}
		}
	}
}
