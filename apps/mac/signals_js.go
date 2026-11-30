//go:build js

package main

import "os"

// A browser sends a page no signals.
var watchedSignals []os.Signal

var hangup os.Signal
