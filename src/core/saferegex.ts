// A small regular expression matcher that cannot hang (spec SPEC-notifications F6). The pattern comes from a config file, a command or the agent,
// and the text from anyone who can comment. A backtracking engine can take minutes on a few dozen characters, and a timeout cannot be relied on
// in every runtime, so this one follows all the ways to match at once: the work is at most (pattern size) x (text length).
// Supported: literals, `.`, classes, `\d \w \s \b` and their negations, `^ $`, groups, `|`, `* + ? {m,n}`. Not: backreferences and lookarounds.
type Node =
  | { t: "char"; test: (c: string) => boolean }
  | { t: "assert"; test: (s: string, i: number) => boolean }
  | { t: "cat"; parts: Node[] }
  | { t: "alt"; options: Node[] }
  | { t: "rep"; node: Node; min: number; max: number };
type State =
  | { t: "char"; test: (c: string) => boolean; next: number }
  | { t: "assert"; test: (s: string, i: number) => boolean; next: number }
  | { t: "split"; next: number; other: number }
  | { t: "jump"; next: number }
  | { t: "match" };

const MAX_STATES = 2000;
const MAX_REPEAT = 1000;

function parse(src: string): Node {
  let i = 0;
  const single = (cls: string) => { const re = new RegExp(`^(?:${cls})$`, "i"); return { t: "char" as const, test: (c: string) => re.test(c) }; };
  const literal = (ch: string) => { const l = ch.toLowerCase(); return { t: "char" as const, test: (c: string) => c.toLowerCase() === l }; };
  const word = (c: string | undefined) => !!c && /\w/.test(c);
  const escaped = (): Node => {
    const c = src[i++];
    if (c === undefined) throw new Error("ends with a single backslash");
    if ("dDwWsS".includes(c)) return single(`\\${c}`);
    if (c === "b" || c === "B") return { t: "assert", test: (s, p) => (word(s[p - 1]) !== word(s[p])) === (c === "b") };
    if (/[1-9k]/.test(c)) throw new Error("backreferences are not supported");
    const control: Record<string, string> = { n: "\n", t: "\t", r: "\r", f: "\f", v: "\v", "0": "\0" };
    if (c === "x" || c === "u") {
      const n = c === "x" ? 2 : 4; const hex = src.slice(i, i + n);
      if (hex.length === n && /^[0-9a-f]+$/i.test(hex)) { i += n; return literal(String.fromCharCode(Number.parseInt(hex, 16))); }
    }
    return literal(control[c] ?? c);
  };
  const atom = (): Node => {
    const c = src[i++]!;
    if (c === "(") {
      if (src[i] === "?") {
        const named = /^\?<[A-Za-z_]\w*>/.exec(src.slice(i));
        if (src[i + 1] === ":") i += 2; else if (named) i += named[0].length; else throw new Error("lookarounds are not supported");
      }
      const inner = alternatives();
      if (src[i++] !== ")") throw new Error("missing )");
      return inner;
    }
    if (c === "[") {
      const start = i - 1;
      if (src[i] === "^") i++;
      while (i < src.length && src[i] !== "]") i += src[i] === "\\" ? 2 : 1;
      if (src[i++] !== "]") throw new Error("missing ]");
      return single(src.slice(start, i));
    }
    if (c === "\\") return escaped();
    if (c === ".") return { t: "char", test: (ch) => ch !== "\n" };
    if (c === "^") return { t: "assert", test: (_s, p) => p === 0 };
    if (c === "$") return { t: "assert", test: (s, p) => p === s.length };
    if ("*+?".includes(c)) throw new Error(`nothing to repeat before ${c}`);
    return literal(c);
  };
  const repeat = (): Node => {
    let node = atom();
    for (;;) {
      const braces = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i));
      let min: number; let max: number;
      if (src[i] === "*") { min = 0; max = Infinity; i++; }
      else if (src[i] === "+") { min = 1; max = Infinity; i++; }
      else if (src[i] === "?") { min = 0; max = 1; i++; }
      else if (braces) { min = Number(braces[1]); max = braces[2] === undefined ? min : braces[3] ? Number(braces[3]) : Infinity; i += braces[0].length; }
      else return node;
      if (min > MAX_REPEAT || (max !== Infinity && (max > MAX_REPEAT || max < min))) throw new Error("repetition count out of range");
      if (src[i] === "?") i++; // lazy or greedy makes no difference to whether it matches
      if (/^[*+?]|^\{\d+(,\d*)?\}/.test(src.slice(i))) throw new Error("nothing to repeat");
      node = { t: "rep", node, min, max };
    }
  };
  const alternatives = (): Node => {
    const options: Node[] = [];
    for (;;) {
      const parts: Node[] = [];
      while (i < src.length && src[i] !== "|" && src[i] !== ")") parts.push(repeat());
      options.push({ t: "cat", parts });
      if (src[i] !== "|") break;
      i++;
    }
    return options.length === 1 ? options[0]! : { t: "alt", options };
  };
  const tree = alternatives();
  if (i < src.length) throw new Error("unmatched )");
  return tree;
}

