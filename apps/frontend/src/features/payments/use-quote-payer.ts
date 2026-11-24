"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useConnection, usePublicClient, useSignTypedData, useSwitchChain } from "wagmi";
import { avalancheFuji } from "wagmi/chains";
import type { Address } from "viem";
import type { QuoteDocument } from "@payvoke/shared/x402";
import {
  checkGrant,
  checkWallet,
  payFromWallet,
  payWithGrant,
  type InstantOrder,
} from "@/src/features/payments/api";
import {
  heldKey,
  payIfClear,
  payOnAccept,
  quoteRisk,
  quoteRiskKey,
  type Attempt,
} from "@/src/features/payments/one-click";
import {
  browserKeyQuery,
  forgetBrowserKey,
  loadBrowserKey,
  type BrowserKey,
} from "@/src/features/wallet/browser-key";
import { chainError } from "@/src/features/wallet/vault";

// The two ways a buyer funds a quote from the web app, shared by the job
// card, an accepted offer and an instant purchase. Neither moves money by
// itself: the relayer submits the signature into the escrow vault.
export function useQuotePayer() {
  const queryClient = useQueryClient();
  const { address, chainId } = useConnection();
  const publicClient = usePublicClient({ chainId: avalancheFuji.id });
  const { signTypedDataAsync } = useSignTypedData();
  const { mutateAsync: switchChain } = useSwitchChain();

  // The grant behind this browser's key must still cover the price. A revoked
  // or expired key is forgotten so the buyer can set up a new one.
  async function checkKey(quote: QuoteDocument, key: BrowserKey) {
    if (!publicClient) throw new Error("Avalanche Fuji is not reachable.");
    const vault = quote.vault as Address;
    const buyer = quote.protocolQuote.buyer as Address;
    try {
      return (await checkGrant(quote, key.grantId, buyer, key.signer, publicClient)).epoch;
    } catch (cause) {
      if (cause instanceof Error && cause.message.startsWith("Grant is missing")) {
        await forgetBrowserKey(vault, buyer);
        await queryClient.invalidateQueries({ queryKey: browserKeyQuery(vault, buyer) });
        throw new Error("This browser's one-click key was revoked or expired. Set it up again.");
      }
      throw cause;
    }
  }

  const signWithKey = (
    quote: QuoteDocument,
    key: BrowserKey,
    epoch: bigint,
    order?: InstantOrder,
  ) =>
    payWithGrant(
      quote,
      key.grantId,
      epoch,
      (args) => key.account.signTypedData(args),
      key.signer,
      order,
    );

  // One click: this browser's grant key signs; no wallet prompt.
  async function payWithKey(quote: QuoteDocument, key: BrowserKey, order?: InstantOrder) {
    await signWithKey(quote, key, await checkKey(quote, key), order);
  }

  async function checkInWallet(quote: QuoteDocument) {
    const buyer = quote.protocolQuote.buyer as Address;
    if (!address || !publicClient) throw new Error("Connect your wallet on Avalanche Fuji.");
    if (address.toLowerCase() !== buyer.toLowerCase())
      throw new Error("Connect the wallet this quote is for.");
    await checkWallet(quote, buyer, publicClient);
  }

  async function signInWallet(quote: QuoteDocument, order?: InstantOrder) {
    // A wallet signs typed data only for the chain it is on.
    if (chainId !== avalancheFuji.id) await switchChain({ chainId: avalancheFuji.id });
    await payFromWallet(quote, (args) => signTypedDataAsync(args), order);
  }

  // The wallet signs a USDC authorization for this one quote.
  async function payInWallet(quote: QuoteDocument, order?: InstantOrder) {
    await checkInWallet(quote);
    await signInWallet(quote, order);
  }

  /**
   * Right after the buyer accepts: pays in the same click with this browser's
   * key, or opens the wallet's own prompt, unless Risk Check flags the quote
   * or the limits do not cover it. Null when it did not try (turned off, or no
   * key and another wallet connected). Never throws: a refusal is recorded for
   * the job card, where paying again is safe.
   */
  async function payOnAccepted(
    quote: QuoteDocument,
    order?: InstantOrder,
  ): Promise<Attempt | null> {
    if (!payOnAccept()) return null;
    const vault = quote.vault as Address;
    const buyer = quote.protocolQuote.buyer as Address;
    const key = await loadBrowserKey(vault, buyer).catch(() => null);
    if (!key && address?.toLowerCase() !== buyer.toLowerCase()) return null;
    const risk = () => quoteRisk(quote.quoteId);
    const attempt = key
      ? await payIfClear({
          risk,
          ready: () => checkKey(quote, key),
          pay: (epoch) => signWithKey(quote, key, epoch, order),
        })
      : await payIfClear({
          risk,
          ready: () => checkInWallet(quote),
          pay: () =>
            signInWallet(quote, order).catch((cause: unknown) => {
              throw new Error(chainError(cause));
            }),
        });
    if (attempt.paid) queryClient.setQueryData(quoteRiskKey(quote.quoteId), []);
    else {
      if (attempt.held.signals)
        queryClient.setQueryData(quoteRiskKey(quote.quoteId), attempt.held.signals);
      queryClient.setQueryData(heldKey(quote.quoteId), attempt.held);
    }
    return attempt;
  }

  return { payWithKey, payInWallet, payOnAccepted };
}
