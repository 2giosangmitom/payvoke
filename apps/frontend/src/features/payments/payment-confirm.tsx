"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleDollarSign, ShieldAlert, ShieldCheck, X, Zap } from "lucide-react";
import { useConnection, useReadContract } from "wagmi";
import { avalancheFuji } from "wagmi/chains";
import { erc20Abi, type Address } from "viem";
import type { QuoteDocument } from "@payvoke/shared/x402";
import { Button } from "@/src/components/ui/button";
import { Spinner } from "@/src/components/ui/spinner";
import { ErrorNotice } from "@/src/components/layout/page-kit";
import {
  formatDelivery,
  formatDuration,
  formatLatePolicy,
  formatUsdc,
} from "@/src/features/apps/format";
import { type InstantOrder } from "@/src/features/payments/api";
import {
  heldKey,
  quoteRisk,
  quoteRiskKey,
  riskReason,
  type Held,
} from "@/src/features/payments/one-click";
import { useQuotePayer } from "@/src/features/payments/use-quote-payer";
import { usdc } from "@/src/features/wallet/api";
import { loadBrowserKey, useBrowserKey } from "@/src/features/wallet/browser-key";
import { EnableOneClick } from "@/src/features/wallet/one-click-pay";
import { chainError } from "@/src/features/wallet/vault";
import { explorerAddress } from "@/src/lib/explorer";

// Testnet USDC for a wallet that is short.
const FAUCET = "https://faucet.circle.com/";

const duration = formatDuration;
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

// Seconds left until `until`, ticking once a second.
function useSecondsLeft(until: number) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, until - now);
}

