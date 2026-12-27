//go:build darwin

#include "chromecast_browse_darwin.h"

#include <arpa/inet.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>

// pump waits up to ms for ref's socket and handles what arrived: -1 once the
// connection to mDNSResponder is broken.
static int pump(DNSServiceRef ref, int ms) {
	int fd = DNSServiceRefSockFD(ref);
	if (fd < 0 || fd >= FD_SETSIZE) return -1;
	fd_set set;
	FD_ZERO(&set);
	FD_SET(fd, &set);
	struct timeval tv = {ms / 1000, (ms % 1000) * 1000};
	if (select(fd + 1, &set, NULL, NULL, &tv) > 0 && DNSServiceProcessResult(ref) != kDNSServiceErr_NoError) return -1;
	return 0;
}

static void browsed(DNSServiceRef ref, DNSServiceFlags flags, uint32_t iface, DNSServiceErrorType err,
	const char *name, const char *type, const char *domain, void *ctx) {
	peliCastBrowser *b = ctx;
	if (err != kDNSServiceErr_NoError || b->n >= (int)(sizeof b->events / sizeof b->events[0])) return;
	peliCastEvent *e = &b->events[b->n++];
	e->add = (flags & kDNSServiceFlagsAdd) != 0;
	e->iface = iface;
	strlcpy(e->name, name, sizeof e->name);
	strlcpy(e->type, type, sizeof e->type);
	strlcpy(e->domain, domain, sizeof e->domain);
}

peliCastBrowser *peli_cast_browse_start(void) {
	peliCastBrowser *b = calloc(1, sizeof *b);
	if (!b) return NULL;
	if (DNSServiceBrowse(&b->ref, 0, 0, "_googlecast._tcp", NULL, browsed, b) != kDNSServiceErr_NoError) {
		free(b);
		return NULL;
	}
	return b;
}

int peli_cast_browse_poll(peliCastBrowser *b, int timeout_ms) {
	b->n = 0;
	// One reply can fill events with several callbacks.
	if (pump(b->ref, timeout_ms) != 0) return -1;
	return b->n;
}

void peli_cast_browse_stop(peliCastBrowser *b) {
	DNSServiceRefDeallocate(b->ref);
	free(b);
}

static void txt_value(uint16_t txtLen, const unsigned char *txt, const char *key, char *out, size_t size) {
	uint8_t len = 0;
	const void *v = TXTRecordGetValuePtr(txtLen, txt, key, &len);
	size_t n = v && len < size ? len : 0;
	if (n) memcpy(out, v, n);
	out[n] = 0;
}

static void resolved(DNSServiceRef ref, DNSServiceFlags flags, uint32_t iface, DNSServiceErrorType err,
	const char *fullname, const char *host, uint16_t port, uint16_t txtLen, const unsigned char *txt, void *ctx) {
	peliCastService *s = ctx;
	if (err != kDNSServiceErr_NoError) return;
	strlcpy(s->host, host, sizeof s->host);
	s->port = ntohs(port);
	txt_value(txtLen, txt, "id", s->id, sizeof s->id);
	txt_value(txtLen, txt, "fn", s->fn, sizeof s->fn);
	txt_value(txtLen, txt, "md", s->md, sizeof s->md);
	s->done = 1;
}

int peli_cast_resolve(const peliCastEvent *e, int timeout_ms, peliCastService *out) {
	memset(out, 0, sizeof *out);
	DNSServiceRef ref = NULL;
	if (DNSServiceResolve(&ref, 0, e->iface, e->name, e->type, e->domain, resolved, out) != kDNSServiceErr_NoError) return 0;
	for (int waited = 0; !out->done && waited < timeout_ms; waited += 250) {
		if (pump(ref, 250) != 0) break;
	}
	DNSServiceRefDeallocate(ref);
	return out->done;
}
