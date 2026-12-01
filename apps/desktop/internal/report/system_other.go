//go:build !darwin && !windows

package report

// System metadata is unavailable on these platforms.
func System() (system, model string) { return "", "" }
