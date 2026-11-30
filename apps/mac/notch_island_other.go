//go:build !darwin

package main

import "github.com/egoist/mygo"

func setNotchWindowLevel(*mygo.Window) {}
