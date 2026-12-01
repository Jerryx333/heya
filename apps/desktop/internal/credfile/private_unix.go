//go:build !windows

package credfile

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// readPrivate reads a file of the user's alone (see Load); fs.ErrNotExist
// when there is none. what names it in errors.
func readPrivate(path, what string) ([]byte, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|openPrivate, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, fs.ErrNotExist
	}
	if err != nil {
		return nil, fmt.Errorf("credfile: read %s: %w", what, err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, fmt.Errorf("credfile: read %s: %w", what, err)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("credfile: the %s are not a file", what)
	}
	if info.Mode().Perm()&0o077 != 0 {
		if err := f.Chmod(0o600); err != nil {
			return nil, fmt.Errorf("credfile: keep the %s private: %w", what, err)
		}
	}
	data, err := io.ReadAll(io.LimitReader(f, maxSize+1))
	if err != nil {
		return nil, fmt.Errorf("credfile: read %s: %w", what, err)
	}
	if len(data) > maxSize {
		return nil, fmt.Errorf("credfile: stored %s are unreadable", what)
	}
	return data, nil
}

func writePrivate(path string, data []byte, what string) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("credfile: save %s: %w", what, err)
	}
	// CreateTemp makes the file 0600.
	tmp, err := os.CreateTemp(dir, "."+strings.TrimSuffix(filepath.Base(path), ".json")+"-*.json")
	if err != nil {
		return fmt.Errorf("credfile: save %s: %w", what, err)
	}
	defer os.Remove(tmp.Name())
	err = stripACL(tmp.Name())
	if err == nil {
		_, err = tmp.Write(data)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		return fmt.Errorf("credfile: save %s: %w", what, err)
	}
	return nil
}

// stripACL removes the file's ACL, such as one inherited from its
// directory, which could let others read it whatever its mode.
func stripACL(path string) error {
	if out, err := exec.Command("/bin/chmod", "-N", path).CombinedOutput(); err != nil {
		return fmt.Errorf("remove the ACL: %w: %s", err, bytes.TrimSpace(out))
	}
	return nil
}

func deletePrivate(path, what string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("credfile: delete %s: %w", what, err)
	}
	return nil
}
