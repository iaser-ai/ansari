/** A question asked some other way than from the field, and how that ended. */
export interface Settled {
  question: string;
  sent: boolean;
}

/**
 * The field's text once such a question has ended. One that was not sent is put
 * in the field, on a line of its own before what is typed there, so nothing
 * typed is lost. One that was sent leaves it, if it is what stood there.
 */
export function afterSettled(text: string, { question, sent }: Settled): string {
  const typed = text.trim();
  if (sent) return typed === question ? '' : text;
  if (typed === '') return question;
  return typed === question || text.startsWith(`${question}\n`) ? text : `${question}\n${text}`;
}
