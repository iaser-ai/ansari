import { describe, expect, it } from "vitest";
// Reanimated's own builder for the styles a `useAnimatedStyle` worklet
// returns on native (`updateProps.native.ts` passes every style update
// through it before Fabric). Imported by a computed
// specifier so `tsc` does not type-check Reanimated's sources.
const BUILDER = "react-native-reanimated/src/common/style/propsBuilder";

type Builder = { build(props: Record<string, unknown>): Record<string, unknown> };

describe("animated logical styles on native", () => {
  it("reach Fabric under their own names", async () => {
    const { stylePropsBuilder } = (await import(/* @vite-ignore */ BUILDER)) as {
      stylePropsBuilder: Builder;
    };
    const update = {
      paddingInlineStart: 240,
      paddingInlineEnd: 320,
      insetInlineStart: 240,
      insetInlineEnd: 352,
      borderStartStartRadius: 18,
      borderStartEndRadius: 18,
    };
    expect(stylePropsBuilder.build(update)).toEqual(update);
    // The builder drops what it does not know, so the equality above is
    // the builder accepting each name, not passing everything through.
    expect(stylePropsBuilder.build({ notAStyle: 1 })).toEqual({});
  });
});
