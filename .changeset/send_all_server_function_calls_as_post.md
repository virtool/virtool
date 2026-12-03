---
virtool: patch
---

Send all server function calls as POST

The web app now sends every server function call as a POST request with a JSON
body. Web application firewalls no longer block page loads as SQL injection
because of JSON in the query string. Open browser tabs from an earlier version
must reload after the upgrade.
