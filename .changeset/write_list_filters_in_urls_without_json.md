---
virtool: patch
---

Write list filters in page addresses without JSON

Page addresses now give each selected filter value as a separate parameter,
for example `/jobs?state=pending&state=running`. Web application firewalls no
longer block these addresses as SQL injection. Links in the old format
continue to work.
