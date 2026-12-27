//go:build !darwin && !windows

package updates

import "fmt"

// installed: Linux is deferred until after v1.0 (#103).
type installed struct{}

func (installed) Where() (string, Reason) { return "", Unsupported }

func (installed) Check(string, string, string) error {
	return fmt.Errorf("%w: no install strategy on this OS", ErrMismatch)
}
