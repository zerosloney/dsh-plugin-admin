/**
 * session-title.js — test fixture for scripts/verify-menu-injection.mjs, kept
 * as one pure function so that Node test can import it directly: impl.js
 * top-level references the loader's `require`, which only exists under the
 * host's client boot. No runtime caller — impl.js's title parsing went away
 * with the slot-based session menu; retiring this file waits for release
 * cleanup. Zero imports by design.
 */

/**
 * Parse a session title out of the sidebar anchor button's aria-label. The
 * DOM half that used to live in impl.js's sessionTitleFromRow (pick the
 * button, read the attribute) is gone with the slot-based session menu;
 * exported so the host-locale contract stays pinnable without a DOM.
 *
 * Known host shapes (ui-workspace locales):
 *   zh: 会话"<title>"的操作
 *   en: Session "<title>" actions    (older hosts, quoted)
 *   en: Session actions for <title>  (current hosts — NO quotes; this shape
 *       used to fall through to a strip fallback that yielded the garbage
 *       title "actions for <title>", which the fuzzy session matcher could
 *       then resolve to the WRONG session's id)
 *
 * An unrecognized shape answers null — the injection is skipped for that row.
 * The old strip fallback is gone on purpose: it existed to tolerate label
 * drift, and label drift is exactly what produced a confident garbage title
 * for the matcher to act on. Fail closed instead.
 * @param {string} label - the aria-label text.
 * @returns {string|null} the title, or null when no known shape matches.
 */
export function sessionTitleFromLabel(label) {
  var text = typeof label === 'string' ? label : ''
  var zh = /会话["“]([^"”]+)["”]/.exec(text)
  if (zh) return zh[1].trim()
  var en = /session\s*["“]([^"”]+)["”]/i.exec(text)
  if (en) return en[1].trim()
  var enFor = /^session\s+actions\s+for\s+(.+)$/i.exec(text)
  if (enFor) return enFor[1].trim() || null
  return null
}
