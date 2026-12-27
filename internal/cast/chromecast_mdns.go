package cast

import (
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/dns/dnsmessage"

	"github.com/k22i/Peli/internal/safego"
)

// A small mDNS browser for where there is no system DNS-SD to ask (Windows,
// Linux; ADR-0068). It asks from a port of its own, so responders answer it
// directly ("legacy unicast", RFC 6762 §6.7) and port 5353, which the system
// may hold, is never bound.

const (
	castService = "_googlecast._tcp.local."
	castPort    = 8009
	mdnsEvery   = 5 * time.Second
	// mdnsGone is how long a device stays without answering.
	mdnsGone = 4 * mdnsEvery
)

func mdnsQuery() []byte {
	msg := dnsmessage.Message{Questions: []dnsmessage.Question{{
		Name: dnsmessage.MustNewName(castService),
		Type: dnsmessage.TypePTR,
		// The top bit asks for a unicast answer.
		Class: dnsmessage.ClassINET | 1<<15,
	}}}
	data, err := msg.Pack()
	if err != nil {
		panic(err) // a constant
	}
	return data
}

// parseMDNS reads the Chromecasts an answer from source describes. A record
// the answer lacks falls back to what the device itself shows: its address,
// port 8009, its service name.
func parseMDNS(packet []byte, source netip.Addr) []sighting {
	var msg dnsmessage.Message
	if msg.Unpack(packet) != nil || !msg.Header.Response {
		return nil
	}
	var instances []string
	srv := map[string]*dnsmessage.SRVResource{}
	txt := map[string][]string{}
	addrs := map[string]netip.Addr{}
	for _, records := range [][]dnsmessage.Resource{msg.Answers, msg.Authorities, msg.Additionals} {
		for _, r := range records {
			name := strings.ToLower(r.Header.Name.String())
			switch body := r.Body.(type) {
			case *dnsmessage.PTRResource:
				// TTL 0 is a goodbye.
				if name == castService && r.Header.TTL > 0 {
					instances = append(instances, body.PTR.String())
				}
			case *dnsmessage.SRVResource:
				srv[name] = body
			case *dnsmessage.TXTResource:
				txt[name] = body.TXT
			case *dnsmessage.AResource:
				addrs[name] = netip.AddrFrom4(body.A)
			}
		}
	}
	var out []sighting
	for _, instance := range instances {
		key := strings.ToLower(instance)
		ip, port := source, uint16(castPort)
		if s := srv[key]; s != nil {
			port = s.Port
			if a, ok := addrs[strings.ToLower(s.Target.String())]; ok {
				ip = a
			}
		}
		// Only addresses on the local network: the answer isn't trusted.
		if !ip.IsPrivate() && !ip.IsLinkLocalUnicast() {
			continue
		}
		name := instance
		if len(key) > len(castService) && strings.HasSuffix(key, "."+castService) {
			name = instance[:len(instance)-len(castService)-1]
		}
		fields := map[string]string{}
		for _, entry := range txt[key] {
			k, v, _ := strings.Cut(entry, "=")
			fields[k] = v
		}
		out = append(out, castSighting(name, fields["id"], fields["fn"], fields["md"],
			net.JoinHostPort(ip.String(), strconv.Itoa(int(port)))))
	}
	return out
}

// castSighting builds a sighting from a service name and its TXT values.
func castSighting(instance, id, name, model, addr string) sighting {
	if id == "" {
		id = instance
	}
	if name == "" {
		name = instance
	}
	return sighting{instance: instance, addr: addr, device: Device{ID: id, Kind: KindChromecast, Name: name, Model: model}}
}

// mdnsBrowse asks on every local interface until stopped.
func mdnsBrowse(found func(sighting), gone func(string)) (func(), error) {
	var conns []*net.UDPConn
	for _, ip := range lanIPs() {
		// Bound to the interface's address, so the question leaves by it.
		conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: ip.AsSlice()})
		if err == nil {
			conns = append(conns, conn)
		}
	}
	if len(conns) == 0 {
		// No network now: nothing to find, which is no error.
		return func() {}, nil
	}
	done := make(chan struct{})
	seen := make(chan sighting)
	for _, conn := range conns {
		safego.Go("cast.mdns.read", func() {
			buf := make([]byte, 9000)
			for {
				n, from, err := conn.ReadFromUDPAddrPort(buf)
				if err != nil {
					return
				}
				for _, s := range parseMDNS(buf[:n], from.Addr().Unmap()) {
					select {
					case seen <- s:
					case <-done:
						return
					}
				}
			}
		})
	}
	safego.Go("cast.mdns", func() {
		defer func() {
			for _, conn := range conns {
				conn.Close()
			}
		}()
		group := &net.UDPAddr{IP: net.IPv4(224, 0, 0, 251), Port: 5353}
		query := mdnsQuery()
		ask := func() {
			for _, conn := range conns {
				_, _ = conn.WriteToUDP(query, group)
			}
		}
		ask()
		tick := time.NewTicker(mdnsEvery)
		defer tick.Stop()
		last := map[string]time.Time{}
		for {
			select {
			case <-done:
				return
			case s := <-seen:
				last[s.instance] = time.Now()
				found(s)
			case <-tick.C:
				for instance, at := range last {
					if time.Since(at) > mdnsGone {
						delete(last, instance)
						gone(instance)
					}
				}
				ask()
			}
		}
	})
	return func() { close(done) }, nil
}
