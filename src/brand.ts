/**
 * Glance scanner: the brand mark. glance-guard keeps the same constants and
 * nothing checks they match, so change both together. Scanner output is a
 * report a person reads, so the mark stands alone.
 */

/** The mark. U+1F440, Emoji_Presentation, no variation selector wanted. */
export const MARK = '\u{1F440}';

/** Deny tier. Unused here; kept so the two copies match. */
export const MARK_DENY = '\u{1F440}\u{1F534}';
