//go:build !darwin && !windows

package notify

import "errors"

// unsupported is Linux: no notifications (ADR-0069).
type unsupported struct{}

func newPlatform() platform { return unsupported{} }

func (unsupported) permission() string       { return PermissionUnsupported }
func (unsupported) request() (string, error) { return PermissionUnsupported, nil }
func (unsupported) pending() ([]entry, error) {
	return nil, errors.ErrUnsupported
}
func (unsupported) apply([]string, []item) error { return errors.ErrUnsupported }
