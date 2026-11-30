// Package keychain keeps the App's credentials in the login Keychain through
// mygo.Secrets: one JSON value under the app's identifier, never a file.
package keychain

import (
	"encoding/json"
	"errors"
	"fmt"
	"pal/apps/mac/internal/flavor"

	"github.com/egoist/mygo"

	"pal/apps/mac/internal/palapi"
)

// Service is the App's identifier from mygo.json. mygo.Secrets uses it as the
// keychain service, so `mygo dev` and the installed app keep separate values.
var Service = flavor.KeychainService()

// CredentialsAccount is the item the credentials are kept in.
const CredentialsAccount = "credentials"

// Store implements palapi.Store on top of mygo.Secrets.
type Store struct {
	secrets mygo.SecretsModule
	account string
}

var _ palapi.Store = (*Store)(nil)

// NewAccount returns the store of the item account of the App's service:
// Heya for friends signed with the Developer ID keeps the credentials under
// a name of its own (keychainPrefix in package main).
func NewAccount(account string) *Store {
	return &Store{secrets: mygo.Secrets.Service(Service), account: account}
}

// Load reads the credentials, or palapi.ErrNoCredentials before pairing.
func (s *Store) Load() (palapi.Credentials, error) {
	raw, err := s.secrets.Get(s.account)
	if errors.Is(err, mygo.ErrSecretNotFound) {
		return palapi.Credentials{}, palapi.ErrNoCredentials
	}
	if err != nil {
		return palapi.Credentials{}, fmt.Errorf("keychain: read credentials: %w", err)
	}
	var credentials palapi.Credentials
	if err := json.Unmarshal(raw, &credentials); err != nil {
		// The stored value may be damaged; it is never echoed.
		return palapi.Credentials{}, errors.New("keychain: stored credentials are unreadable")
	}
	return credentials, nil
}

// Save replaces the stored credentials with one JSON value.
func (s *Store) Save(credentials palapi.Credentials) error {
	raw, err := json.Marshal(credentials)
	if err != nil {
		return fmt.Errorf("keychain: encode credentials: %w", err)
	}
	if len(raw) > mygo.MaxSecretSize {
		return fmt.Errorf("keychain: credentials are %d bytes, more than the keychain keeps (%d)", len(raw), mygo.MaxSecretSize)
	}
	if err := s.secrets.Set(s.account, raw); err != nil {
		return fmt.Errorf("keychain: save credentials: %w", err)
	}
	return nil
}

// Delete forgets the credentials. Deleting nothing is not an error.
func (s *Store) Delete() error {
	if err := s.secrets.Delete(s.account); err != nil && !errors.Is(err, mygo.ErrSecretNotFound) {
		return fmt.Errorf("keychain: delete credentials: %w", err)
	}
	return nil
}

// Item is another secret of the App's service: the cloud account's session
// (internal/cloud), under its own account name.
type Item struct {
	secrets mygo.SecretsModule
	account string
}

// NewItem returns the item name of the App's service.
func NewItem(name string) *Item { return &Item{secrets: mygo.Secrets.Service(Service), account: name} }

// Load reads the item; nil and no error when there is none.
func (i *Item) Load() ([]byte, error) {
	raw, err := i.secrets.Get(i.account)
	if errors.Is(err, mygo.ErrSecretNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("keychain: read %s: %w", i.account, err)
	}
	return raw, nil
}

// Save replaces the item.
func (i *Item) Save(raw []byte) error {
	if len(raw) > mygo.MaxSecretSize {
		return fmt.Errorf("keychain: %s is %d bytes, more than the keychain keeps (%d)", i.account, len(raw), mygo.MaxSecretSize)
	}
	if err := i.secrets.Set(i.account, raw); err != nil {
		return fmt.Errorf("keychain: save %s: %w", i.account, err)
	}
	return nil
}

// Delete forgets the item. Deleting nothing is not an error.
func (i *Item) Delete() error {
	if err := i.secrets.Delete(i.account); err != nil && !errors.Is(err, mygo.ErrSecretNotFound) {
		return fmt.Errorf("keychain: delete %s: %w", i.account, err)
	}
	return nil
}
