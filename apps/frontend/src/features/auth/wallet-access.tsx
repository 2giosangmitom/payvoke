"use client";

import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useConnect, useConnection, useDisconnect, useSignMessage, useSwitchChain } from "wagmi";
import { avalancheFuji } from "wagmi/chains";
import { createSiweMessage } from "viem/siwe";
import { isAddress } from "viem";
import {
  NetworkAvalancheFuji,
  WalletCoinbase,
  WalletMetamask,
  WalletPhantom,
  WalletRabby,
  WalletTrust,
} from "@web3icons/react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  LoaderCircle,
  LogOut,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { Button } from "@/src/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/dialog";
import { clearBrowserKeys } from "@/src/features/wallet/browser-key";
import { authClient } from "@/src/features/auth/auth-client";
import { walletChoices } from "@/src/features/auth/wallet-connectors";
import { cn } from "@/src/lib/utils";

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function walletError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  if (/reject|denied|cancel|user refused/i.test(message))
    return "The wallet request was cancelled. You can try again.";
  if (/fetch|network|failed to connect/i.test(message))
    return "Sign-in is unavailable right now. Please try again shortly.";
  return message.length > 160 ? "Unable to complete the request. Please try again." : message;
}

const signInProgress = {
  challenge: "Preparing sign-in…",
  signature: "Waiting for signature…",
  verify: "Verifying sign-in…",
};

type WalletAccessProps = { label?: string; variant?: "header" | "hero" | "secondary" };

