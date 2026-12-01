//go:build !windows

package heyacli

import (
	"os/exec"
	"syscall"
)

func (w Where) locate() (Engine, error) { return w.locateMac(), nil }
func configureCommand(cmd *exec.Cmd, _ Engine) {
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
}
