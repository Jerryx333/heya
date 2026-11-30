//go:build js

package firstrun

import "syscall"

// A browser runs no commands: the guide is never shown there.
func newGroup() *syscall.SysProcAttr { return nil }

func joinGroup(int) *syscall.SysProcAttr { return nil }
