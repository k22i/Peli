---
status: accepted
date: 2026-12-27
---

# Backup: a profile saved to a file and merged back into a local profile

Nuvio keeps a synced profile's data. The Guest profile, and any profile made on the device, live only in `peli.db`: a new computer or a reinstall loses them. A backup file carries one profile across.

## Decisions

1. **The file** is gzip-compressed JSON, `Peli-<profile>-<date>.pelibackup`: `{format: "peli-backup", version: 1, app, savedAt, profile: {name}, ...}`, then the profile's library, progress, watched marks, settings, title adjustments, home layout, collections, dismissed Continue Watching titles and, if asked, addons. The list is explicit (`store.Backup`), so a new bucket or setting stays out until it is added on purpose.
2. **What is left out, and why.**
   - **Addons, unless "Include addons" is on.** A configured addon's URL can hold a debrid key. With it off, no addon address is anywhere in the file: the library's `addonBaseUrl` and the anime poster addon are cleared, and artwork, descriptions, ids and the strings inside Nuvio's two blobs are checked. An address is dropped if it is on an installed addon's host, has a user name or a query that looks like a key, or is an RPDB poster (its path is the key). A record whose id is such an address is left out. Built-in `peli://` addons are never saved; every profile is offered them anyway.
   - **Chosen sources.** Each is keyed by the addon's URL, and it is learned again at the next play.
   - **Live TV.** The playlist and guide URLs are secrets in the keychain (ADR-0066), so a source without them is a name and nothing else, and favourites and recents name channels of those sources.
   - **Recent searches.** A search history has no place in a file that gets passed around.
   - **PINs, the profile's Nuvio link, the kids scope, tracking connections, plugins and their settings, downloads, device settings, sync state and the cache.** They are credentials, hashes of accounts, tied to this device, or can be fetched again.
3. **Kids profiles neither save nor restore**, and while one is in use no other profile does either: a file is a way around the parent PIN.
4. **Restore targets a local profile only.** A synced profile's data comes from Nuvio, and writing it locally would either be overwritten by a pull or need pushing thousands of rows. Nothing restored is queued for sync.
5. **Restore merges, in one transaction.** Library and watched marks are joined, and what the profile already has stays. The newer progress wins by `lastWatched`. Settings are replaced, if the saved profile ever saved any; language codes Peli doesn't accept are dropped and unknown fields ignored. Title adjustments, home layout and collections the file has replace the profile's. Addons whose URL the profile lacks go at the end. The counts shown are what changed.
6. **Open reads and checks everything before anything changes.** At most 32 MB on disk and 128 MB unzipped; every record is checked with the store's own rules; a later `version` is refused as `newer`. The parsed file waits in memory under a random token for 10 minutes, one at a time, and a successful restore drops it.
7. **Files.** On the desktop, the system's save and open dialogs; the file is written `0600` and replaced whole or not at all. On iOS, `UIDocumentPickerViewController`: a save writes a temporary file, exports a copy and removes it; an open reads a temporary copy and removes it.

## Not done

- Encrypting the file.
- Restoring into a synced profile.
- Scheduled or automatic backups.
- Declaring `.pelibackup` as a file type, so iOS can't open one from Files into Peli; the picker shows every file.

## Not checked

- The save and open dialogs in a real window, on macOS or Windows.
- The document picker on an iPhone or iPad; the iOS code compiles and vets only.
- Art hosts that put a key in the path, other than RPDB.