export function WalletAccess({ label = "Sign in", variant = "header" }: WalletAccessProps) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<keyof typeof signInProgress | "logout" | null>(null);
  const [verifiedAddress, setVerifiedAddress] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { address, chainId, connector, isConnected } = useConnection();
  const { connectors: allConnectors, connectAsync, isPending: isConnecting } = useConnect();
  const connectors = walletChoices(allConnectors);
  const { disconnectAsync } = useDisconnect();
  const { switchChainAsync, isPending: isSwitching } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const { data: session, isPending: sessionLoading, refetch } = authClient.useSession();

  const sessionAddress = session?.user?.name;
  const sessionMatches = Boolean(
    session &&
    address &&
    ((sessionAddress &&
      isAddress(sessionAddress) &&
      sessionAddress.toLowerCase() === address.toLowerCase()) ||
      (verifiedAddress && verifiedAddress.toLowerCase() === address.toLowerCase())),
  );
  // A live session whose wallet has not reconnected (locked extension, another
  // browser profile): the console still works, so show the account rather
  // than "Sign in", and let the user sign out without connecting a wallet.
  const sessionOnly = Boolean(
    session && !isConnected && sessionAddress && isAddress(sessionAddress),
  );
  const correctChain = chainId === avalancheFuji.id;
  const pending = isConnecting || isSwitching || busy !== null;
  const signInLabel = busy && busy !== "logout" ? signInProgress[busy] : null;

  async function signIn() {
    if (!address || !isConnected || !correctChain) return;
    setBusy("challenge");
    setError("");
    try {
      // Sign out an earlier session when authenticating a different wallet.
      if (session && !sessionMatches) {
        const signOut = await authClient.signOut();
        await clearBrowserKeys();
        if (signOut.error) throw new Error(signOut.error.message);
        queryClient.removeQueries({ queryKey: ["account"] });
      }
      const challenge = await authClient.siwe.nonce();
      if (challenge.error || !challenge.data?.nonce) {
        throw new Error(
          challenge.error?.status === 429
            ? "Too many sign-in attempts. Wait a minute and try again."
            : "Could not start wallet sign-in. Please try again.",
        );
      }
      const issuedAt = new Date();
      const message = createSiweMessage({
        address,
        chainId: avalancheFuji.id,
        domain: window.location.host,
        uri: window.location.origin,
        version: "1",
        nonce: challenge.data.nonce,
        issuedAt,
        expirationTime: new Date(issuedAt.getTime() + 5 * 60 * 1000),
      });
      setBusy("signature");
      const signature = await signMessageAsync({ account: address, connector, message });
      setBusy("verify");
      const verified = await authClient.siwe.verify({ message, signature });
      if (verified.error || !verified.data?.success) {
        if (verified.error?.code === "INVALID_SIWE_BROWSER")
          throw new Error(
            "Sign-in could not read the challenge cookie. Allow cookies for Payvoke and try again.",
          );
        if (verified.error?.status === 429)
          throw new Error("Too many sign-in attempts. Wait and try again.");
        throw new Error("Payvoke could not verify your sign-in. Please try signing a new message.");
      }
      const confirmed = await authClient.getSession();
      if (confirmed.error) throw new Error("Could not confirm your sign-in. Please try again.");
      if (!confirmed.data?.session)
        throw new Error(
          "Payvoke could not keep you signed in. Allow cookies for this site and try again.",
        );
      setVerifiedAddress(address);
      await refetch();
      setOpen(false);
      void navigate({ to: "/console" });
    } catch (cause) {
      setError(walletError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function logOut() {
    setBusy("logout");
    setError("");
    try {
      const result = await authClient.signOut();
      await clearBrowserKeys();
      if (result.error) throw new Error(result.error.message);
      queryClient.removeQueries({ queryKey: ["account"] });
      setVerifiedAddress(null);
      if (isConnected) await disconnectAsync();
      await refetch();
      setOpen(false);
      void navigate({ to: "/" });
    } catch (cause) {
      setError(walletError(cause));
    } finally {
      setBusy(null);
    }
  }

  const accountAddress = sessionMatches ? address : sessionOnly ? sessionAddress : undefined;
  const signedIn = Boolean(accountAddress);
  const buttonLabel = accountAddress
    ? shortAddress(accountAddress)
    : isConnected && address
      ? "Sign in"
      : label;
  const openDialog = () => {
    setError("");
    setOpen(true);
  };

  return (
    <>
      {variant === "header" ? (
        // In the site header: a quiet text button while signed out, the
        // account's address once signed in.
        <Button
          variant={signedIn ? "outline" : "ghost"}
          className="h-10 px-3"
          onClick={openDialog}
          aria-label={signedIn ? `Account ${accountAddress}` : buttonLabel}
        >
          {signedIn && <span aria-hidden="true" className="size-2 bg-primary" />}
          <span className={cn(signedIn && "font-mono text-[13px] max-sm:hidden")}>
            {buttonLabel}
          </span>
          {signedIn && <ChevronDown className="max-sm:hidden" />}
        </Button>
      ) : (
        <Button
          size="lg"
          variant={variant === "secondary" ? "outline" : "default"}
          onClick={openDialog}
          aria-label={signedIn ? `Account ${accountAddress}` : buttonLabel}
        >
          {signedIn ? (
            <span aria-hidden="true" className="size-1.5 bg-current" />
          ) : (
            <Wallet strokeWidth={1.7} />
          )}
          <span>{buttonLabel}</span>
          {variant === "hero" ? <ArrowRight /> : <ChevronDown />}
        </Button>
      )}

      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!pending) {
            setOpen(value);
            setError("");
          }
        }}
      >
        <DialogContent className="gap-5 sm:max-w-md" showCloseButton={!pending}>
          <DialogHeader className="gap-3">
            <div className="grid size-11 place-items-center border border-border-strong bg-background-deep text-primary">
              <Wallet size={20} strokeWidth={1.5} />
            </div>
            <DialogTitle className="text-2xl">
              {sessionMatches || sessionOnly ? "Your account" : "Sign in"}
            </DialogTitle>
            <DialogDescription className="leading-relaxed">
              {sessionMatches
                ? "This wallet is signed in to Payvoke."
                : sessionOnly
                  ? `Signed in as ${shortAddress(sessionAddress!)}. Reconnect this wallet to pay for jobs, or sign out.`
                  : "Connect a wallet and sign a message. There is no transaction and no gas fee."}
            </DialogDescription>
          </DialogHeader>

          {sessionOnly && (
            <div className="grid gap-2">
              <Button
                size="lg"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: "/console" });
                }}
              >
                Open console <ArrowRight />
              </Button>
              <Button size="lg" variant="outline" disabled={pending} onClick={logOut}>
                {busy === "logout" ? <LoaderCircle className="animate-spin" /> : <LogOut />}
                Sign out
              </Button>
            </div>
          )}

          {!isConnected ? (
            <div className="grid gap-2">
              {connectors.map((connector) => (
                <button
                  key={connector.uid}
                  type="button"
                  disabled={pending}
                  className="flex items-center gap-3 border border-border bg-background-deep px-4 py-3 text-left text-sm font-medium transition-colors hover:border-primary disabled:opacity-50"
                  onClick={async () => {
                    setError("");
                    try {
                      await connectAsync({ connector });
                    } catch (cause) {
                      setError(walletError(cause));
                    }
                  }}
                >
                  <span className="grid size-8 place-items-center">
                    {/metamask/i.test(connector.name) ? (
                      <WalletMetamask size={26} />
                    ) : /rabby/i.test(connector.name) ? (
                      <WalletRabby size={26} />
                    ) : /phantom/i.test(connector.name) ? (
                      <WalletPhantom size={26} />
                    ) : /trust/i.test(connector.name) ? (
                      <WalletTrust size={26} />
                    ) : /coinbase/i.test(connector.name) ? (
                      <WalletCoinbase size={26} />
                    ) : (
                      <Wallet size={23} strokeWidth={1.5} />
                    )}
                  </span>
                  <span className="flex-1">{connector.name}</span>
                  {isConnecting ? (
                    <LoaderCircle size={17} className="animate-spin" />
                  ) : (
                    <ArrowRight size={17} className="text-primary" />
                  )}
                </button>
              ))}
              {connectors.length === 0 && (
                <p className="text-sm leading-relaxed text-muted-foreground">
                  No browser wallet found. Install a wallet such as MetaMask, Phantom or Trust
                  Wallet to continue.
                </p>
              )}
            </div>
          ) : (
            <div className="grid gap-3">
              <div className="flex items-center gap-3 border border-border bg-background-deep p-3.5">
                <span className="grid size-9 place-items-center bg-primary-soft text-primary">
                  <Wallet size={18} />
                </span>
                <div className="grid flex-1 gap-0.5">
                  <span className="font-mono text-[10px] tracking-wider text-faint uppercase">
                    Connected wallet
                  </span>
                  <strong className="font-mono text-sm font-medium">
                    {address && shortAddress(address)}
                  </strong>
                </div>
                <Check size={17} className="text-primary" />
              </div>
              <div className="flex items-center gap-2.5 border border-border px-3.5 py-2.5 text-sm">
                <NetworkAvalancheFuji size={20} />
                <span className="flex-1">Avalanche Fuji</span>
                <span
                  className={cn(
                    "font-mono text-[10px] tracking-wider uppercase",
                    correctChain ? "text-primary" : "text-warning",
                  )}
                >
                  {correctChain ? "Connected" : "Switch required"}
                </span>
              </div>
              {sessionMatches ? (
                <>
                  <p className="flex items-center gap-2 text-sm text-primary">
                    <ShieldCheck size={16} /> Signed in
                  </p>
                  <Button
                    size="lg"
                    onClick={() => {
                      setOpen(false);
                      void navigate({ to: "/console" });
                    }}
                  >
                    Open console <ArrowRight />
                  </Button>
                  <Button size="lg" variant="outline" disabled={pending} onClick={logOut}>
                    {busy === "logout" ? <LoaderCircle className="animate-spin" /> : <LogOut />}
                    Sign out and disconnect
                  </Button>
                </>
              ) : !correctChain ? (
                <Button
                  size="lg"
                  disabled={pending}
                  onClick={async () => {
                    setError("");
                    try {
                      await switchChainAsync({ chainId: avalancheFuji.id });
                    } catch (cause) {
                      setError(walletError(cause));
                    }
                  }}
                >
                  {isSwitching ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <NetworkAvalancheFuji size={19} />
                  )}
                  Switch to Avalanche Fuji
                </Button>
              ) : (
                <Button size="lg" disabled={pending || sessionLoading} onClick={signIn}>
                  {signInLabel ? <LoaderCircle className="animate-spin" /> : <ShieldCheck />}
                  {signInLabel ?? "Sign in"}
                  {!signInLabel && <ArrowRight />}
                </Button>
              )}
              {!sessionMatches && (
                <Button
                  variant="link"
                  size="sm"
                  className="justify-self-center text-muted-foreground"
                  disabled={pending}
                  onClick={async () => {
                    await disconnectAsync();
                    setVerifiedAddress(null);
                  }}
                >
                  Use a different wallet
                </Button>
              )}
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="flex items-start gap-2 bg-destructive-soft px-3.5 py-3 text-sm text-destructive"
            >
              <X size={15} className="mt-0.5 shrink-0" />
              {error}
            </p>
          )}
          <p className="flex items-center gap-2 border-t border-border pt-4 font-mono text-[10px] tracking-wide text-faint">
            <ShieldCheck size={13} /> Signing only proves you own the wallet. No gas.
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
