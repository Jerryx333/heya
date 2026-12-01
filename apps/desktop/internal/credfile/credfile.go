// Package credfile keeps the App's credentials in a file only its user can
// read, for Heya for friends while it was signed ad hoc (decided
//): the login keychain knows such an App by its code signature, which
// every update changes, so each new version would ask for the user's
// password before it could read the credentials the last one saved, and
// ask again on denial. The owner's builds keep them in the keychain
// (internal/keychain), and so does Heya for friends signed with the
// Developer ID, whose signature stays the App's across updates: it moves
// the files of an ad-hoc version there (moveCredentialFiles in package
// main). Ad-hoc test builds still use them.
//
// The credentials hold the device's private key and tokens. Heya for
// friends has no relay yet and heya listens on the loopback only, so a copy
// of the file reaches no heya from another machine; the user's other
// programs can read heya's own state in ~/.heya anyway. Once it has a relay,
// a copy would reach heya through it until the device is revoked (heya app
// revoke), and the credentials should go back to the keychain.
//
// The file is the user's alone by its mode, 0600, and Heya strips any ACL
// from it as it writes it, since a file inherits its directory's. It holds
// as long as the directory, ~/.config/heya, is the user's alone to write.
package credfile

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"heya/apps/desktop/internal/heyaapi"
)

// maxSize is far more than credentials take: a damaged file is not read whole.
const maxSize = 1 << 20

// Store implements heyaapi.Store with a file.
type Store struct {
	path string
}

var _ heyaapi.Store = (*Store)(nil)

// New returns the store of the file credentials.json in dir, such as
// ~/.config/heya.
func New(dir string) *Store {
	return &Store{path: filepath.Join(dir, "credentials.json")}
}

// Load reads the credentials, or heyaapi.ErrNoCredentials before pairing.
// Only a file is read: not through a symbolic link, and not a FIFO, whose
// open would wait for a writer. Either fails as damaged credentials do, and
// the next pairing saves a file in its place. A file others could read is
// made the user's alone first.
func (s *Store) Load() (heyaapi.Credentials, error) {
	data, err := readPrivate(s.path, "credentials")
	if errors.Is(err, fs.ErrNotExist) {
		return heyaapi.Credentials{}, heyaapi.ErrNoCredentials
	}
	if err != nil {
		return heyaapi.Credentials{}, err
	}
	var credentials heyaapi.Credentials
	if err := json.Unmarshal(data, &credentials); err != nil {
		// The stored value may be damaged; it is never echoed.
		return heyaapi.Credentials{}, errors.New("credfile: stored credentials are unreadable")
	}
	return credentials, nil
}

// Save replaces the stored credentials: written whole to a file of the
// user's alone beside it, then renamed over it, so a read finds the old
// ones or the new. That file has no ACL before they are written to it.
func (s *Store) Save(credentials heyaapi.Credentials) error {
	data, err := json.Marshal(credentials)
	if err != nil {
		return fmt.Errorf("credfile: encode credentials: %w", err)
	}
	return writePrivate(s.path, data, "credentials")
}

// Exists says whether there is a file, readable or not: a Heya signed with
// the Developer ID keeps using one the keychain has not taken yet.
func (s *Store) Exists() bool { return exists(s.path) }

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// Delete forgets the credentials. Deleting nothing is not an error.
func (s *Store) Delete() error { return deletePrivate(s.path, "credentials") }

// Blob is another file kept as the credentials are: the cloud account's
// session (internal/cloud), beside credentials.json.
type Blob struct{ path string }

// NewBlob returns the store of the file name in dir.
func NewBlob(dir, name string) *Blob { return &Blob{path: filepath.Join(dir, name)} }

// Load reads the file; nil and no error when there is none.
func (b *Blob) Load() ([]byte, error) {
	data, err := readPrivate(b.path, "session")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return data, err
}

// Exists says whether there is a file, readable or not.
func (b *Blob) Exists() bool { return exists(b.path) }

// Save replaces the file whole.
func (b *Blob) Save(data []byte) error { return writePrivate(b.path, data, "session") }

// Delete removes the file; removing nothing is not an error.
func (b *Blob) Delete() error { return deletePrivate(b.path, "session") }
