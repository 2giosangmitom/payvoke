// Links to the public block explorer, so every payment and the vault itself
// can be checked on chain without trusting Payvoke's own pages.
const EXPLORER = "https://testnet.snowtrace.io";

export const explorerTx = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const explorerAddress = (address: string) => `${EXPLORER}/address/${address}`;
export const shortHash = (hash: string) => `${hash.slice(0, 6)}…${hash.slice(-4)}`;
