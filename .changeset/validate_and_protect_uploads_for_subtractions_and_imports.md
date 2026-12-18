---
virtool: patch
---

Validate and protect uploads for subtractions and reference imports

Before, you could create a subtraction or import a reference from an upload
that was unfinished, deleted, or of the wrong type. You could also delete an
upload while a job still needed it, and then the job failed. Now Virtool
refuses these uploads, and refuses to delete an upload until the subtraction
or import that uses it has ended.
