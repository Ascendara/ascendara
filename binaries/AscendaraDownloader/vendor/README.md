# Vendored crates

Patched copies of two librqbit crates, wired in through `[patch.crates-io]` in
`../Cargo.toml`. They add network interface binding on Windows, so the built-in
torrent client can be pinned to a VPN adapter (the `torrentBindInterface`
setting). Upstream only supports this on Linux and macOS.

| Crate | Version | Patch |
| --- | --- | --- |
| `librqbit-dualstack-sockets` | 0.7.0 | `src/bind_device.rs`: on Windows, look the adapter up by friendly name and pin sockets with `IP_UNICAST_IF` / `IPV6_UNICAST_IF`. Adds `BindDevice::local_ipv4()`. `Cargo.toml`: adds `windows-sys`. |
| `librqbit` | 9.1.0 | `src/session.rs`: on Windows, bind the HTTP(S) tracker client to the adapter's IPv4 address. `webui/` removed (unused). |

Every change is marked with `Ascendara patch`. When upgrading librqbit, copy the
new versions from the cargo registry, apply those changes again, and update this
table.
