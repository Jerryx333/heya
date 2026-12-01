//go:build darwin

package main

import (
	"errors"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

var errKeychainLocked = errors.New("the login keychain is locked")

// keychainQuietly runs fn only while the default (login) keychain is
// unlocked, and with the keychain's dialogs off for this process meanwhile:
// a read or a write that would ask the user fails instead
// (errSecInteractionNotAllowed). moveCredentialFiles uses it, before the
// App is up, so that no unlock or password dialog comes at each launch.
func keychainQuietly(fn func() error) error {
	quiet.once.Do(func() {
		lib, err := purego.Dlopen("/System/Library/Frameworks/Security.framework/Security", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		for name, f := range map[string]any{"SecKeychainGetStatus": &quiet.status, "SecKeychainSetUserInteractionAllowed": &quiet.allow} {
			sym, err := purego.Dlsym(lib, name)
			if err != nil {
				return
			}
			purego.RegisterFunc(f, sym)
		}
		quiet.ok = true
	})
	if !quiet.ok {
		return errors.New("the keychain cannot be asked without dialogs")
	}
	// NULL: the default keychain. kSecUnlockStateStatus is bit 0.
	var status uint32
	if quiet.status(nil, &status) != 0 || status&1 == 0 {
		return errKeychainLocked
	}
	if quiet.allow(false) != 0 {
		return errors.New("the keychain's dialogs cannot be turned off")
	}
	defer quiet.allow(true)
	return fn()
}

var quiet struct {
	once   sync.Once
	ok     bool
	status func(keychain unsafe.Pointer, status *uint32) int32
	allow  func(bool) int32
}
