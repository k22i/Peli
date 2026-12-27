package cast

import (
	"net/netip"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

var (
	testModTime = time.Unix(1_700_000_000, 0)
	testSource  = netip.MustParseAddr("192.168.1.9")
)

// mdnsAnswer is what a Chromecast answers the browser's question with.
func mdnsAnswer(t *testing.T) []byte {
	t.Helper()
	header := func(name string) dnsmessage.ResourceHeader {
		return dnsmessage.ResourceHeader{Name: dnsmessage.MustNewName(name), Class: dnsmessage.ClassINET, TTL: 120}
	}
	instance := "Chromecast-abc." + castService
	msg := dnsmessage.Message{
		Header:  dnsmessage.Header{Response: true},
		Answers: []dnsmessage.Resource{{Header: header(castService), Body: &dnsmessage.PTRResource{PTR: dnsmessage.MustNewName(instance)}}},
		Additionals: []dnsmessage.Resource{
			{Header: header(instance), Body: &dnsmessage.SRVResource{Port: 8010, Target: dnsmessage.MustNewName("abc.local.")}},
			{Header: header(instance), Body: &dnsmessage.TXTResource{TXT: []string{"id=abc", "fn=Living room", "md=Chromecast Ultra"}}},
			{Header: header("abc.local."), Body: &dnsmessage.AResource{A: [4]byte{192, 168, 1, 20}}},
		},
	}
	data, err := msg.Pack()
	if err != nil {
		t.Fatal(err)
	}
	return data
}
