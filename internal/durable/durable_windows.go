package durable

import (
	"errors"

	"golang.org/x/sys/windows"
)

func replacementBusy(err error) bool {
	return errors.Is(err, windows.ERROR_ACCESS_DENIED) || errors.Is(err, windows.ERROR_SHARING_VIOLATION)
}

func syncDir(string) error { return nil }
