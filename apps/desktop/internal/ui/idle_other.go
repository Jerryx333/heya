//go:build !darwin

package ui

// InputIdle is unavailable off macOS (for example the js/wasm web demo): a
// negative idle means "unknown", which callers read as recent input so they
// never report someone away.
func InputIdle() (float64, bool) { return -1, false }
