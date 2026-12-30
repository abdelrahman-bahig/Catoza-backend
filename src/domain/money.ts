/** ISO 4217 currencies whose minor unit isn't a hundredth. The app uses the same digits. */
const DIGITS: Record<string, number> = Object.fromEntries([
  ..."BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split(" ").map((c) => [c, 0]),
  ..."BHD IQD JOD KWD LYD OMR TND".split(" ").map((c) => [c, 3]),
]);

/** Money for people to read, such as "1,234.50 EGP". Decimals are left out when they are zero. */
export function formatMoney(minor: bigint, currency: string): string {
  const code = currency.toUpperCase();
  const digits = DIGITS[code] ?? 2;
  const text = minor.toString().padStart(digits + 1, "0");
  const whole = text.slice(0, text.length - digits).replace(/\B(?=(\d{3})+$)/g, ",");
  const decimals = text.slice(text.length - digits);
  return `${whole}${/[1-9]/.test(decimals) ? `.${decimals}` : ""} ${code}`;
}
