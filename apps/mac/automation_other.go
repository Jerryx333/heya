//go:build !darwin

package main

// automationStatus: only macOS keeps this permission.
func automationStatus(string, bool) string { return "unknown" }
