// UNUserNotificationCenter for internal/notify (ADR-0069). Every function
// blocks until the system answers and does nothing without a bundle.
#define PELI_NOTIFY_GRANTED 0
#define PELI_NOTIFY_DENIED 1
#define PELI_NOTIFY_UNDETERMINED 2
#define PELI_NOTIFY_UNSUPPORTED 3

int peli_notify_permission(void);
int peli_notify_request(void);
// The pending reminders as JSON [{"ident","at"}], for the caller to free.
char *peli_notify_pending(void);
// remove is a JSON array of identifiers, add one of requests. 0 on success.
int peli_notify_apply(const char *remove, const char *add);
