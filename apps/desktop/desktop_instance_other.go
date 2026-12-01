//go:build !windows && !js

package main

func lockWindowsDesktop(string) (func(), error) { return func() {}, nil }
