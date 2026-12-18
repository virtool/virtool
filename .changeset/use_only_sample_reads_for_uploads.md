---
virtool: patch
---

Remove old state fields from the upload API

The upload API no longer returns `reserved`, `removed`, and `removedAt` when you
finish an upload. If a script reads these fields, remove them from it.
