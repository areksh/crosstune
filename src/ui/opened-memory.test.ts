import { describe, expect, it } from "vitest";

import { OpenedMemory } from "./opened-memory.js";

describe("OpenedMemory", () => {
  it("keeps the last few opened, the least recently used going first", () => {
    const memory = new OpenedMemory<string>(2);
    memory.set("a", "A");
    memory.set("b", "B");
    expect(memory.get("a")).toBe("A");
    memory.set("c", "C");
    expect(memory.get("b")).toBeUndefined();
    expect(memory.get("a")).toBe("A");
    expect(memory.get("c")).toBe("C");
  });

  it("forgets one, or all of them after a write", () => {
    const memory = new OpenedMemory<string>();
    memory.set("a", "A");
    memory.set("b", "B");
    memory.drop("a");
    expect(memory.get("a")).toBeUndefined();
    memory.clear();
    expect(memory.get("b")).toBeUndefined();
  });

  it("keeps ten by default", () => {
    const memory = new OpenedMemory<number>();
    for (let i = 0; i < 11; i++) memory.set(String(i), i);
    expect(memory.get("0")).toBeUndefined();
    expect(memory.get("1")).toBe(1);
  });
});

describe("OpenedMemory: answers across a write", () => {
  it("are not kept when a write was sent after the open began", () => {
    const memory = new OpenedMemory<string>();
    const open = memory.begin();
    memory.clear(); // a write was sent
    expect(memory.current(open)).toBe(false);
    memory.set("a", "before the write", open);
    expect(memory.get("a")).toBeUndefined();
    const later = memory.begin();
    expect(memory.current(later)).toBe(true);
    memory.set("a", "after", later);
    expect(memory.get("a")).toBe("after");
  });
});
