//go:build js && wasm

package demo

import (
	"context"
	"encoding/base64"
	"syscall/js"
)

// jsEnglish is English's service, the plugin's own TypeScript bundled for
// the page (web-demo/english): window.heyaEnglish.route(method, path, body)
// answers a promise of {status, body}.
type jsEnglish struct{}

// English is the page's English service, or nil when the bundle did not load.
func English() Plugin {
	if g := js.Global().Get("heyaEnglish"); g.IsUndefined() || g.IsNull() {
		return nil
	}
	return jsEnglish{}
}

func (jsEnglish) Call(ctx context.Context, method, path string, body []byte) (int, []byte) {
	type answer struct {
		status int
		body   []byte
	}
	done := make(chan answer, 1)
	var then, fail js.Func
	then = js.FuncOf(func(_ js.Value, args []js.Value) any {
		r := args[0]
		body := []byte(r.Get("body").String())
		if b64 := r.Get("base64"); b64.Truthy() { // audio
			body, _ = base64.StdEncoding.DecodeString(string(body))
		}
		done <- answer{r.Get("status").Int(), body}
		return nil
	})
	fail = js.FuncOf(func(js.Value, []js.Value) any {
		done <- answer{500, []byte(`{"error":"internal"}`)}
		return nil
	})
	defer then.Release()
	defer fail.Release()
	js.Global().Get("heyaEnglish").Call("route", method, path, string(body)).Call("then", then, fail)
	select {
	case a := <-done:
		return a.status, a.body
	case <-ctx.Done():
		return 499, []byte(`{"error":"cancelled"}`)
	}
}
