//go:build darwin

package main

import (
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

// automationStatus is whether macOS lets Heya send Apple Events to the app
// with that bundle ID (Settings → Permissions): "granted", "denied",
// "ask" when macOS has not asked the owner yet, "closed" when that app is
// not running (macOS only answers for a running one), "unknown" otherwise.
// With ask, macOS shows its question when it has not yet, and this waits for
// the answer: never call it on the main thread. Heya's osascript child (Open
// in Terminal → Ghostty) is held to Heya's own grant, which is the one read.
func automationStatus(bundle string, ask bool) string {
	automation.once.Do(func() {
		lib, err := purego.Dlopen("/System/Library/Frameworks/CoreServices.framework/CoreServices", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		for name, fn := range map[string]any{
			"AECreateDesc": &automation.create, "AEDisposeDesc": &automation.dispose,
			"AEDeterminePermissionToAutomateTarget": &automation.determine,
		} {
			sym, err := purego.Dlsym(lib, name)
			if err != nil {
				return
			}
			purego.RegisterFunc(fn, sym)
		}
		automation.ok = true
	})
	if !automation.ok || bundle == "" {
		return "unknown"
	}
	// An AEDesc is a type and a handle, 12 bytes as Apple Events packs it;
	// only the system reads it.
	var desc [16]byte
	id := []byte(bundle)
	const typeApplicationBundleID, typeWildCard = 0x62756e64, 0x2a2a2a2a // 'bund', '****'
	if automation.create(typeApplicationBundleID, unsafe.Pointer(&id[0]), len(id), unsafe.Pointer(&desc[0])) != 0 {
		return "unknown"
	}
	defer automation.dispose(unsafe.Pointer(&desc[0]))
	switch automation.determine(unsafe.Pointer(&desc[0]), typeWildCard, typeWildCard, ask) {
	case 0:
		return "granted"
	case -1743: // errAEEventNotPermitted
		return "denied"
	case -1744: // errAEEventWouldRequireUserConsent
		return "ask"
	case -600: // procNotFound
		return "closed"
	}
	return "unknown"
}

var automation struct {
	once      sync.Once
	ok        bool
	create    func(kind uint32, data unsafe.Pointer, size int, desc unsafe.Pointer) int16
	dispose   func(desc unsafe.Pointer) int16
	determine func(target unsafe.Pointer, class, id uint32, ask bool) int32
}
