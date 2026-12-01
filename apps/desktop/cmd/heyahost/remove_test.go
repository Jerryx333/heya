package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
)

func TestRemoveDataOption(t *testing.T) {
	for _, tc := range []struct {
		args                []string
		deleteData, invalid bool
	}{
		{nil, false, true},
		{[]string{"keep-data"}, false, false},
		{[]string{"delete-data"}, true, false},
		{[]string{"unknown"}, false, true},
		{[]string{"keep-data", "delete-data"}, false, true},
	} {
		got, err := removeDataOption(tc.args)
		if got != tc.deleteData || (err != nil) != tc.invalid {
			t.Errorf("removeDataOption(%q) = %v, %v", tc.args, got, err)
		}
	}
}

func TestUninstallDataCleanup(t *testing.T) {
	for _, mode := range []string{"keep-data", "delete-data"} {
		t.Run(mode, func(t *testing.T) {
			path := t.TempDir()
			dirs := []string{"heya", retiredHeya, "pal", retiredPal, "tools", "desktop", "setup-locks", "cache", "updates", "versions"}
			files := []string{"install.log", "update-fetch.lock", "desktop.lock", "update.lock", "active.json", "HeyaHost.exe", "Uninstall.exe"}
			for _, dir := range dirs {
				if err := os.Mkdir(filepath.Join(path, dir), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(path, dir, "file"), nil, 0600); err != nil {
					t.Fatal(err)
				}
			}
			for _, file := range files {
				if err := os.WriteFile(filepath.Join(path, file), nil, 0600); err != nil {
					t.Fatal(err)
				}
			}
			root, err := os.OpenRoot(path)
			if err != nil {
				t.Fatal(err)
			}
			defer root.Close()
			names, err := cleanupNames(root, mode == "delete-data")
			if err != nil {
				t.Fatal(err)
			}
			for _, name := range names {
				if err := removeInstallItem(root, name); err != nil {
					t.Fatal(err)
				}
			}
			// The version tree, activation file and held locks have their own lifecycle.
			for _, name := range append(dirs, files...) {
				switch name {
				case "heya", retiredHeya, "pal", retiredPal, "versions", "active.json", "HeyaHost.exe", "Uninstall.exe", "desktop.lock", "update.lock":
					if _, err := root.Lstat(name); err != nil {
						t.Errorf("%s must remain outside general cleanup: %v", name, err)
					}
				default:
					_, err := root.Lstat(name)
					if mode == "delete-data" || name == "cache" || name == "updates" {
						if !errors.Is(err, os.ErrNotExist) {
							t.Errorf("%s still exists or cannot be checked: %v", name, err)
						}
					} else if err != nil {
						t.Errorf("%s must be kept: %v", name, err)
					}
				}
			}
		})
	}
}

func TestUninstallRemovesSymlinksWithoutDeletingExternalData(t *testing.T) {
	path := t.TempDir()
	outside := t.TempDir()
	marker := filepath.Join(outside, "keep.txt")
	if err := os.WriteFile(marker, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(path, "cache"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"tools", filepath.Join("cache", "nested")} {
		if err := os.Symlink(outside, filepath.Join(path, name)); err != nil {
			const privilegeNotHeld = syscall.Errno(1314)
			if runtime.GOOS == "windows" && (errors.Is(err, os.ErrPermission) || errors.Is(err, privilegeNotHeld)) {
				t.Skipf("cannot create symlinks: %v", err)
			}
			t.Fatal(err)
		}
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	names, err := cleanupNames(root, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		if err := removeInstallItem(root, name); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"tools", "cache"} {
		if _, err := root.Lstat(name); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s was not removed: %v", name, err)
		}
	}
	if got, err := os.ReadFile(marker); err != nil || string(got) != "keep" {
		t.Fatalf("symlink target changed: %q, %v", got, err)
	}
}

func TestRetireLegacyDataBeforeDeletion(t *testing.T) {
	path := t.TempDir()
	root, err := os.OpenRoot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := root.Mkdir("pal", 0700); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile("pal/state", []byte("legacy"), 0600); err != nil {
		t.Fatal(err)
	}

	blocked := errors.New("sharing violation")
	renamed := make(map[string]bool)
	err = retireUninstallData(root.Lstat, root.RemoveAll, func(from, to string) error {
		if from != "pal" || to != retiredPal {
			t.Fatalf("unexpected rename %s to %s", from, to)
		}
		return blocked
	}, func(err error) error { return err }, renamed)
	if !errors.Is(err, blocked) || renamed["pal"] {
		t.Fatalf("retire returned %v, renamed = %v", err, renamed)
	}
	checkState := func(name string) {
		t.Helper()
		if content, err := root.ReadFile(filepath.Join(name, "state")); err != nil || string(content) != "legacy" {
			t.Fatalf("state under %s = %q, %v", name, content, err)
		}
	}
	checkState("pal")
	if err := retireUninstallData(root.Lstat, root.RemoveAll, root.Rename, func(err error) error { return err }, renamed); err != nil {
		t.Fatal(err)
	}
	if !renamed["pal"] {
		t.Fatal("legacy data rename was not recorded")
	}
	checkState(retiredPal)
	if _, err := root.Lstat("pal"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old path remains: %v", err)
	}
}
