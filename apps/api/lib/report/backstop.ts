// The backstop (#479): every outgoing event is checked before it is sent. An
// exception on it that the reporting module did not build has its message
// removed; its type and frames stay. So an exception captured by the SDK
// itself or by a dependency does not carry its error's message.
//
// It covers exceptions only: a message event or extra data is not rewritten.
import type { ErrorEvent, EventHint } from '@sentry/nextjs';

import { isBuiltHere } from './index';

/**
 * `event` with the value of every exception removed, unless the exception
 * captured is one the reporting module built (its value is a place and a code).
 */
export function stripUnbuiltExceptionMessages<E extends ErrorEvent>(event: E, hint?: EventHint): E {
  if (isBuiltHere(hint?.originalException)) return event;
  for (const exception of event.exception?.values ?? []) delete exception.value;
  return event;
}
