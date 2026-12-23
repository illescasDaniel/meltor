/**
 * Blender's Python objects as JavaScript ones. Every access is a request that Blender answers before the next line of the
 * scene runs, so a scene reads like a Blender script, without `await`. About 0.1 ms each.
 */
import { readSync, writeSync } from "node:fs";
import { inspect } from "node:util";

type Target = (() => void) & { [inspect.custom]?: () => string };
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const CODES: [new (...a: never[]) => ArrayBufferView, string][] = [
  [Float32Array, "f"], [Float64Array, "d"], [Int32Array, "i"], [Uint32Array, "I"], [Int16Array, "h"], [Uint16Array, "H"], [Int8Array, "b"], [Uint8Array, "B"],
];
const plain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

export class Bridge {
  readonly #out: number;
  readonly #in: number;
  readonly #ids = new WeakMap<object, number>();
  /** Objects JavaScript has dropped, to be dropped in Python with the next request. */
  #free: number[] = [];
  readonly #dropped = new FinalizationRegistry<number>((id) => this.#free.push(id));
  readonly #chunk = Buffer.alloc(1 << 16);

  /** Two file descriptors: requests go out of one, answers come in on the other. */
  constructor(out: number, input: number) { [this.#out, this.#in] = [out, input]; }

  ask(op: string, more: Record<string, Json> = {}): any {
    const request = Buffer.from(`${JSON.stringify({ op, ...more, ...(this.#free.length ? { free: this.#free } : {}) })}\n`), parts: Buffer[] = [];
    this.#free = [];
    try { for (let at = 0; at < request.length;) at += writeSync(this.#out, request, at); } catch { throw new Error("Blender stopped"); }
    do {
      const n = readSync(this.#in, this.#chunk);
      if (!n) throw new Error("Blender stopped");
      parts.push(Buffer.from(this.#chunk.subarray(0, n)));
    } while (parts.at(-1)!.at(-1) !== 10);
    const answer = JSON.parse(Buffer.concat(parts).toString()) as { v: Json } | { error: string };
    if ("error" in answer) throw new Error(answer.error);
    return this.#decode(answer.v);
  }

  /** The `bpy` module. */
  root(): any { return this.#wrap(0); }
  python(code: string, vars: Record<string, unknown> = {}): any { return this.ask("python", { code, vars: this.#fields(vars) }); }
  module(name: string): any { return this.ask("module", { name }); }

  #decode(v: Json): unknown {
    if (Array.isArray(v)) return v.map((x) => this.#decode(x));
    if (typeof v !== "object" || v === null) return v;
    const x = v["v"]!;
    switch (v["$"]) {
      case "object": return this.#wrap(x as number);
      case "set": return new Set((x as Json[]).map((y) => this.#decode(y)));
      case "dict": return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, this.#decode(y)]));
      default: return x === "nan" ? NaN : x === "inf" ? Infinity : -Infinity;
    }
  }

  #encode(v: unknown): Json {
    if (v === undefined || v === null) return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : { $: "float", v: String(v) };
    if (typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "function" || typeof v === "object") {
      const id = this.#ids.get(v);
      if (id !== undefined) return { $: "object", v: id };
    }
    if (Array.isArray(v)) return Array.from(v, (x) => this.#encode(x)); // Array.from: holes too
    if (v instanceof Set) return { $: "set", v: [...v].map((x) => this.#encode(x)) };
    if (ArrayBuffer.isView(v)) {
      const code = CODES.find(([type]) => v instanceof type)?.[1];
      if (code) return { $: code, v: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") };
    }
    if (plain(v)) return { $: "dict", v: this.#fields(v) };
    if (typeof v === "function") throw new TypeError("Blender can't call a JavaScript function. Do it in the function the scene returns, or write that part with python()");
    throw new TypeError(`Blender can't use this value: ${inspect(v, { depth: 0 })}`);
  }

  #fields(o: Record<string, unknown>): Record<string, Json> {
    return Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined).map(([k, x]) => [k, this.#encode(x)]));
  }

  #wrap(t: number): unknown {
    const target: Target = () => {}, text = (): string => this.ask("text", { t });
    target[inspect.custom] = text; // console.log looks at the target, not at the proxy
    const items = (): unknown[] => this.ask("iter", { t });
    const proxy = new Proxy(target, {
      get: (_, k) => {
        if (k === Symbol.iterator) return () => items()[Symbol.iterator]();
        if (k === Symbol.toPrimitive || k === "toString" || k === "toJSON") return text;
        if (typeof k === "symbol" || k === "then") return undefined; // "then": it is not a promise
        return this.ask("get", { t, k: key(k) });
      },
      set: (_, k, v) => {
        if (typeof k === "symbol") return false;
        this.ask("set", { t, k: key(k), v: this.#encode(v) });
        return true;
      },
      // As in Python's f(a, b, c=1): an object at the end has the named arguments.
      apply: (_, __, args: unknown[]) => {
        const named = plain(args.at(-1)) ? (args.at(-1) as Record<string, unknown>) : undefined;
        return this.ask("call", { t, a: (named ? args.slice(0, -1) : args).map((a) => this.#encode(a)), kw: named ? this.#fields(named) : {} });
      },
      has: () => { throw new TypeError('"in" does not work on Blender objects. Use .get(name), which gives null when there is none'); },
      deleteProperty: () => { throw new TypeError("delete does not work on Blender objects. Use the collection's remove()"); },
    });
    this.#ids.set(proxy, t);
    if (t) this.#dropped.register(proxy, t);
    return proxy;
  }
}

const key = (k: string): string | number => (/^-?\d+$/.test(k) ? Number(k) : k);
