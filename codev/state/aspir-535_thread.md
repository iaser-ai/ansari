# aspir-535: the sign-in started last wins

- Specify. No spec existed, so I wrote it from the issue and its three comments. Settled there: a storage step is given up after 15 s (a guest's own 10 s wait must end first, #484's test); a log-out waits 5 s for the server; provider posting gets 60 s including the save; tabs share a Web Lock and do not follow storage events; a dropped guest's credentials are kept and reused.
- The architect's brief added: reading storage never clears it, a statement of what is revoked and what is only forgotten, what each rule means on a phone, and a control on today's code for each race test. No phase starts before the security review of the plan.
- Plan written. The queue moves to its own file, where every write names the session it expects to find stored. Two older tests in context.test.tsx contradict the spec and will change; no guest or sheet case does.
