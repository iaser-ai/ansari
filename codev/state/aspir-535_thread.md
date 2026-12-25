# aspir-535: the sign-in started last wins

- Specify. No spec existed, so I wrote it from the issue and its three comments. Settled there: a storage step is given up after 15 s (a guest's own 10 s wait must end first, #484's test); a log-out waits 5 s for the server; provider posting gets 60 s including the save; tabs share a Web Lock and do not follow storage events; a dropped guest's credentials are kept and reused.
