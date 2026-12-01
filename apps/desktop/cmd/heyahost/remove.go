package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func removeDataOption(args []string) (bool, error) {
	if len(args) == 1 {
		switch args[0] {
		case "keep-data":
			return false, nil
		case "delete-data":
			return true, nil
		}
	}
	return false, fmt.Errorf("usage: HeyaHost setup-remove keep-data|delete-data")
}

const retiredHeya = "heya.uninstalling"
const retiredPal = "pal.uninstalling"

var uninstallData = []struct{ live, retired string }{
	{"heya", retiredHeya}, {"pal", retiredPal},
}

var uninstallLocks = []string{"desktop.lock", "update.lock"}

// retireUninstallData leaves each live tree intact if its rename fails.
func retireUninstallData(stat func(string) (fs.FileInfo, error), remove func(string) error,
	rename func(string, string) error, renameError func(error) error, renamed map[string]bool) error {
	for _, data := range uninstallData {
		if _, err := stat(data.live); errors.Is(err, fs.ErrNotExist) {
			continue
		} else if err != nil {
			return err
		}
		if err := remove(data.retired); err != nil {
			return err
		}
		if err := rename(data.live, data.retired); err != nil {
			return renameError(err)
		}
		renamed[data.live] = true
	}
	return nil
}

func cleanupNames(root *os.Root, deleteData bool) ([]string, error) {
	if !deleteData {
		return []string{"cache", "updates"}, nil
	}
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return nil, err
	}
	var names []string
	for _, entry := range entries {
		name := entry.Name()
		switch strings.ToLower(name) {
		case "heya", retiredHeya, "pal", retiredPal, "heyahost.exe", "uninstall.exe", "versions", "versions.uninstalling", "active.json", "desktop.lock", "update.lock":
			continue
		}
		names = append(names, name)
	}
	return names, nil
}

func removeInstallItem(root *os.Root, name string) error {
	path := filepath.Join(root.Name(), name)
	return uninstallStep(fmt.Sprintf("remove %q", path), func() error {
		// Root.RemoveAll uses handle-relative deletion and does not traverse
		// junctions or symbolic links during recursion on Windows.
		return root.RemoveAll(name)
	})
}

func uninstallStep(step string, action func() error) error {
	fmt.Fprintln(os.Stderr, "BEGIN", step)
	if err := action(); err != nil {
		fmt.Fprintln(os.Stderr, "FAILED", step, err)
		return fmt.Errorf("%s: %w", step, err)
	}
	fmt.Fprintln(os.Stderr, "OK", step)
	return nil
}
