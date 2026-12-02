import { describe, expect, test } from "bun:test";
import { ciLook, COLORS, mrIcon } from "../../src/ui/model";

describe("sidebar presentation rules", () => {
  test("MR icon color: open green, merged purple, closed red, and the shapes differ", () => {
    expect(mrIcon("open").color).toBe(COLORS.green);
    expect(mrIcon("merged").color).toBe(COLORS.purple);
    expect(mrIcon("closed").color).toBe(COLORS.red);
    expect(new Set(["open", "merged", "closed"].map((s) => mrIcon(s as any).tui)).size).toBe(3);
  });
  test("CI indicator states match the request", () => {
    expect(ciLook("unknown")).toEqual({ color: COLORS.gray, hollow: true, breathing: false });
    expect(ciLook("running")).toEqual({ color: COLORS.blue, hollow: false, breathing: true });
    expect(ciLook("stuck")).toEqual({ color: COLORS.yellow, hollow: false, breathing: false });
    expect(ciLook("running-failing")).toEqual({ color: COLORS.red, hollow: false, breathing: true });
    expect(ciLook("failed")).toEqual({ color: COLORS.red, hollow: false, breathing: false });
    expect(ciLook("passed")).toEqual({ color: COLORS.green, hollow: false, breathing: false });
  });
});
