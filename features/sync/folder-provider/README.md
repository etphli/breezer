# Manual local vault transfer

This POSIX command copies one vault from the [disposable provider](../README.md)
into a new folder, or from that folder into an independently initialized provider.
Use only trusted, private local directories with disposable data. Stop both
providers first. Use absolute physical paths without symlinks, owner-only
directories (0700) and databases (0600). The snapshot parent must also be private.

```sh
python3 features/sync/folder-provider/copy_vault.py --source "$SOURCE" --destination "$SNAPSHOT" --vault "$UUID" --create
python3 features/sync/folder-provider/copy_vault.py --source "$SNAPSHOT" --destination "$TARGET" --vault "$UUID"
```

Use a new snapshot path and a destination provider that does not contain this
UUID. Resume the destination using its own provider setup. The command never
opens the bearer token or browser profile. It copies the display name, UUID,
object IDs, revisions, epochs and opaque bytes, including retained history.
Metadata remains readable. A failed transaction leaves no imported rows, though
a failed creation may leave an empty database. Use a fresh path for a retry.

Only native vault join can authenticate the content with the recovery key.
The command cannot detect arbitrary plaintext, missing referenced blocks, a
wrong key or a stale but valid head. Never import untrusted SQLite files.
Choose a single writer after transfer. Independent copies can diverge, and
SQLite locking cannot serialize writes across cloud-replicated folders.

Continuous folder sync still needs browser-owned directory selection, a
provider that supports atomic conditional writes across its intended clients,
and the [native acceptance checks](../README.md#required-native-acceptance-before-readinessmerge).
