import { createConfig, http } from "wagmi";
import { avalancheFuji } from "wagmi/chains";
import { injected } from "wagmi/connectors";
import { isNativeMetaMask, metaMaskFallback } from "./wallet-connectors";

const hasNativeMetaMask = (): boolean => walletConfig.connectors.some(isNativeMetaMask);

export const walletConfig = createConfig({
  chains: [avalancheFuji],
  connectors: [
    metaMaskFallback(hasNativeMetaMask),
    injected({ target: "phantom" }),
    injected({ target: "trust" }),
    injected(),
  ],
  transports: {
    [avalancheFuji.id]: http(import.meta.env.VITE_FUJI_RPC_URL || undefined),
  },
  ssr: true,
});
