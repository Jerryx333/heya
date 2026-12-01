package main

import "testing"

// modelPrefsFileFor is where the picker keeps 最近用过 and 收藏; tests keep them in memory.
func modelPrefsFileFor() string {
	if testing.Testing() {
		return ""
	}
	return defaultModelPrefsFile()
}
