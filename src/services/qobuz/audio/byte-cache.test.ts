import { describe, expect, it } from "vitest";
import { ByteCache } from "./byte-cache.js";

const bytes = (n: number) => new Uint8Array(n);

describe("ByteCache", () => {
  it("evicts the least recently used entry when over the cap", () => {
    const c = new ByteCache(() => 100);
    c.set("a", bytes(40));
    c.set("b", bytes(40));
    c.get("a"); // a is now newer than b
    c.set("c", bytes(40));
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBeDefined();
    expect(c.get("c")).toBeDefined();
    expect(c.size).toBe(80);
  });
  it("clears everything it holds", () => {
    const c = new ByteCache(() => 100);
    c.set("a", bytes(40));
    c.set("b", bytes(30));
    c.clear();
    expect(c.size).toBe(0);
    expect(c.get("a")).toBeUndefined();
    c.set("c", bytes(90));
    expect(c.size).toBe(90);
  });
  it("does not keep an entry larger than the cap", () => {
    const c = new ByteCache(() => 100);
    c.set("a", bytes(40));
    c.set("big", bytes(101));
    expect(c.get("big")).toBeUndefined();
    expect(c.get("a")).toBeDefined();
    expect(c.size).toBe(40);
  });
  it("re-reads the cap at each set", () => {
    let cap = 100;
    const c = new ByteCache(() => cap);
    c.set("a", bytes(60));
    cap = 50;
    c.set("b", bytes(30));
    expect(c.get("a")).toBeUndefined();
    expect(c.get("b")).toBeDefined();
    expect(c.size).toBe(30);
  });
  it("replacing a key does not double count", () => {
    const c = new ByteCache(() => 100);
    c.set("a", bytes(40));
    c.set("a", bytes(50));
    expect(c.size).toBe(50);
  });
});
