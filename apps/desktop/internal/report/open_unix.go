//go:build !js && !windows

package report

import (
	"os"
	"syscall"
)

// openReport opens no symbolic link and waits on no FIFO.
func openReport(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}
