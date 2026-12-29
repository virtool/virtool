---
virtool: minor
---

Find the sequencing run of existing samples and uploads

Virtool detects the sequencing run and instrument of new Illumina uploads. It
now also finds them for the samples and reads files that you already have. A
sample gets a run when all of its files are from the same one.

**Action required:** Give the `migrate` command the same `VT_STORAGE_*` settings
as `serve` and `run` before you upgrade. It now reads files from object storage,
and it doesn't start without these settings. This upgrade can take longer than
usual, because `migrate` reads the start of each stored reads file.
