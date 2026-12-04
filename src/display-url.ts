/**
 * Printable form of a URL: a non-empty username, password, query, or hash is
 * masked as `***`, so a token in the URL is not printed but the reader can
 * still see a part was there. An empty part stays empty. A value that does
 * not parse is never printed.
 */

const UNPARSED = 'a URL that could not be parsed';
const MASK = '***';

export function displayUrl(value: string, unparsed: string = UNPARSED): string {
  try {
    const parsed = new URL(value);
    if (parsed.username) parsed.username = MASK;
    if (parsed.password) parsed.password = MASK;
    if (parsed.search) parsed.search = MASK;
    if (parsed.hash) parsed.hash = MASK;
    return parsed.href;
  } catch {
    return unparsed;
  }
}
