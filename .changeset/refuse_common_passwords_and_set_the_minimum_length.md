---
virtool: minor
---

Refuse common passwords and set the minimum password length in administration

Virtool now refuses a new password that is in a list of common passwords. It
shows **This password is too common. Choose a different one.** The check
applies to first-time setup, invitations, password recovery, and password
changes.

Full administrators can set the minimum password length on the **Security**
page, from 8 to 64 characters. The default is now 15. An instance that used the
old default of 8 changes to 15 when it updates. The new minimum applies when a
user next sets a password. Existing passwords continue to work.
