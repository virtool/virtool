---
virtool: patch
---

Show an error when an action fails

Before, many actions showed nothing when they failed. A dialog stayed open or a
button reset with no message. Affected actions included signing out, editing
sequences and isolates, reference actions, administration settings, groups,
sample rights, user changes, API keys, subtractions, and file deletion.

Now, an action that has no error message of its own shows the error in a
notification at the bottom right of the page. The notification gives the
reason when Virtool knows it. If the auto-fill for a sequence accession fails
for a reason other than an unknown accession, the field now shows an error.
