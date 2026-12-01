package heyaapi

import (
	"crypto/ecdsa"
	"errors"
	"fmt"
	"sync"
)

// ErrNoCredentials is what Store.Load returns before the device has paired.
var ErrNoCredentials = errors.New("heyaapi: no stored credentials")

// Credentials is the one thing a device keeps after pairing: where the daemon
// is, which device it is, its private key, and the Access token if there is
// one.
type Credentials struct {
	Socket     string       `json:"socket,omitempty"`
	Instance   string       `json:"instance,omitempty"`
	URL        string       `json:"url"`
	DeviceID   string       `json:"deviceId"`
	PrivateKey []byte       `json:"privateKey"` // PKCS#8 DER
	Access     *AccessToken `json:"access,omitempty"`
	// Relay is how to reach heya through the Heya relay; Route picks it
	// (RouteRelay) or the URL (RouteDirect).
	Relay *RelayInfo `json:"relay,omitempty"`
	Route string     `json:"route,omitempty"`
	// RecoveryCloudDevice binds a replacement local key to the cloud device
	// whose key could no longer claim a local pairing on Windows.
	RecoveryCloudDevice string `json:"recoveryCloudDevice,omitempty"`
}

// String never prints the private key or the Access token.
func (c Credentials) String() string {
	return fmt.Sprintf("Credentials(url=%s, device=%s)", c.URL, c.DeviceID)
}

// GoString never prints the private key or the Access token.
func (c Credentials) GoString() string { return c.String() }

// Key reads the stored private key.
func (c Credentials) Key() (*ecdsa.PrivateKey, error) {
	return ParsePrivateKey(c.PrivateKey)
}

// Signer builds the signer for this device. Before pairing DeviceID is empty;
// after pairing set it from the pair response.
func (c Credentials) Signer() (*Signer, error) {
	key, err := c.Key()
	if err != nil {
		return nil, err
	}
	signer := NewSigner(key)
	signer.DeviceID = c.DeviceID
	signer.Access = c.Access
	return signer, nil
}

// Store keeps one Credentials value: the login keychain in the app, memory in
// tests.
type Store interface {
	Load() (Credentials, error)
	Save(Credentials) error
	Delete() error
}

// MemoryStore is an in-memory Store for tests and the web demo (internal/demo,
// js only, so deadcode on the Mac build lists it). It is safe for concurrent use.
type MemoryStore struct {
	mu    sync.Mutex
	value *Credentials
}

var _ Store = (*MemoryStore)(nil)

// NewMemoryStore returns an empty MemoryStore.
func NewMemoryStore() *MemoryStore { return &MemoryStore{} }

// Load returns the saved credentials, or ErrNoCredentials.
func (m *MemoryStore) Load() (Credentials, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.value == nil {
		return Credentials{}, ErrNoCredentials
	}
	copied := *m.value
	copied.PrivateKey = append([]byte(nil), m.value.PrivateKey...)
	if m.value.Relay != nil {
		info := *m.value.Relay
		copied.Relay = &info
	}
	if m.value.Access != nil {
		access := *m.value.Access
		copied.Access = &access
	}
	return copied, nil
}

// Save replaces the stored credentials.
func (m *MemoryStore) Save(value Credentials) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	copied := value
	copied.PrivateKey = append([]byte(nil), value.PrivateKey...)
	if value.Relay != nil {
		info := *value.Relay
		copied.Relay = &info
	}
	if value.Access != nil {
		access := *value.Access
		copied.Access = &access
	}
	m.value = &copied
	return nil
}

// Delete forgets the credentials.
func (m *MemoryStore) Delete() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.value = nil
	return nil
}
