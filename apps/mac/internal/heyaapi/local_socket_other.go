//go:build !darwin && !linux

package heyaapi

import (
	"errors"
	"net"
)

const localSocketSupported = false

func localDirectoryStat(string) (localDirectory, error) {
	return localDirectory{}, errors.ErrUnsupported
}
func localPeerUID(*net.UnixConn) (uint32, error) { return 0, errors.ErrUnsupported }
