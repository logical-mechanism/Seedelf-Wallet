# Seedelf platform

Follow the [repository instructions](../AGENTS.md) and [platform guide](CLAUDE.md).
For the extension or pay page, start with the [wallet README](seedelf-web-wallet/README.md)
and [development guide](seedelf-web-wallet/docs/development.md). Check both consumers
when changing shared extension modules or transaction builders.

Keep offline tests separate from live runs. A workspace-wide `cargo test -- --ignored`
also rewrites a fixture. Name the specific live test when one is needed.
