package cast

import (
	"encoding/binary"
	"errors"
	"io"
)

// Cast v2 frames a protobuf CastMessage behind its 4-byte length. Its six
// fields are written by hand here, rather than adding a protobuf dependency.

// Namespaces.
const (
	nsConnection = "urn:x-cast:com.google.cast.tp.connection"
	nsHeartbeat  = "urn:x-cast:com.google.cast.tp.heartbeat"
	nsReceiver   = "urn:x-cast:com.google.cast.receiver"
	nsMedia      = "urn:x-cast:com.google.cast.media"
)

const maxFrame = 1 << 20

type castMessage struct {
	source, destination, namespace, payload string
}

var errFrame = errors.New("cast: bad message")

// encodeFrame builds a whole frame, length included. Fields: 1 protocol
// version (0), 2 source, 3 destination, 4 namespace, 5 payload type (0,
// string), 6 payload.
func encodeFrame(m castMessage) []byte {
	b := make([]byte, 4, 4+len(m.source)+len(m.destination)+len(m.namespace)+len(m.payload)+32)
	b = append(b, 1<<3, 0)
	text := func(field byte, s string) {
		b = append(b, field<<3|2)
		b = binary.AppendUvarint(b, uint64(len(s)))
		b = append(b, s...)
	}
	text(2, m.source)
	text(3, m.destination)
	text(4, m.namespace)
	b = append(b, 5<<3, 0)
	text(6, m.payload)
	binary.BigEndian.PutUint32(b, uint32(len(b)-4))
	return b
}

func readFrame(r io.Reader) (castMessage, error) {
	var head [4]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return castMessage{}, err
	}
	n := binary.BigEndian.Uint32(head[:])
	if n > maxFrame {
		return castMessage{}, errFrame
	}
	body := make([]byte, n)
	if _, err := io.ReadFull(r, body); err != nil {
		return castMessage{}, err
	}
	return decodeMessage(body)
}

func decodeMessage(b []byte) (castMessage, error) {
	var m castMessage
	for len(b) > 0 {
		key, n := binary.Uvarint(b)
		if n <= 0 {
			return m, errFrame
		}
		b = b[n:]
		switch key & 7 {
		case 0:
			if _, n = binary.Uvarint(b); n <= 0 {
				return m, errFrame
			}
			b = b[n:]
		case 2:
			length, n := binary.Uvarint(b)
			if n <= 0 || length > uint64(len(b)-n) {
				return m, errFrame
			}
			value := b[n : n+int(length)]
			b = b[n+int(length):]
			switch key >> 3 {
			case 2:
				m.source = string(value)
			case 3:
				m.destination = string(value)
			case 4:
				m.namespace = string(value)
			case 6:
				m.payload = string(value)
			}
		default:
			return m, errFrame
		}
	}
	return m, nil
}
