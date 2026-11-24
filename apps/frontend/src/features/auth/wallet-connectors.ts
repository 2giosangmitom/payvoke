import { createConnector, type Connector } from "wagmi";
import { metaMask } from "wagmi/connectors";

export function isNativeMetaMask({ type, id }: Pick<Connector, "id" | "type">) {
  return type === "injected" && (id === "io.metamask" || id === "io.metamask.mobile");
}

export function metaMaskFallback(hasNativeMetaMask: () => boolean) {
  const createSdkConnector = metaMask();

  return createConnector((config) => {
    const sdk = createSdkConnector(config);
    let started = false;

    async function getInstance() {
      const instance = await sdk.getInstance();
      started = true;
      return instance;
    }

    return {
      ...sdk,
      // Let wagmi discover the extension as its own injected connector.
      rdns: undefined,
      getInstance,
      async getProvider() {
        // Wagmi probes every connector on mount. Only start MetaMask Connect
        // for a deliberate connection or to restore a previously used SDK session.
        if (
          !started &&
          (hasNativeMetaMask() || (await config.storage?.getItem("recentConnectorId")) !== sdk.id)
        )
          return undefined;
        return (await getInstance()).getProvider();
      },
    };
  });
}

export function walletChoices<T extends Pick<Connector, "id" | "name" | "type">>(
  connectors: readonly T[],
): T[] {
  const nativeMetaMask = connectors.find(isNativeMetaMask);
  // Replace the SDK choice in place so MetaMask remains a single option.
  const choices = [
    ...new Set(connectors.map((c) => (c.type === "metaMask" ? (nativeMetaMask ?? c) : c))),
  ];
  return choices.filter(
    (c, i) =>
      choices.findIndex((o) => o.name.toLowerCase() === c.name.toLowerCase()) === i &&
      !(c.id === "injected" && choices.length > 1 && c.name === "Injected"),
  );
}
