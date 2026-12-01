//go:build !js && !windows

package firstrun

import "syscall"

// newGroup starts a process group of its own; joinGroup puts one in pgid's.
func newGroup() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setpgid: true} }

func joinGroup(pgid int) *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true, Pgid: pgid}
}
