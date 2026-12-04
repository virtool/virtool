---
virtool: minor
---

Start and read analyses through the API

API clients can now start an analysis of a sample with
`POST /api/v1/samples/{id}/analyses`, and read an analysis with
`GET /api/v1/analyses/{id}`. Starting an analysis requires write access to the
sample and access to the reference. Reading an analysis requires read access to
its sample. Validation and error messages match the web app.
