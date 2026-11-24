import { expect, test } from "bun:test";
import { createConfig, createStorage, http } from "wagmi";
import { avalancheFuji } from "wagmi/chains";
import { metaMaskFallback, walletChoices } from "../src/features/auth/wallet-connectors";

const sdk = { id: "metaMaskSDK", name: "MetaMask", type: "metaMask" };
const extension = { id: "io.metamask", name: "MetaMask", type: "injected" };
const phantom = { id: "phantom", name: "Phantom", type: "injected" };
const generic = { id: "injected", name: "Injected", type: "injected" };

test("routes desktop MetaMask to the injected wallet without a duplicate SDK choice", () => {
  expect(walletChoices([sdk, phantom, generic, extension])).toEqual([extension, phantom]);
});

test("keeps the MetaMask Connect fallback when no native MetaMask is available", () => {
  expect(walletChoices([sdk, phantom, generic])).toEqual([sdk, phantom]);
});

test("the reconnect probe skips MetaMask Connect by default and for desktop SDK migrations", async () => {
  const storage = createStorage({ storage: new MapStorage() });
  let hasExtension = false;
  const config = createConfig({
    chains: [avalancheFuji],
    connectors: [metaMaskFallback(() => hasExtension)],
    transports: { [avalancheFuji.id]: http() },
    storage,
  });
  const fallback = config.connectors[0]!;
  expect(fallback.rdns).toBeUndefined();
  expect(await fallback.getProvider()).toBeUndefined();
  await storage.setItem("recentConnectorId", sdk.id);
  hasExtension = true;
  expect(await fallback.getProvider()).toBeUndefined();
});

class MapStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}
