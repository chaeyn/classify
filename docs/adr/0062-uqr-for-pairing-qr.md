# 0062. uqr draws phone pairing QR codes in the desktop renderer

- Status: accepted
- Date: 2026-12-21
- Issue: #2303
- Related: spec [0088](../specs/0088-connect.md), [ADR 0004](0004-assistant-panel-renderer-dependencies.md)

## Context

Settings → Devices shows a QR code for the phone pairing link. The QR must be drawn locally: a pairing link carries a one-use 10-minute code, so it must never reach an external image or QR service. Encoding a QR code well needs Reed–Solomon error correction, masking, and version selection, which is a poor thing to maintain by hand.

## Decision

Use `uqr` 0.1.3 (MIT, zero dependencies) in the desktop renderer to encode the link. The component reads the returned module matrix and draws the SVG itself as React elements; it does not inject an HTML string. The QR stays black on white in both themes so scanners read it the same way. `THIRD_PARTY_NOTICES.md` lists `uqr`.

## Alternatives

- **Render the SVG with `uqr`'s `renderSVG` string.** It would need inner HTML, which the renderer otherwise avoids for content.
- **Write a local encoder.** Correct QR generation across versions and error correction is hard to build and verify well.
- **Send the link to a QR image API.** It leaks a bearer pairing code to a third party.

## Consequences

- The renderer bundle gains about 20 kB of `uqr`.
- No network request carries the pairing link; the renderer CSP stays as it is.
- Scanning the QR on a phone depends on the device camera and the link shape, not on the encoder.
