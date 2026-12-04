---
virtool: minor
---

Create and read samples through the API

API clients can now create a sample from uploaded read files with
`POST /api/v1/samples`, and read a sample with `GET /api/v1/samples/{id}`.
Creating a sample requires the `create_sample` permission on the API key and
its owner. Reading a sample requires read access to it. Validation and error
messages match the web app.
