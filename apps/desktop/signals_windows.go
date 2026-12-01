package main

import "os"

// The log dump and ignored hangup are POSIX signal handlers. Windows has
// no equivalent signals. A native trigger for log dumps can be added later.
var watchedSignals []os.Signal
var hangup os.Signal
