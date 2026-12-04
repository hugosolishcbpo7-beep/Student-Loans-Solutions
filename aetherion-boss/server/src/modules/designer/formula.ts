/**
 * Safe formula evaluator for calculated fields. Supports numbers, field identifiers,
 * + - * / parentheses, unary minus. No eval, no property access, no function calls.
 */
type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c)) { let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++; const lit = src.slice(i, j); if (!/^\d+(\.\d+)?$/.test(lit)) throw new Error(`Invalid number '${lit}'`); out.push({ t: 'num', v: Number(lit) }); i = j; continue; }
    if (/[a-z_]/.test(c)) { let j = i; while (j < src.length && /[a-z0-9_]/.test(src[j])) j++; out.push({ t: 'id', v: src.slice(i, j) }); i = j; continue; }
    if ('+-*/()'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new Error(`Unexpected character '${c}' in formula`);
  }
  return out;
}

export function formulaRefs(src: string): string[] { return lex(src).filter((t) => t.t === 'id').map((t) => t.v as string); }

export function evaluateFormula(src: string, vars: Record<string, unknown>): number | null {
  const toks = lex(src); let p = 0; let missing = false;
  const peek = () => toks[p];
  const expr = (): number => { let v = term(); while (peek()?.t === 'op' && (peek()!.v === '+' || peek()!.v === '-')) { const o = toks[p++].v; const r = term(); v = o === '+' ? v + r : v - r; } return v; };
  const term = (): number => { let v = factor(); while (peek()?.t === 'op' && (peek()!.v === '*' || peek()!.v === '/')) { const o = toks[p++].v; const r = factor(); v = o === '*' ? v * r : v / r; } return v; };
  const factor = (): number => {
    const t = toks[p++];
    if (!t) throw new Error('Unexpected end of formula');
    if (t.t === 'num') return t.v;
    if (t.t === 'id') { const x = Number(vars[t.v]); if (vars[t.v] === undefined || vars[t.v] === null || Number.isNaN(x)) { missing = true; return 0; } return x; }
    if (t.v === '-') return -factor();
    if (t.v === '(') { const v = expr(); if (toks[p++]?.v !== ')') throw new Error('Missing )'); return v; }
    throw new Error(`Unexpected '${t.v}'`);
  };
  const v = expr(); // full parse always runs, so malformed formulas are rejected even when values are missing
  if (p !== toks.length) throw new Error('Trailing tokens in formula');
  if (missing) return null;
  return Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null;
}
