// Chromecast discovery through the system's DNS-SD (ADR-0068): mDNSResponder
// does the multicast, which on iOS an app may not without an entitlement.
#ifndef PELI_CAST_BROWSE_DARWIN_H
#define PELI_CAST_BROWSE_DARWIN_H

#include <dns_sd.h>
#include <stdint.h>

typedef struct {
	int add; // 1 appeared, 0 went
	uint32_t iface;
	char name[256], type[256], domain[256];
} peliCastEvent;

typedef struct {
	DNSServiceRef ref;
	int n;
	peliCastEvent events[64];
} peliCastBrowser;

typedef struct {
	int done;
	char host[1025];
	uint16_t port;
	char id[256], fn[256], md[256];
} peliCastService;

// peli_cast_browse_start returns NULL when DNS-SD refuses.
peliCastBrowser *peli_cast_browse_start(void);
// peli_cast_browse_poll waits up to timeout_ms and fills b->events: their
// number, or -1 once the browse has failed.
int peli_cast_browse_poll(peliCastBrowser *b, int timeout_ms);
void peli_cast_browse_stop(peliCastBrowser *b);
// peli_cast_resolve fills out for one service: 1 done, 0 no answer in time.
int peli_cast_resolve(const peliCastEvent *e, int timeout_ms, peliCastService *out);

#endif
