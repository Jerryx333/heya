//go:build !js && !windows

package main

import (
	"os"
	"syscall"
)

// watchedSignals are the ones onSignals handles: USR1 for the logs, HUP ignored.
var watchedSignals = []os.Signal{syscall.SIGUSR1, syscall.SIGHUP}

var hangup os.Signal = syscall.SIGHUP
