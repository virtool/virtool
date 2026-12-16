---
virtool: patch
---

Refuse to remove the last full administrator

Before, an administrator could demote, deactivate, or revoke the access of the
last full administrator. Then nobody could manage the instance. Now Virtool
refuses these changes when no other active full administrator who completed
account setup remains. A full administrator whose access was revoked does not
count until they complete recovery.
