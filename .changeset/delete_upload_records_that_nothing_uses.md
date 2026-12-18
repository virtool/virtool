---
virtool: minor
---

Delete upload records that nothing uses

Before, Virtool kept the record of each deleted upload permanently, which
included the original file name. Now Virtool deletes the record when you delete
an upload, or when you delete a sample that was made from it. The record of an
upload that a subtraction or a reference used stays, without its file.

The upload task now runs each hour. It also removes the records and files that
earlier deletions left. The **Uploads** page in **Administration** shows two
charts of uploads over 30 days, by count and by size, split into kept uploads
and uploads that are pending deletion. The setting that turns the deletion on
is now a switch named **Clean up uploads**.

Operators can run `upload-sweep report` in `@virtool/internal` first, to see
how many files and records the task would delete.
