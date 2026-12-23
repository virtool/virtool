---
virtool: minor
---

Detect the sequencing run of uploaded reads

When you upload an Illumina FASTQ file, Virtool now reads the instrument, run
number, flowcell, and lane from the first record. This works for plain text,
gzip, and bzip2 files. A sample keeps the run when all of its files are from the
same one. The uploads API returns the run and the header fields.
