// Helpers for reading the RSC ("flight") payload Next.js sends with every page.

/** Join every self.__next_f.push([1, "..."]) chunk into one RSC payload string. */
export function extractFlight(html) {
  const marker = 'self.__next_f.push([1,';
  const parts = [];
  let at = 0;
  while ((at = html.indexOf(marker, at)) !== -1) {
    let start = at + marker.length;
    while (start < html.length && /\s/.test(html[start])) start++;
    if (html[start] === '"') {
      let end = start + 1;
      for (; end < html.length; end++) {
        if (html[end] === '\\') end++;
        else if (html[end] === '"') break;
      }
      if (end < html.length) {
        try {
          const chunk = JSON.parse('[' + html.slice(start, end + 1) + ']')[0];
          if (typeof chunk === 'string') parts.push(chunk);
        } catch {
          // Ignore a malformed chunk; the remaining chunks may still be useful.
        }
        at = end + 1;
        continue;
      }
    }
    at += marker.length;
  }
  return parts.join('');
}

/** Read one complete JSON value that starts at `start`. */
function scanJsonValue(text, start) {
  const first = text[start];
  if (first === '"') {
    for (let i = start + 1; i < text.length; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === '"') return { raw: text.slice(start, i + 1), end: i + 1 };
    }
    return null;
  }
  if (first === '[' || first === '{') {
    const stack = [first === '[' ? ']' : '}'];
    let inString = false;
    let escaped = false;
    for (let i = start + 1; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '[') stack.push(']');
      else if (ch === '{') stack.push('}');
      else if (ch === ']' || ch === '}') {
        if (stack[stack.length - 1] !== ch) return null;
        stack.pop();
        if (stack.length === 0) return { raw: text.slice(start, i + 1), end: i + 1 };
      }
    }
    return null;
  }
  const match = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(start, start + 64));
  return match ? { raw: match[0], end: start + match[0].length } : null;
}

/** Every valid JSON value stored under `"key":` in the payload, in document order. */
export function findJsonValues(text, key) {
  const needle = JSON.stringify(key) + ':';
  const values = [];
  let at = 0;
  while ((at = text.indexOf(needle, at)) !== -1) {
    let start = at + needle.length;
    while (start < text.length && /\s/.test(text[start])) start++;
    const found = scanJsonValue(text, start);
    if (found) {
      try {
        values.push(JSON.parse(found.raw));
      } catch {
        // Not JSON (for example an RSC reference); keep looking.
      }
      at = found.end;
    } else {
      at += needle.length;
    }
  }
  return values;
}

/** First valid JSON value stored under `"key":`, or undefined. */
export function findJsonValue(text, key) {
  return findJsonValues(text, key)[0];
}

/** Decode a JSON string literal (for example a "children":"..." value). */
export function parseJsonString(literal) {
  if (typeof literal !== 'string') return null;
  try {
    const value = JSON.parse(literal);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Catalogue cards are plain JSON objects embedded in the RSC payload. They are
 * found by their leading "slug" property and validated before being returned.
 */
export function extractCards(flight) {
  const cards = [];
  let at = 0;
  while ((at = flight.indexOf('{"slug":', at)) !== -1) {
    const found = scanJsonValue(flight, at);
    if (!found) break;
    try {
      const value = JSON.parse(found.raw);
      if (
        value &&
        value.slug && value.title && value.href &&
        (value.type === 'SHOW' || value.type === 'MOVIE') &&
        /^\/(show|title)\//.test(value.href)
      ) {
        cards.push({
          slug: String(value.slug),
          href: String(value.href),
          title: String(value.title).trim(),
          poster: typeof value.poster === 'string' ? value.poster : null,
          year: Number.isFinite(Number(value.year)) && Number(value.year) > 1800 ? Number(value.year) : null,
          type: value.type,
          category: typeof value.category === 'string' ? value.category : '',
          rating: typeof value.rating === 'string' && value.rating !== '$undefined' ? value.rating : null,
          meta: typeof value.meta === 'string' && value.meta !== '$undefined' ? value.meta : null,
          genres: Array.isArray(value.genres)
            ? value.genres.filter((g) => typeof g === 'string')
            : typeof value.genres === 'string' && /^\$[0-9a-f]+$/i.test(value.genres) ? [value.genres] : [],
          aka: Array.isArray(value.aka) ? value.aka.filter((g) => typeof g === 'string') : [],
          views: Number.isFinite(Number(value.views)) ? Number(value.views) : null,
        });
      }
    } catch {
      // Ignore malformed objects and continue with the next one.
    }
    at = found.end;
  }
  return cards;
}

/** RSC line references such as 11:["Anime","Comedy"] used by home-page cards. */
export function flightReferences(flight) {
  const refs = new Map();
  const re = /(?:^|\n)([0-9a-f]+):((?:\[[^\n]*|\{[^\n]*))/g;
  for (const match of flight.matchAll(re)) {
    try {
      refs.set(match[1], JSON.parse(match[2]));
    } catch {
      // Not a self-contained JSON line.
    }
  }
  return refs;
}