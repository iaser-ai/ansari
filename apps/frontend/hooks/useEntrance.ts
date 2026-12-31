import { useReducedMotion } from 'react-native-reanimated';

/**
 * An entrance to give a view's `entering`, or none for a reader who has
 * animations off. `ReduceMotion.System` on the entrance itself is not enough:
 * on Android it then never lands, and the view stays invisible (#484).
 */
export function useEntrance<T>(entrance: T): T | undefined {
  return useReducedMotion() ? undefined : entrance;
}
