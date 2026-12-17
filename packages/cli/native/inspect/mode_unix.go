//go:build darwin || linux

package main

import "os"

func prepareReplacement(old, staged *os.File) error {
	info, err := old.Stat()
	if err != nil {
		return denied
	}
	return staged.Chmod(info.Mode().Perm())
}
