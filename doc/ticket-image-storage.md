# Ticket image storage operations

Ticket images are decoded and re-encoded as WebP before storage. They are kept outside the public `/uploads` tree in a private directory.

## Configuration

- `TICKET_STORAGE_DIR`: absolute persistent directory for ticket image files. Defaults to `<API working directory>/storage/tickets`. Keep it outside any static web root and mount it with read/write access for the API process only.
- `TICKET_STORAGE_QUOTA_BYTES`: maximum stored image bytes. Defaults to `21474836480` (20 GiB). The API returns an upload error when the quota would be exceeded.
- `CSRF_TRUSTED_ORIGINS`: required in production; comma-separated exact frontend origins, including scheme and port (for example `https://app.example.com`). Development permits localhost origins.

Image limits are 5 files per request, 5 MiB each, 25 MiB combined input, and 40 megapixels per image. Processing resizes to 2560 × 2560 maximum, corrects EXIF orientation, strips metadata by re-encoding as WebP quality 85, and runs at most two Sharp jobs concurrently. At most four multipart ticket requests are parsed concurrently. Each authenticated user is limited to ten ticket create requests per minute.

The API creates the directory with mode `0700` and image files with mode `0600`. The deployment must preserve those permissions and provide enough free space for quota plus temporary backup/restore capacity.

## Backup and restore

Back up this directory together with the database records that refer to it. For a consistent backup, pause ticket uploads or use a filesystem/database snapshot covering the same point in time. Keep backups encrypted and access-restricted.

To restore, restore the database and this directory from the same backup point, set `TICKET_STORAGE_DIR` to the restored directory, and ensure it is private and writable by the API process. No automatic deletion or retention cleanup is performed. Ticket records and their images remain until an explicitly approved operational deletion process is introduced.

The API removes only old (over 24 hours) UUID-named WebP files that have no matching database attachment row. It never removes ticket records or referenced image files. The configured quota and 10-per-minute limiter are local to an API process. If the API is deployed with multiple instances sharing storage, configure a shared quota/rate-limit service or route uploads to one coordinated storage service before relying on these limits as global boundaries.
