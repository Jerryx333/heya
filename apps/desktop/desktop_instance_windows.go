package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// Keep the handle open for the process lifetime. Windows releases it even if
// Heya crashes. The stable per-user path is shared by all installed versions.
func lockWindowsDesktop(dir string) (release func(), err error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path, err := syscall.UTF16PtrFromString(filepath.Join(dir, "desktop-instance.lock"))
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(path, syscall.GENERIC_READ, 0, nil, syscall.OPEN_ALWAYS, 0, 0)
	if errors.Is(err, syscall.Errno(32)) { // ERROR_SHARING_VIOLATION
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return func() { _ = syscall.CloseHandle(handle) }, nil
}
