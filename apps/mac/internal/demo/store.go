//go:build js && wasm

package demo

import "pal/apps/mac/internal/palapi"

// PairedStore holds a pairing made up in the page, so the App starts
// connected; the key is new on every load and never leaves it.
func PairedStore() palapi.Store {
	store := palapi.NewMemoryStore()
	key, err := palapi.GenerateKey()
	if err != nil {
		return store
	}
	der, err := palapi.MarshalPrivateKey(key)
	if err != nil {
		return store
	}
	_ = store.Save(palapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "demo-device", PrivateKey: der})
	return store
}
