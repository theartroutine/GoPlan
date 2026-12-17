// Mirrors backend/friends/validators.py parse_identify_tag so the web client
// only spends the friends_search quota on tags the API can accept.
const NAME_PATTERN = /^[a-z]{3,24}$/;
const CODE_PATTERN = /^[A-Z0-9]{6}$/;
// Python str.strip() whitespace: unlike String.prototype.trim it also strips
// U+001C-U+001F and U+0085 but keeps U+FEFF.
const WHITESPACE = /[\t\n\v\f\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

function strip(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && WHITESPACE.test(value[start])) start += 1;
  while (end > start && WHITESPACE.test(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

export const FRIEND_TAG_FORMAT_HINT =
  "Use 3 to 24 letters (a-z), then # and six letters or digits, like minh#ABC123.";

/** Return the canonical `name#CODE` tag, or null when the API would reject it. */
export function normalizeFriendTag(value: string): string | null {
  const parts = strip(value).split("#");
  if (parts.length !== 2) return null;

  const name = strip(parts[0]).toLowerCase();
  const code = strip(parts[1]).toUpperCase();
  if (!NAME_PATTERN.test(name) || !CODE_PATTERN.test(code)) return null;

  return `${name}#${code}`;
}
