// Stage 4 (D-040): may the owner use this pasted code? Studio cannot know, so it reads what it is told
// (the licence and where the code came from) and the code's own comments, and then:
//   - refuses a licence that forbids passing the code on ("no redistribution", "personal use only",
//     "all rights reserved", "proprietary", "non-commercial"): it would end up in a client's site;
//   - asks the owner to confirm their right to use it when the licence is missing or not one Studio
//     recognises, when it is copyleft (GPL family), or when the source or comments look like a paid or
//     members-only library;
//   - says nothing for common permissive licences and for the owner's own work.
// Studio never signs in to, fetches from, scrapes or bypasses any registry or paid library; these are
// plain text checks on what was pasted.

export interface ImportRights {
  /** 'ok': nothing to confirm. 'confirm': the owner must tick that they have the right. 'refuse': not added. */
  level: 'ok' | 'confirm' | 'refuse';
  /** Plain-English reasons, shown in the review. */
  reasons: string[];
}

const PERMISSIVE = /^(mit|mit-0|apache-2\.0|apache 2(\.0)?|apache licen[cs]e,? (version )?2(\.0)?|bsd(-[234]-clause)?|bsd [234]-clause|isc|0bsd|unlicen[cs]e|the unlicen[cs]e|cc0(-1\.0)?|cc0 1\.0|zlib|blueoak-1\.0\.0|python-2\.0|mpl-2\.0|mozilla public licen[cs]e 2\.0)$/i;
const OWN = /(^|\b)(your own work|original \(yours\)|my own( work)?|own work|written by me|studio original\b.*|i wrote (it|this))$/i;
const COPYLEFT = /\b(a?gpl|lgpl|gnu (affero |lesser )?general public licen[cs]e|eupl|cc[- ]by[- ]sa|osl-3\.0)\b/i;
const FORBIDS = /\b(no[- ]redistribut\w*|not (be )?(re)?distribut\w*|(do not|don'?t|may not|must not|cannot) (re)?(distribut\w*|share|resell|sublicen[cs]e)|all rights reserved|proprietary|personal use only|for personal use|non-?commercial|nc-?\d|internal use only|not for resale|single[- ]site licen[cs]e)\b/i;
const PAID = /\b(premium|paid|purchas\w*|licen[cs]e key|licen[cs]ed to|commercial licen[cs]e|pro (version|licen[cs]e|plan|member\w*|component|block|template)s?|subscribers? only|members? only|(un)?lock\w* (with|for|by)|requires? (a )?(pro|paid|premium) (plan|account|subscription))\b/i;
const PAID_URL = /(^|[/.\-_])(pro|premium|paid|plus|members?|vip)([/.\-_?#]|$)/i;

/** The code's comments: the only part of the code read here (a licence header usually sits in one). */
function commentsOf(code: string): string {
  const out: string[] = [];
  for (const m of code.matchAll(/\/\*[\s\S]*?\*\/|(^|[^:"'`\\])\/\/[^\n]*|<!--[\s\S]*?-->/gm)) out.push(m[0]);
  return out.join('\n').slice(0, 20_000);
}

export function importRights(input: { licence?: string; source?: string; code: string }): ImportRights {
  const licence = (input.licence ?? '').trim();
  const source = (input.source ?? '').trim();
  const comments = commentsOf(input.code);
  const refuse: string[] = [];
  const confirm: string[] = [];

  if (FORBIDS.test(licence)) refuse.push(`The licence you gave ("${licence.slice(0, 80)}") does not allow passing the code on. A component added to a site is passed on to everyone who visits it, so Studio will not add it.`);
  const inComments = FORBIDS.exec(comments);
  if (inComments) refuse.push(`The code's own comments say "${inComments[0]}". A component added to a site is passed on to everyone who visits it, so Studio will not add it.`);

  if (!licence) confirm.push('No licence was given. Confirm you have the right to use this code on the site.');
  else if (!refuse.length && !PERMISSIVE.test(licence) && !OWN.test(licence)) {
    if (COPYLEFT.test(licence)) confirm.push(`"${licence.slice(0, 80)}" is a copyleft licence: the site's own code may have to be shared under it. Confirm that is acceptable.`);
    else confirm.push(`Studio does not recognise the licence "${licence.slice(0, 80)}". Confirm you have the right to use this code on the site.`);
  }
  const paidText = PAID.exec(`${source}\n${comments}`);
  if (paidText) confirm.push(`It mentions "${paidText[0]}", which sounds like a paid or members-only library. Confirm your licence covers this site.`);
  else if (source && PAID_URL.test(source.replace(/^https?:\/\/[^/]*@/, ''))) confirm.push(`The source (${source.slice(0, 120)}) looks like a paid or members-only area. Confirm your licence covers this site.`);

  if (refuse.length) return { level: 'refuse', reasons: refuse };
  return confirm.length ? { level: 'confirm', reasons: confirm } : { level: 'ok', reasons: [] };
}
