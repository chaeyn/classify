# 0067. Retire a previous joined daemon after a successful rejoin

- Status: proposed
- Related: spec [0059](../specs/0059-one-row-per-machine.md)

## Context

A fresh pairing creates a key and a device id. The previous daemon can remain in the update plan indefinitely. A name can be shared, the address can change, and a machine id is self-reported. Separate data directories on one machine can run independent daemons.

## Decision

When replacing a local join, sign the new device id and public key with the previous device key. Keep the signature in the new join record until a primary accepts the extended machine report. The primary checks the signature against earlier offline joined records on the reported machine. It retires only a matching registration, through the audited device revocation path, before rebinding connectors. The signature carries no previous device id or private key to a different primary.

## Consequences

A failed pairing or a new daemon that never authenticates leaves the previous registration intact. A fresh data directory without the old key requires manual cleanup. An old primary still receives a plain machine report. A later reconnect can complete the replacement after the primary updates.
