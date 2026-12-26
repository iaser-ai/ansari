# spir-483: email verification by one-time code

- Specify. The owner's ruling of 2026-12-26 replaced the issue's title: an unverified password account cannot sign in, and the old clients are exempt until public launch. The spec is written from that.
- Found: no way of telling the legacy layer's calls apart closes the gap before launch, because `/v2/users` is itself open to any program. The spec says so first, and recommends a signed proof (a private key on apps/api, only the public key on apps/auth). That is the owner's decision (D1), since it changes what the ruling of 2026-10-17 described.
- Found: the new app's guests register at apps/auth directly as password accounts, so they need an exemption of their own, by the exact form of the address.
- Found: better-auth's one-time-code plugin (1.7.29) binds a code to an address only. With its own verify route, a stranger's code could confirm an account whose password an impostor chose. All nine of its routes stay refused; its code handling is used in process, behind a ticket that the right password earns.
