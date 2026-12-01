package english

import "github.com/egoist/mygo/ui"

// keyRune is the character a key types, as the page reads keys itself: on
// macOS an element gets typed text only while it takes text input (a text
// field, TextCaret), and the page has none, so that no input method can
// compose into a slot; keys come as key presses alone.
func keyRune(key ui.Key) (rune, bool) {
	for i, k := range letterKeys {
		if k == key {
			return rune('a' + i), true
		}
	}
	for i, k := range digitKeys {
		if k == key {
			return rune('0' + i), true
		}
	}
	r, ok := punctuationKeys[key]
	return r, ok
}

func isDigit(key ui.Key) bool {
	for _, k := range digitKeys {
		if k == key {
			return true
		}
	}
	return false
}

var (
	letterKeys = []ui.Key{ui.KeyA, ui.KeyB, ui.KeyC, ui.KeyD, ui.KeyE, ui.KeyF, ui.KeyG, ui.KeyH, ui.KeyI, ui.KeyJ, ui.KeyK, ui.KeyL, ui.KeyM,
		ui.KeyN, ui.KeyO, ui.KeyP, ui.KeyQ, ui.KeyR, ui.KeyS, ui.KeyT, ui.KeyU, ui.KeyV, ui.KeyW, ui.KeyX, ui.KeyY, ui.KeyZ}
	digitKeys       = []ui.Key{ui.Key0, ui.Key1, ui.Key2, ui.Key3, ui.Key4, ui.Key5, ui.Key6, ui.Key7, ui.Key8, ui.Key9}
	punctuationKeys = map[ui.Key]rune{ui.KeyQuote: '\'', ui.KeyComma: ',', ui.KeyPeriod: '.', ui.KeyMinus: '-',
		ui.KeySlash: '/', ui.KeySemicolon: ';',
		// Other punctuation still sounds but does not count; KeyQuote above now types an apostrophe.
		ui.KeyBracketLeft: '[', ui.KeyBracketRight: ']', ui.KeyBackslash: '\\', ui.KeyEqual: '=', ui.KeyBackquote: '`'}
)
