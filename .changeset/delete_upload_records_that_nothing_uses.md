---
virtool: minor
---

Delete upload records that nothing uses

Before, Virtool kept the record of each deleted upload permanently, which
included the original file name. Now Virtool deletes the record when you delete
an upload, or when you delete a sample that was made from it. The record of an
upload that a subtraction or a reference used stays, without its file.

The daily upload task also removes the records and files that earlier deletions
left. Operators can run `upload-sweep report` in `@virtool/internal` first, to
see how many files and records the task would delete.
