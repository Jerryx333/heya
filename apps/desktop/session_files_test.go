package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/flavor"
)

func TestSessionFilesAreSavedAndPruned(t *testing.T) {
	root, now := t.TempDir(), time.Now()
	path, err := saveSessionFile(root, "截图\n1.png", strings.NewReader("png"), now)
	if err != nil || !underRoot(root, path) || strings.ContainsAny(filepath.Base(path), "\n/") {
		t.Fatal(path, err)
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Fatal(info.Mode())
	}
	// A week and a day old: gone at the next copy, and its empty day too.
	old, _ := saveSessionFile(root, "old.png", strings.NewReader("old"), now.Add(-8*24*time.Hour))
	_ = os.Chtimes(old, now.Add(-8*24*time.Hour), now.Add(-8*24*time.Hour))
	if _, err := saveSessionFile(root, "new.png", strings.NewReader("new"), now); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("a week-old copy stayed")
	}
	if _, err := os.Stat(filepath.Dir(old)); !os.IsNotExist(err) {
		t.Fatal("its empty day stayed")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("a fresh copy went")
	}
	// Too large: refused, nothing left behind.
	if _, err := saveSessionFile(root, "big.mov", strings.NewReader(strings.Repeat("x", sessionFileMax+1)), now); err != errSessionFileTooLarge {
		t.Fatal(err)
	}
	files, _ := os.ReadDir(filepath.Dir(path))
	if len(files) != 2 {
		t.Fatalf("left behind: %d files", len(files))
	}
}

func TestSessionFilesKeepUnderTheTotal(t *testing.T) {
	root, now := t.TempDir(), time.Now()
	var paths []string
	for i := range 5 {
		path, err := saveSessionFile(root, "f.bin", strings.NewReader(strings.Repeat("x", 45<<20)), now)
		if err != nil {
			t.Fatal(err)
		}
		at := now.Add(time.Duration(i-10) * time.Minute)
		_ = os.Chtimes(path, at, at)
		paths = append(paths, path)
	}
	pruneSessionFiles(root, now)
	if _, err := os.Stat(paths[0]); !os.IsNotExist(err) {
		t.Fatal("the oldest stayed over 200 MB")
	}
	for _, path := range paths[1:] {
		if _, err := os.Stat(path); err != nil {
			t.Fatal("a newer one went", path)
		}
	}
}

func TestAttachedLines(t *testing.T) {
	root := "/cache"
	text := "看看这个\n\n附件：/cache/20261029/ab-1.png\n附件：/cache/20261029/cd-2.txt"
	body, paths := splitAttached(root, text+"\n附件：/etc/passwd")
	if body != "看看这个\n\n附件：/etc/passwd" || len(paths) != 2 {
		t.Fatalf("%q %q", body, paths)
	}
}

// A preview's cleanup must never prune the regular app's attachment copies.
func TestSessionFilesFlavorIsolation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	var regular string
	for _, preview := range []bool{false, true} {
		restore := flavor.SetPreviewForTest(preview)
		root := defaultSessionFilesDir()
		restore()
		name := "heya-session-files"
		if preview {
			name = "heya-preview-session-files"
		}
		if want := filepath.Join(home, ".local", "state", name); root != want {
			t.Fatalf("got %q want %q", root, want)
		}
		path, err := saveSessionFile(root, "example.txt", strings.NewReader("example"), time.Now())
		if err != nil {
			t.Fatal(err)
		}
		if !preview {
			regular = path
			continue
		}
		pruneSessionFiles(root, time.Now().Add(8*24*time.Hour))
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("preview cleanup did not run", err)
		}
		if _, err := os.Stat(regular); err != nil {
			t.Fatal("preview cleanup touched regular attachments", err)
		}
	}
}
