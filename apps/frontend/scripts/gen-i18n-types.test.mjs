import { describe, expect, it } from "vitest";
import { generate, placeholderProblems } from "./gen-i18n-types.mjs";

/**
 * The catalogue type generator (#499). Its output is what makes a missing
 * `{{placeholder}}` a type error, so a value must come out as its literal.
 */
describe("gen-i18n-types", () => {
  it("types every value as its string literal, nested and sorted", () => {
    const { source, problems } = generate({
      common: { b: "Hello {{name}}", a: "Back" },
      account: { deep: { x: 'It\'s "quoted"' } },
    });
    expect(problems).toEqual([]);
    expect(source).toContain('readonly "b": "Hello {{name}}";');
    expect(source).toContain('readonly "x": "It\'s \\"quoted\\"";');
    expect(source.indexOf('"a"')).toBeLessThan(source.indexOf('"b"'));
    expect(source.indexOf('"account"')).toBeLessThan(source.indexOf('"common"'));
  });

  it("reports a malformed placeholder", () => {
    expect(placeholderProblems("Hi {{name}")).not.toEqual([]);
    expect(placeholderProblems("Hi {{first name}}")).not.toEqual([]);
    expect(placeholderProblems("Hi name}}")).not.toEqual([]);
    expect(placeholderProblems("Hi {{name}}, {{ count }}")).toEqual([]);
    const { problems } = generate({ common: { bad: "Hi {{name}" } });
    expect(problems[0]).toMatch(/^common\.bad: /);
  });

  it("refuses a value that is not a string or an object", () => {
    const { problems } = generate({ common: { n: 3 } });
    expect(problems).toEqual(["common.n: only strings and objects are allowed in a catalogue"]);
  });
});
