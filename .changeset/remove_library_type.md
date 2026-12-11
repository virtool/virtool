---
virtool: minor
---

Remove the library type from samples

You no longer select a library type when you create a sample, and Virtool no
longer shows one. The API does not return `libraryType`, and it ignores the
field in a request to create a sample.
