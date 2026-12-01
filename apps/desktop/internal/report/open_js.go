//go:build js

package report

import "os"

func openReport(path string) (*os.File, error) { return os.Open(path) }
