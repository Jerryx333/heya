//go:build js && wasm

package demo

import "syscall/js"

// OnHidden calls f with true when the page goes to the background, false
// when it is back.
func OnHidden(f func(bool)) {
	doc := js.Global().Get("document")
	doc.Call("addEventListener", "visibilitychange", js.FuncOf(func(js.Value, []js.Value) any {
		f(doc.Get("hidden").Bool())
		return nil
	}))
}
