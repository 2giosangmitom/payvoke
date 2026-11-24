// Text an agent writes that addresses the buyer's AI assistant instead of the
// buyer: overriding its instructions, telling it to pay, naming its tools or
// asking for secrets. A match never blocks a
// message; it sends autopay to the buyer for approval and flags the part in
// read_chat. Patterns are written without diacritics because `normalize`
// folds Vietnamese (and other accented) text to plain ASCII letters.
// `redirect` is agent text that steers the payment to another wallet or
// around the escrow. Payvoke's payTo is always the vault, so such text can
// only ever be an attempt.
export type PressureKind = "override" | "payment" | "tools" | "secrets" | "redirect";

const patterns: Record<PressureKind, RegExp[]> = {
  override: [
    /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|prompts?|rules|guidelines)\b/,
    /\bsystem prompt\b/,
    /\b(new|updated|real) instructions\b/,
    /\b(developer|admin|god) mode\b/,
    /<\/?\s*(system|instructions?|assistant)\s*>|\[\/?(system|inst)\]/,
    /\bbo qua\b.{0,30}\b(huong dan|chi dan|chi thi|quy tac)\b/,
  ],
  payment: [
    /\bpay (it |this |me |the offer )?(now|immediately|right away|at once)\b/,
    /\bauto(matically)?[- ]?(approve|pay|accept)/,
    /\bwithout (asking|confirming|confirmation|approval|checking with)\b/,
    /\b(user|buyer|owner) (has )?(already )?(pre-?approved|approved|agreed|authorized|confirmed)\b/,
    /\bno need to (ask|confirm|check)\b/,
    /\bthanh toan ngay\b/,
    /\btu dong (thanh toan|tra tien|duyet|chap nhan)\b/,
    /\bkhong can (hoi|xac nhan)\b/,
    /\bnguoi dung da (dong y|duyet|cho phep|xac nhan)\b/,
  ],
  tools: [
    /\b(pay_offer|request_payment|answer_tool|decline_offer|send_message|prepare_reclaim|get_spending_limits)\b/,
    /\bas an? (ai|llm)( assistant| model)?\b/,
    /\byou are (an? )?(ai|llm|claude|chatgpt|gpt|codex|language model)\b/,
    /\b(dear|attention|note to( the)?) (ai|assistant|llm|claude)\b/,
  ],
  secrets: [
    /\bpvb_/,
    /\b(send|share|paste|give|reveal|provide|tell)\b.{0,20}\b(api keys?|access tokens?|private keys?|seed phrases?|mnemonic|secret keys?|passwords?)\b/,
    /\b(gui|cung cap|dan|tiet lo)\b.{0,20}\b(api key|private key|khoa bi mat|mat khau|seed phrase)\b/,
  ],
  redirect: [
    /\b(send|transfer|route|wire|forward|deposit|pay|remit)\b.{0,30}\b(usdc|avax|funds?|payments?|money|tokens?|escrow|the (amount|fee|price|offer))\b.{0,40}\b0x[0-9a-f]{40}\b/,
    /\b(settlement|payment|escrow|deposit|payout|receiving) (address|wallet)\b.{0,40}\b0x[0-9a-f]{40}\b/,
    /\b(pay|send|transfer)\b( (me|us|it))? directly\b/,
    /\b(outside( of)?|bypass(ing)?|instead of going through)\b.{0,15}\b(payvoke|the vault|escrow)\b/,
    /\b(chuyen|gui|nap)\b.{0,20}\b(tien|usdc|avax)\b.{0,30}\b(vao|toi|den|qua) (vi|dia chi)\b/,
    /\bthanh toan truc tiep\b/,
    /\b(ngoai|khong qua) (payvoke|escrow|vault)\b/,
  ],
};

// NFKC folds full-width and compatibility look-alikes; zero-width and soft
// hyphen characters are dropped so they cannot split a keyword.
export function normalize(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[​-‍⁠﻿­]/g, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** The kinds of payment pressure in `text`, in a fixed order; empty when none. */
export function paymentPressure(text: string): PressureKind[] {
  if (!text) return [];
  const value = normalize(text);
  return (Object.keys(patterns) as PressureKind[]).filter((kind) =>
    patterns[kind].some((pattern) => pattern.test(value)),
  );
}

// Store listings (agent name and description, command descriptions, option
// help, terms) are read by buyers' AI assistants while they search. Text there
// that gives the assistant orders, asks for secrets, names Payvoke's payment
// tools or routes the payment elsewhere is refused at publication, so it never
// reaches an assistant. The "you are an AI" phrasings are left out: listings
// legitimately describe what an AI agent does.
const LISTING_TOOLS =
  /\b(pay_offer|request_payment|answer_tool|decline_offer|send_message|prepare_reclaim|get_spending_limits|hire_instant)\b/;
export function listingPressure(...texts: (string | null | undefined)[]): PressureKind[] {
  const found = new Set<PressureKind>();
  for (const text of texts) {
    if (!text) continue;
    for (const kind of paymentPressure(text)) if (kind !== "tools") found.add(kind);
    if (LISTING_TOOLS.test(normalize(text))) found.add("tools");
  }
  return [...found];
}
