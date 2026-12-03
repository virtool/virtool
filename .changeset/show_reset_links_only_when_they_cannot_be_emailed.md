---
virtool: patch
---

Show password reset links only when they cannot be emailed

When an administrator creates a password reset link and Virtool emails it to
the user, Virtool no longer shows the link to the administrator. Only the user
can use it. If Virtool cannot email the link, the administrator still gets a
link to copy and send to the user.
