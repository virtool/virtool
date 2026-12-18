---
virtool: minor
---

Manage service accounts for remote services

Administrators can now create service accounts for remote services that use the
API. A service account cannot sign in. It has only API keys, and its permissions
come from its groups and from each key. You can also convert a user account that
a remote service uses. The conversion removes all sign-in methods and old API
keys, but keeps the earlier work of the account. You cannot undo a conversion.
Before, each remote service needed an ordinary user account.
