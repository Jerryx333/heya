package wininstall

import (
	"errors"
	"fmt"
	"heya/apps/desktop/locales"
	"syscall"
)

func CheckPath(path string, directory bool) error {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	attrs, err := syscall.GetFileAttributes(name)
	if err != nil {
		return fmt.Errorf("%s: %w", locales.HeyaHostCheckPath(path), err)
	}
	if attrs&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return errors.New(locales.HeyaHostReparsePoint(path))
	}
	if (attrs&syscall.FILE_ATTRIBUTE_DIRECTORY != 0) != directory {
		return errors.New(locales.HeyaHostPathTypeMismatch(path))
	}
	return nil
}

func ErrLocalAppData() error {
	return errors.New(locales.HeyaHostLocalAppDataMustBeAbsolute())
}
