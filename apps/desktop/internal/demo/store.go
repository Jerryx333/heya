//go:build js && wasm

package demo

import "heya/apps/desktop/internal/heyaapi"

// PairedStore holds a pairing made up in the page, so the App starts
// connected; the key is new on every load and never leaves it.
func PairedStore() heyaapi.Store {
	store := heyaapi.NewMemoryStore()
	key, err := heyaapi.GenerateKey()
	if err != nil {
		return store
	}
	der, err := heyaapi.MarshalPrivateKey(key)
	if err != nil {
		return store
	}
	_ = store.Save(heyaapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "demo-device", PrivateKey: der})
	return store
}
