/* The Bhumi Associates agreement, accepted with a click (name, time, IP and version are recorded).
   This is a plain-language DRAFT: have the firm's lawyer confirm it, and bump AGREEMENT_VERSION when
   the wording changes so every associate is asked to accept again. Click-to-accept is weaker than a
   signed or Aadhaar-eSigned agreement; use real e-sign when the firm moves to a paid plan. */
export const AGREEMENT_VERSION = '2026-12-v1'
export const REGISTRATION_DAYS = 90

export const AGREEMENT_TEXT = [
  'Bhumi Associates — co-broking terms (version ' + AGREEMENT_VERSION + ')',
  '1. Role. You act as an independent co-broker with Bhumi Estates on the listings and deals you are given access to. You are not an employee, partner or agent of Bhumi Estates.',
  '2. Commission. Commission is shared only on a deal that closes and only as recorded against you on that deal. Nothing is payable on a deal that does not complete or where payment is not received. Tax is deducted at source as the law requires (s.194H).',
  '3. Client registration. A client you register through the portal is protected in your name for ' + REGISTRATION_DAYS + ' days from registration. If two associates register the same client, the first registration stands. A client already in Bhumi Estates’ records is not protected.',
  '4. Confidentiality. You will see only your side of a deal. Do not share the owner’s or other party’s identity, price, documents or contact details outside the deal, and do not approach an owner or buyer directly to bypass Bhumi Estates.',
  '5. Honesty. Do not misrepresent a property, its title, approvals or price. Your RERA registration, where one applies, must be valid and you will tell us if it lapses.',
  '6. Records. Your use of the portal is logged. Bhumi Estates may suspend your access at any time.',
  '7. Law. Karnataka law applies; disputes go to the courts at Bengaluru.',
].join('\n\n')
