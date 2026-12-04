- `copy_file` duplicates a file (optionally into a folder) -
  the right way to instantiate a template without touching the original.
- `get_file_metadata` returns the full record (mime type,
  parents, size, owners, modified time); use it to confirm a move landed.
- `get_file_permissions` lists who has access;
  `share_file` grants a role to an email. Share only when the
  user asked; report the link rather than widening access speculatively.
- `download_file` returns the raw bytes base64-encoded for
  non-Google files (images, PDFs, plain text).
