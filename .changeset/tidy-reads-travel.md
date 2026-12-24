---
virtool: minor
---

Process uploads and detect their sequencing run

Virtool now checks each file after you upload it. The file list shows files that
are processing or failed. You can use a file when processing is done, and retry
one that failed.

When you upload an Illumina FASTQ file, Virtool reads the instrument, run
number, flowcell, and lane from the first record. This works for plain text,
gzip, and bzip2 files. A sample keeps the run when all of its files are from the
same one.

If you upload files through the API, wait until the `state` of the upload is
`ready` before you create a sample. Request the upload to see its state. The
`ready` field is gone.
