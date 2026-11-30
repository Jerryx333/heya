package report

import (
	"errors"
	"os"
	"syscall"
)

// Open the final component itself and check the open handle before reading.
func openReport(path string) (*os.File, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil, syscall.OPEN_EXISTING, syscall.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	info := syscall.ByHandleFileInformation{}
	kind, err := syscall.GetFileType(handle)
	if err == nil && kind != syscall.FILE_TYPE_DISK {
		err = errors.New("report: not a disk file")
	}
	if err == nil {
		err = syscall.GetFileInformationByHandle(handle, &info)
	}
	if err == nil && info.FileAttributes&(syscall.FILE_ATTRIBUTE_REPARSE_POINT|syscall.FILE_ATTRIBUTE_DIRECTORY) != 0 {
		err = errors.New("report: not a regular file")
	}
	if err != nil {
		_ = syscall.CloseHandle(handle)
		return nil, err
	}
	return os.NewFile(uintptr(handle), path), nil
}
