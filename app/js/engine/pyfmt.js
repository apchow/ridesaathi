// Python-compatible rounding and fixed-point formatting.
// Python's round(x, n) and f"{x:.nf}" round the exact binary value of x to n decimals, and break
// exact ties to the even digit. Number.prototype.toFixed also uses the exact binary value but breaks
// ties away from zero; exact ties only happen when |x| * 2^(n+1) is an odd integer, handled here.

/** Python round(x) to an integer (ties to even). */
export function pyRoundInt(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Python f"{x:.{n}f}" (0 <= n <= 20, |x| < 1e21). */
export function pyFixed(x, n) {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  const ax = Math.abs(x);
  const y = ax * 2 ** (n + 1);
  let s;
  if (Number.isInteger(y) && y % 2 === 1 && ax < 2 ** 40) {
    // exact tie: toFixed would round away from zero, Python rounds to the even last digit
    const k = Math.floor(ax * 10 ** n);
    const even = k % 2 === 0 ? k : k + 1;
    const digits = String(even).padStart(n + 1, "0");
    s = n > 0 ? `${digits.slice(0, digits.length - n)}.${digits.slice(digits.length - n)}` : digits;
  } else {
    s = ax.toFixed(n);
  }
  return x < 0 || Object.is(x, -0) ? `-${s}` : s;
}

/** Python round(x, n) for n >= 0: the float nearest to the correctly rounded decimal. */
export function pyRound(x, n) {
  if (!Number.isFinite(x)) return x;
  const v = Number(pyFixed(x, n));
  return v === 0 ? (x < 0 || Object.is(x, -0) ? -0 : 0) : v;
}