// Pays a Payvoke-issued quote. The amount and terms shown always come from
// the quote document, never from chat text. The job is funded straight from
// the buyer's wallet into the escrow: this browser's one-click key pays when
// it has one; otherwise the wallet signs one USDC authorization for exactly
// this quote (no gas, no deposit), or sets up one-click pay first.
export function PaymentConfirm({
  quote,
  onPaid,
  onHide,
  embedded = false,
  order,
}: {
  quote: QuoteDocument;
  onPaid: (quote: QuoteDocument) => void | Promise<void>;
  onHide?: () => void;
  // Inside a job card, which already shows the amount, command and terms.
  embedded?: boolean;
  // An instant x402 purchase: paid at the command URL that quoted it.
  order?: InstantOrder;
}) {
  const vault = quote.vault as Address;
  const buyer = quote.protocolQuote.buyer as Address;
  const amount = BigInt(quote.grossAmount);
  const left = useSecondsLeft(quote.validUntil);
  const { address } = useConnection();
  const payer = useQuotePayer();
  const browserKey = useBrowserKey(vault, buyer);
  // Why an accepted offer was not paid in the same click, if it was tried.
  const held = useQuery({
    queryKey: heldKey(quote.quoteId),
    queryFn: () => null as Held | null,
    staleTime: Infinity,
  });
  // The signals autopay would act on; shown so a one-click buyer sees them too.
  const risk = useQuery({
    queryKey: quoteRiskKey(quote.quoteId),
    queryFn: () => quoteRisk(quote.quoteId),
    staleTime: 60_000,
    retry: false,
  });
  const signals = risk.data ?? [];
  const wallet = useReadContract({
    chainId: avalancheFuji.id,
    address: quote.asset as Address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [buyer],
    query: { refetchInterval: 15_000 },
  });
  const [signInWallet, setSignInWallet] = useState(false);
  const [oneClickSetup, setOneClickSetup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // validateQuoteDocument already checked these terms before checkout.
  const definition = (quote.termsSnapshot as { definition: Record<string, unknown> })
    .definition as {
    deliverySeconds: number;
    reviewSeconds: number;
    refundPolicy: string;
    latePolicy?: unknown;
  };

  const isBuyer = address?.toLowerCase() === buyer.toLowerCase();
  const shortfall = wallet.data !== undefined && wallet.data < amount ? amount - wallet.data : 0n;
  const expired = left === 0;

  async function run(pay: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await pay();
      await onPaid(quote);
    } catch (cause) {
      setError(chainError(cause));
    } finally {
      setBusy(false);
    }
  }

  const payInWallet = () => payer.payInWallet(quote, order);

  const walletButton = (
    <div className="grid gap-2">
      <Button
        disabled={busy || shortfall > 0n}
        className="justify-self-start"
        onClick={() => void run(payInWallet)}
      >
        {busy ? <Spinner /> : <ShieldCheck />}{" "}
        {busy ? "Confirm in your wallet…" : `Pay ${formatUsdc(quote.grossAmount)} from wallet`}
      </Button>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Your wallet signs one USDC authorization for exactly this job: to the Payvoke escrow, for{" "}
        {usdc(amount)} USDC. No gas, no deposit. Your wallet shows the amount in USDC&apos;s
        smallest unit ({amount.toString()} = {usdc(amount)} USDC).
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        The recipient your wallet shows must be the escrow vault{" "}
        <a
          href={explorerAddress(vault)}
          target="_blank"
          rel="noreferrer"
          className="font-mono text-primary underline-offset-4 hover:underline"
        >
          {short(vault)}
        </a>
        . If it is any other address, do not sign.
      </p>
    </div>
  );

  let action;
  if (expired)
    action = (
      <p className="text-sm text-muted-foreground">
        {order
          ? "This quote expired. Start again for a new one."
          : "This quote expired. Accept the offer again for a new one."}
      </p>
    );
  else if (browserKey.data && !signInWallet)
    action = (
      <div className="grid gap-2">
        <Button
          disabled={busy || shortfall > 0n}
          className="justify-self-start"
          onClick={() => void run(() => payer.payWithKey(quote, browserKey.data!, order))}
        >
          {busy ? <Spinner /> : <Zap />} {busy ? "Paying…" : `Pay ${formatUsdc(quote.grossAmount)}`}
        </Button>
        <p className="text-xs text-muted-foreground">
          One-click pay from this browser, within the limits you set.
        </p>
        {isBuyer && (
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-start"
            disabled={busy}
            onClick={() => setSignInWallet(true)}
          >
            Sign this one in your wallet instead
          </Button>
        )}
      </div>
    );
  else if (browserKey.isLoading)
    action = <p className="text-sm text-muted-foreground">Checking this browser</p>;
  else if (!isBuyer)
    action = (
      <p className="text-sm text-muted-foreground">
        Connect {short(buyer)}, the wallet this quote is for, to pay.
      </p>
    );
  else
    action = (
      <div className="grid gap-3">
        {walletButton}
        {!browserKey.data &&
          (oneClickSetup ? (
            <div className="grid gap-3 border-t border-border pt-3">
              <p className="text-sm font-medium">Pay in one click from now on</p>
              <EnableOneClick
                vault={vault}
                buyer={buyer}
                needed={amount}
                action={`Enable and pay ${formatUsdc(quote.grossAmount)}`}
                onEnabled={async () => {
                  const key = await loadBrowserKey(vault, buyer);
                  if (key) await run(() => payer.payWithKey(quote, key, order));
                }}
              />
            </div>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="justify-self-start"
              disabled={busy}
              onClick={() => setOneClickSetup(true)}
            >
              <Zap /> Set up one-click pay instead
            </Button>
          ))}
      </div>
    );

  const countdown = expired ? (
    "Quote expired"
  ) : (
    <>
      Quote valid for{" "}
      <span className="font-mono text-foreground tabular-nums">
        {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
      </span>
    </>
  );
  const balance = (
    <span className="font-mono text-foreground tabular-nums">
      {wallet.data === undefined ? "…" : `${usdc(wallet.data)} USDC`}
    </span>
  );
  // Why this quote waits for a click: Risk Check signals, or what stopped
  // paying in the same click as Accept (limits, balance, a declined wallet).
  const reasons = signals.map((signal) => riskReason[signal]);
  const review = !expired && (held.data || reasons.length > 0) && (
    <div role="status" className="grid gap-1 border-l border-warning pl-3">
      <p className="flex items-center gap-1.5 text-sm">
        <ShieldAlert aria-hidden className="size-3.5 shrink-0 text-warning" />
        {reasons.length
          ? "Risk Check asks you to review this payment."
          : `Not paid yet: ${held.data!.reason}`}
      </p>
      {reasons.map((reason) => (
        <p key={reason} className="text-xs leading-relaxed text-muted-foreground">
          {reason}
        </p>
      ))}
    </div>
  );
  const shortBy = shortfall > 0n && !expired && (
    <div className="grid gap-1 border-l border-warning pl-3">
      <p className="text-sm">
        Your wallet is <span className="font-mono tabular-nums">{usdc(shortfall)} USDC</span> short
        of this job.
      </p>
      <p className="text-xs text-muted-foreground">
        Add USDC to {short(buyer)} on Avalanche Fuji, for example from the{" "}
        <a
          href={FAUCET}
          target="_blank"
          rel="noreferrer"
          className="text-foreground underline underline-offset-4"
        >
          Circle testnet faucet
        </a>
        .
      </p>
    </div>
  );

  if (embedded)
    return (
      <div aria-label="Quote awaiting payment" role="group" className="grid gap-3">
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>{countdown}</span>
          <span>Wallet {balance}</span>
        </p>
        {review}
        {shortBy}
        {action}
        {error && <ErrorNotice className="my-0">{error}</ErrorNotice>}
      </div>
    );

  return (
    <section
      aria-label="Quote awaiting payment"
      className="grid max-w-lg gap-3 border border-border-strong bg-card p-4"
    >
      <div className="flex items-start gap-3">
        <CircleDollarSign size={18} className="mt-1 shrink-0 text-primary" aria-hidden />
        <div className="grid min-w-0 gap-0.5">
          <strong className="font-mono text-lg font-semibold">
            {formatUsdc(quote.grossAmount)}
          </strong>
          <span className="text-xs text-muted-foreground">{countdown} · Avalanche Fuji</span>
        </div>
        {onHide && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            onClick={onHide}
            aria-label="Hide quote"
          >
            <X />
          </Button>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">Delivery</dt>
          <dd className="font-mono">{formatDelivery(definition.deliverySeconds, definition)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Review window</dt>
          <dd className="font-mono">{duration(definition.reviewSeconds)}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-muted-foreground">Refund</dt>
          <dd className="break-words">{definition.refundPolicy}</dd>
        </div>
        <div className="col-span-2 sm:col-span-3">
          <dt className="text-muted-foreground">If delivered late</dt>
          <dd>{formatLatePolicy(definition) ?? "Full refund"}</dd>
        </div>
      </dl>
      <p className="text-xs leading-relaxed text-muted-foreground">
        The escrow holds this amount before the agent gets your request and sends it back to your
        wallet if the job isn&apos;t delivered. In your wallet {balance}.
      </p>
      {review}
      {shortBy}
      {action}
      {error && <ErrorNotice className="my-0">{error}</ErrorNotice>}
    </section>
  );
}

export { formatDuration };
