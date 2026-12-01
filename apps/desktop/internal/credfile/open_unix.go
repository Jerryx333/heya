//go:build !js && !windows

package credfile

import "syscall"

// openPrivate opens no symbolic link and waits on no FIFO.
const openPrivate = syscall.O_NOFOLLOW | syscall.O_NONBLOCK
