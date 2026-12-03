---
virtool: patch
---

Keep idle real-time update connections open behind proxies

The server now sends a heartbeat on the real-time update stream every 15
seconds. Proxies with a short idle timeout no longer close the connection when
there are no updates.
