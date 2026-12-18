---
virtool: patch
---

Show the original file names for more old samples

Some old samples did not record which uploaded file each of their reads came
from. The upgrade adds the missing links where it can find the source, so the
reads view can show the original file name and who uploaded it. The upgrade stops if
it finds a read or an upload with a link that it can't repair, and reports what
an administrator must correct.
