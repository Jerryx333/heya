//go:build !darwin

package main

// keychainQuietly: only macOS has the login keychain.
func keychainQuietly(fn func() error) error { return fn() }
