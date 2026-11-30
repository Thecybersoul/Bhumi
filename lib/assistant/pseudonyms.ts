import { createHmac } from 'node:crypto'

/* ═══════════════════════════════════════════════════════════
   Keeping phone numbers and email addresses off a free model.

   A free tier may let people at the provider read prompts, and
   the assistant handles WhatsApp and Instagram chats. So before
   anything goes to a compatible (non-Claude) model, every phone
   number and email is swapped for a placeholder such as
   [phone-1a2b3c4d]. The model works with the placeholders; the
   real value is put back in the arguments of the tool it calls
   and in the text shown to the person, so nothing is lost on the
   ERP side.

   Placeholders are keyed on the value, so the same number is the
   same placeholder in every turn and the stored conversation
   (which keeps real values) can be hidden again each time.

   This hides direct identifiers only. Names and what people wrote
   still reach the model, so it reduces the exposure; it does not
   make a free tier private.
   ═══════════════════════════════════════════════════════════ */

// Indian mobiles (optionally +91 / 91, 10 digits, one space or dash in the middle) and
// other +country numbers. Dates, ids and prices never look like this, which matters: a
// swapped value comes back unchanged, but the model should still be able to read a date.
const PHONE_RE = /(?<![\d.])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)|(?<![\d.])\+(?!91)\d{1,3}[\s-]?\d[\d\s-]{6,12}\d(?!\d)/g
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const TOKEN_RE = /\[(?:phone|email)-[0-9a-f]{8}\]/g

/** True if text still holds a placeholder (one the model made up, or never saw). */
export const HAS_TOKEN = /\[(?:phone|email)-[0-9a-f]{8}\]/

export const PSEUDONYM_NOTE =
  '\n\nPhone numbers and email addresses appear as placeholders like [phone-1a2b3c4d] or [email-1a2b3c4d]. When a tool call or reply needs one, copy the placeholder exactly; the real value is put back for you. Never invent, edit or shorten a placeholder.'

export class Pseudonyms {
  private vault = new Map<string, string>()
  private secret = process.env.AUTH_SECRET || process.env.ADMIN_PASSWORD || 'bhumi-assistant-placeholders'

  private token(kind: 'phone' | 'email', raw: string): string {
    const id = createHmac('sha256', this.secret).update(`${kind}:${raw}`).digest('hex').slice(0, 8)
    const t = `[${kind}-${id}]`
    this.vault.set(t, raw)
    return t
  }

  /** Real values → placeholders. Safe to run on text that already holds placeholders. */
  hide(text: string): string {
    return text.replace(EMAIL_RE, (m) => this.token('email', m)).replace(PHONE_RE, (m) => this.token('phone', m))
  }

  /** Placeholders → the real values this request has seen. Unknown ones are left as they are. */
  reveal(text: string): string {
    return text.replace(TOKEN_RE, (t) => this.vault.get(t) ?? t)
  }
}

/** Reveals a streamed reply chunk by chunk. A placeholder can arrive split across chunks,
 *  so an unfinished "[…" at the end is held back until it closes or turns out not to be one. */
export function streamReveal(pseudo: Pseudonyms, emit: (text: string) => void) {
  let held = ''
  return {
    push(chunk: string) {
      let buf = held + chunk
      const open = buf.lastIndexOf('[')
      held = ''
      if (open >= 0 && buf.indexOf(']', open) < 0 && buf.length - open <= 24) {
        held = buf.slice(open)
        buf = buf.slice(0, open)
      }
      if (buf) emit(pseudo.reveal(buf))
    },
    flush() {
      if (held) emit(pseudo.reveal(held))
      held = ''
    },
  }
}
