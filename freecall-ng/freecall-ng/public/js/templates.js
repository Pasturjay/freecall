// Ready-to-send wording for partner outreach. Everything in [square brackets] is for the partner or you to fill in.
const CO = 'Fecund Integrated Technology Limited';
const TYPE = { ngo: 'non-governmental organisation', sme: 'business', fintech: 'financial technology company', ecommerce: 'online business', faith: 'faith-based organisation', school: 'school', clinic: 'clinic', government: 'government agency', other: 'organisation' };
const fmtDate = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '[date]');
const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const where = (b) => [b.lga, b.state].filter(Boolean).join(', ');

// Short message to ask a partner for a letter (WhatsApp or email).
export function requestMsg(b, origin) {
  const who = b.signatory_name ? 'Hello ' + b.signatory_name : 'Hello';
  return `${who},

Thank you for trying freecall.ng with ${b.name}. It lets your beneficiaries or customers call you free from a link, with no airtime and no app.

We are preparing grant applications and would be grateful for a short letter of support from ${b.name}. It only needs to say that you tried the service and would use it, on your letterhead, signed by ${b.signatory_title || 'an authorised officer'}. It is not a contract.

To make this easy, we have drafted the letter for you to edit and sign. Please reply with a signed PDF or a clear photo. If you need anything changed, tell us.

Your call line: ${origin}/${b.slug}

Thank you,
${CO}
hello@freecall.ng`;
}

// Letter of support / intent, written for the partner to put on their letterhead.
export function loiLetter(b, u) {
  const calls = u && u.calls ? `During this time the line received ${u.calls} call${u.calls === 1 ? '' : 's'}${u.minutes ? ' (about ' + u.minutes + ' minutes of conversation)' : ''}. ` : '';
  const since = b.pilot_started_on ? `since ${fmtDate(b.pilot_started_on)}` : 'since [month and year]';
  const kind = TYPE[b.org_type] || 'organisation';
  return `[PARTNER LETTERHEAD]

Date: ${today()}

To: ${CO}
Re: Letter of support and intent for the freecall.ng service

To whom it may concern,

${b.name} is a ${kind}${where(b) ? ' based in ' + where(b) : ''}${b.sector ? ', working in ' + b.sector : ''}.

We have been using freecall.ng ${since}. freecall.ng lets the people we serve call us free of charge from a web link, without airtime and without installing an app. ${calls}

We confirm the following. [Edit or delete anything that is not true for us.]
1. We have tested the service and found it useful for [describe how, for example: receiving calls from beneficiaries who cannot afford airtime].
2. We intend to continue using freecall.ng and, subject to our internal approvals, to [expand its use to ... / use it in our programme ...].
3. We support ${CO} in its applications for grants and other funding to develop the service.

This letter shows our support and intent. It does not create a legal or financial obligation for either party unless we sign a separate agreement.

Yours faithfully,

[Signature]
${b.signatory_name || '[Name]'}
${b.signatory_title || '[Title]'}, ${b.name}
${b.contact_phone || '[Phone]'} | ${b.contact_email || '[Email]'}`;
}

// Pilot agreement. A DRAFT: have a Nigerian lawyer review it before you use it.
export function mou(b) {
  return `DRAFT: have a Nigerian lawyer review this before use.

PILOT PARTICIPATION AGREEMENT

Date: ${today()}

Between
1. ${CO}, the operator of freecall.ng ("freecall.ng"); and
2. ${b.name}${where(b) ? ', ' + where(b) : ''} ("the Partner").

1. Purpose
freecall.ng provides the Partner with a free call line, reachable from a web link, so that people can call the Partner without airtime. This agreement covers a pilot of that service.

2. What the pilot includes
- A call line at the Partner's own link, on the "${b.plan || 'pilot'}" plan, at no charge during the pilot.
- Support by email at hello@freecall.ng.
- Pilot period: from ${fmtDate(b.pilot_started_on)} for [90] days, unless extended in writing.

3. What freecall.ng will do
- Keep the service available with reasonable care, though it is a pilot and may have interruptions.
- Keep call data private and use it only to run the service and to produce combined, non-identifying usage figures.
- Delete or return the Partner's data on request when the pilot ends.

4. What the Partner will do
- Use the service lawfully. It is not for emergency services.
- Tell callers when a call may be recorded and only record where the caller agrees.
- Keep its sign-in details safe and tell freecall.ng about any misuse.

5. Data protection
Both parties will follow the Nigeria Data Protection Act 2023 and related rules. The Partner decides why it collects call information from its callers. freecall.ng handles that information on the Partner's behalf. Recordings are kept for the period set by the plan and are available only to the Partner's team.

6. Use of the Partner's name
freecall.ng may use the Partner's name and combined usage figures in funding applications only after the Partner agrees in writing, for example through a letter of support. Logos and quotes need separate permission.

7. No obligation to continue
Either party may end the pilot with 14 days' written notice. Joining the pilot does not oblige the Partner to buy any plan afterwards.

8. Governing law
This agreement is governed by the laws of the Federal Republic of Nigeria.

Signed for ${CO}:
Name: ____________________   Title: ____________________   Date: ____________

Signed for ${b.name}:
Name: ${b.signatory_name || '____________________'}   Title: ${b.signatory_title || '____________________'}   Date: ____________`;
}
