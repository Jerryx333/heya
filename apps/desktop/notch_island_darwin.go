package main

import (
	"github.com/ebitengine/purego/objc"
	"github.com/egoist/mygo"
)

func setNotchWindowLevel(win *mygo.Window) {
	nsWindow := objc.ID(win.NativeHandle())
	// The panel keeps mygo's own style, which takes clicks: a borderless
	// style set afterwards left the island unclickable.
	nsWindow.Send(objc.RegisterName("setHasShadow:"), false)
	nsWindow.Send(objc.RegisterName("setOpaque:"), false)
	nsWindow.Send(objc.RegisterName("setBackgroundColor:"), objc.ID(objc.GetClass("NSColor")).Send(objc.RegisterName("clearColor")))
	// Ordinary panels float below the menu bar. Match mygo's tray flyouts.
	const nsPopUpMenuWindowLevel = 101
	nsWindow.Send(objc.RegisterName("setLevel:"), nsPopUpMenuWindowLevel)
}
