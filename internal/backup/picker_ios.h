// Show the document picker, to export the file at path or to choose one to
// open. Each returns -1 if there is no screen to show it over; otherwise
// peliBackupPicked (Go) is called once, with "" if the user cancelled.
int peli_backup_export(const char *path);
int peli_backup_import(void);