function compile(tree: Node): State[] {
  const states: State[] = [];
  const add = <T extends State>(s: T): T => { if (states.length >= MAX_STATES) throw new Error("pattern is too complex"); states.push(s); return s; };
  const emit = (n: Node): void => {
    if (n.t === "char" || n.t === "assert") { add({ t: n.t, test: n.test, next: states.length + 1 } as State); return; }
    if (n.t === "cat") { for (const p of n.parts) emit(p); return; }
    if (n.t === "alt") {
      const ends: { next: number }[] = [];
      n.options.forEach((o, k) => {
        const split = k < n.options.length - 1 ? add({ t: "split", next: states.length + 1, other: 0 }) : undefined;
        emit(o);
        if (split) { ends.push(add({ t: "jump", next: 0 })); split.other = states.length; }
      });
      for (const e of ends) e.next = states.length;
      return;
    }
    // A node that adds no states (an empty group) matches the same however often it repeats. Looping on it would never reach MAX_STATES,
    // so nested counts such as (((){1000}){1000}){1000} would hang the compiler.
    const before = states.length;
    for (let k = 0; k < n.min; k++) { emit(n.node); if (states.length === before) break; }
    if (n.max === Infinity) {
      const top = states.length; const split = add({ t: "split", next: top + 1, other: 0 });
      emit(n.node); add({ t: "jump", next: top }); split.other = states.length;
    } else {
      const skips: { other: number }[] = [];
      for (let k = n.min; k < n.max; k++) { skips.push(add({ t: "split", next: states.length + 1, other: 0 })); emit(n.node); }
      for (const s of skips) s.other = states.length;
    }
  };
  emit(tree); add({ t: "match" });
  return states;
}

/** Compiles a pattern (case-insensitive) into "does it occur anywhere in this text?". Throws with a readable reason on a pattern it cannot run. */
export function compilePattern(source: string): (text: string) => boolean {
  const states = compile(parse(source));
  return (text) => {
    const seen = new Int32Array(states.length).fill(-1);
    let current: number[] = [];
    let pending: number[] = [];
    for (let i = 0; i <= text.length; i++) {
      // Everything reachable at this position without reading a character, plus a fresh start here (the pattern may begin anywhere).
      const stack = [...pending, 0];
      current = [];
      while (stack.length) {
        const at = stack.pop()!;
        if (seen[at] === i) continue;
        seen[at] = i;
        const s = states[at]!;
        if (s.t === "match") return true;
        if (s.t === "split") stack.push(s.next, s.other);
        else if (s.t === "jump") stack.push(s.next);
        else if (s.t === "assert") { if (s.test(text, i)) stack.push(s.next); }
        else current.push(at);
      }
      pending = [];
      if (i < text.length) for (const at of current) { const s = states[at] as Extract<State, { t: "char" }>; if (s.test(text[i]!)) pending.push(s.next); }
    }
    return false;
  };
}
