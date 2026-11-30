//go:build darwin || linux

package heyaapi

import (
	"errors"
	"net"
	"os"
	"syscall"
)

const localSocketSupported = true

func localDirectoryStat(path string) (localDirectory, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return localDirectory{}, err
	}
	stat := info.Sys().(*syscall.Stat_t)
	mode := info.Mode() & (os.ModePerm | os.ModeSetuid | os.ModeSetgid | os.ModeSticky)
	if !info.IsDir() || mode != 0700 || stat.Uid != uint32(os.Getuid()) {
		return localDirectory{}, errors.New("heyaapi: unsafe local socket directory")
	}
	return localDirectory{dev: uint64(stat.Dev), ino: stat.Ino, uid: stat.Uid, mode: mode}, nil
}

func localPeerUID(conn *net.UnixConn) (uint32, error) {
	raw, err := conn.SyscallConn()
	if err != nil {
		return 0, err
	}
	var uid uint32
	var peerErr error
	if err := raw.Control(func(fd uintptr) { uid, peerErr = peerUID(int(fd)) }); err != nil {
		return 0, err
	}
	return uid, peerErr
}
