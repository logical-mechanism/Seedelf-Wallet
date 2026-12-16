// Contract variant 1, the same on both networks: the worker's `CONTRACT_V1`
// (extension/src/background/balances.ts) and seedelf-core's `get_config(1, …)`.
// Not imported from the worker, whose module brings the wallet with it;
// tests/contract.test.ts holds the two equal.

/** The wallet contract's script hash: where every Seedelf and every payment to one sits. */
export const WALLET_CONTRACT_HASH = "94bca9c099e84ffd90d150316bb44c31a78702239076a0a80ea4a469";

/** The policy every Seedelf is minted under. */
export const SEEDELF_POLICY_ID = "84967d911e1a10d5b4a38441879f374a07f340945bcf9e7697485255";
