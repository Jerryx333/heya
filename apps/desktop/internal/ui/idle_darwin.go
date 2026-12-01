//go:build darwin

package ui

import (
	"math"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

// InputIdle reports seconds since the last keyboard/mouse event and whether
// the screen is locked. A negative idle means the data
// could not be read; callers treat that as recent input so an unavailable API
// never marks someone away. Host-only: features get it through features.Context.
func InputIdle() (float64, bool) {
	idleAPI.once.Do(initIdle)
	if !idleAPI.ok {
		return -1, false
	}
	idle := idleAPI.seconds(kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType)
	if math.IsNaN(idle) || math.IsInf(idle, 0) || idle < 0 {
		idle = -1
	}
	return idle, screenLocked()
}

const (
	kCGEventSourceStateCombinedSessionState = 0
	kCGAnyInputEventType                    = 0xFFFFFFFF // (CGEventType)~0
	kCFStringEncodingUTF8                   = 0x08000100
)

var idleAPI struct {
	once      sync.Once
	ok        bool
	seconds   func(state int32, event uint32) float64
	session   func() unsafe.Pointer
	cfString  func(alloc unsafe.Pointer, cstr *byte, encoding uint32) unsafe.Pointer
	cfDictGet func(dict, key unsafe.Pointer) unsafe.Pointer
	cfBoolVal func(boolean unsafe.Pointer) uint8
	cfTypeID  func(cf unsafe.Pointer) uint
	cfBoolID  func() uint
	cfRelease func(cf unsafe.Pointer)
}

func initIdle() {
	cg, err := purego.Dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return
	}
	cf, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return
	}
	fns := []struct {
		lib  uintptr
		name string
		fn   any
	}{
		{cg, "CGEventSourceSecondsSinceLastEventType", &idleAPI.seconds},
		{cg, "CGSessionCopyCurrentDictionary", &idleAPI.session},
		{cf, "CFStringCreateWithCString", &idleAPI.cfString},
		{cf, "CFDictionaryGetValue", &idleAPI.cfDictGet},
		{cf, "CFBooleanGetValue", &idleAPI.cfBoolVal},
		{cf, "CFGetTypeID", &idleAPI.cfTypeID},
		{cf, "CFBooleanGetTypeID", &idleAPI.cfBoolID},
		{cf, "CFRelease", &idleAPI.cfRelease},
	}
	for _, f := range fns {
		sym, err := purego.Dlsym(f.lib, f.name)
		if err != nil {
			return
		}
		purego.RegisterFunc(f.fn, sym)
	}
	idleAPI.ok = true
}

// screenLocked reads CGSSessionScreenIsLocked from the current session's
// dictionary. That key is not in the public SDK header but is the long-standing
// entry holding a CFBoolean. No GUI session or an unreadable key means unlocked.
func screenLocked() bool {
	dict := idleAPI.session()
	if dict == nil {
		return false
	}
	defer idleAPI.cfRelease(dict)
	keyBytes := []byte("CGSSessionScreenIsLocked\x00")
	key := idleAPI.cfString(nil, &keyBytes[0], kCFStringEncodingUTF8)
	if key == nil {
		return false
	}
	defer idleAPI.cfRelease(key)
	value := idleAPI.cfDictGet(dict, key)
	if value == nil || idleAPI.cfTypeID(value) != idleAPI.cfBoolID() {
		return false
	}
	return idleAPI.cfBoolVal(value) != 0
}
