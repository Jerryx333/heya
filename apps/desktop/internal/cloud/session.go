package cloud

import (
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
)

// Session is this Mac signed in to the cloud account. Key is the device's
// private key (PKCS DER): kept as the pairing credentials are (keychain,
// or the file of Heya for friends), never printed.
type Session struct {
	Account string `json:"account"`
	Device  string `json:"device"`
	Key     []byte `json:"key"`
	Name    string `json:"name"`   // this Mac's name in the account
	Who     string `json:"who"`    // how they signed in, masked: a***@qq.com, github
	Region  string `json:"region"` // cn | intl: the node tried first
	// Joined: this Mac's heya is in the account (Heya brought it in, or
	// found it there).
	Joined bool `json:"joined,omitempty"`
	// HeyaDevice is that heya's device in the account: once the list no
	// longer has it (removed), it is not joined any more.
	HeyaDevice string `json:"heyaDevice,omitempty"`
	// Cached trial status from the last account read, also used offline.
	Trial     *Trial `json:"trial,omitempty"`
	Activated *bool  `json:"activated,omitempty"`
}

// String never prints the key.
func (s Session) String() string {
	return fmt.Sprintf("Session(account=%s, device=%s)", s.Account, s.Device)
}

// GoString never prints the key.
func (s Session) GoString() string { return s.String() }

// Signer is the session's device and key.
func (s Session) Signer() (Signer, error) {
	key, err := ParseKey(s.Key)
	if err != nil {
		return Signer{}, err
	}
	return Signer{Device: s.Device, Key: key}, nil
}

// ParseKey reads a PKCS P-256 private key.
func ParseKey(der []byte) (*ecdsa.PrivateKey, error) {
	parsed, err := x509.ParsePKCS8PrivateKey(der)
	if err != nil {
		return nil, errors.New("cloud: the stored key is unreadable")
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("cloud: the stored key is not P-256")
	}
	return key, nil
}

// Blob is where the session is kept: a keychain item, or a file of the
// user's alone. Load returns nil and no error when there is none.
type Blob interface {
	Load() ([]byte, error)
	Save([]byte) error
	Delete() error
}

// LoadSession reads the session; nil when signed out.
func LoadSession(b Blob) (*Session, error) {
	raw, err := b.Load()
	if err != nil || raw == nil {
		return nil, err
	}
	var s Session
	if err := json.Unmarshal(raw, &s); err != nil || s.Account == "" || s.Device == "" || len(s.Key) == 0 {
		return nil, errors.New("cloud: the stored session is unreadable")
	}
	return &s, nil
}

// SaveSession keeps s.
func SaveSession(b Blob, s Session) error {
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return b.Save(raw)
}

// MemoryBlob keeps a session in memory: a test double, shared by this
// package's tests and the app's, so it cannot live in a _test.go file
// (deadcode lists it; kept on purpose).
type MemoryBlob struct{ Data []byte }

func (m *MemoryBlob) Load() ([]byte, error) { return m.Data, nil }
func (m *MemoryBlob) Save(b []byte) error   { m.Data = append([]byte(nil), b...); return nil }
func (m *MemoryBlob) Delete() error         { m.Data = nil; return nil }
