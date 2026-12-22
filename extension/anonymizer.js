// Like the CLI, this produces recognizable sample data. Keys, dates, literals
// and some formatting are deliberately retained. Review output before sharing.
const FIRST_NAMES = "Alex Blake Casey Drew Emery Finley Harper Jordan Kai Logan Morgan Parker Quinn Riley Rowan Sage Skyler Taylor".split(" ");
const LAST_NAMES = "Anderson Brooks Carter Diaz Ellis Foster Garcia Hayes Kim Lopez Nguyen Patel Reed Shaw Turner Walsh".split(" ");
const LITERALS = new Set(["", "true", "false", "null", "none", "nil", "undefined", "yes", "no", "y", "n", "n/a", "na"]);
const IPV4_RANGES = ["192.0.2", "198.51.100", "203.0.113"];
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const HEX = "0123456789abcdef";

const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const DAY = String.raw`(?:(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\.?,?\s)?`;
const CLOCK = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:\s?[ap]\.?m\.?)?`;
const ZONE = String.raw`(?:\s?(?:z|utc|gmt|[+-]\d{2}(?::?\d{2})?))?`;
const DATE = [
  String.raw`\d{4}[-/]\d{1,2}[-/]\d{1,2}`,
  String.raw`\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})`,
  String.raw`${MONTH}\s\d{1,2}(?:st|nd|rd|th)?,?\s\d{4}`,
  String.raw`\d{1,2}[\s-]${MONTH}[\s-](?:\d{4}|\d{2})`,
].join("|");
const DATE_VALUE = new RegExp(String.raw`^(?:${DAY}(?:${DATE})(?:(?:t|,?\s)${CLOCK})?|${CLOCK})${ZONE}$`, "i");

function isDateKey(key) {
  // Match whole words so that fields like "candidate" don't leak numeric IDs.
  if (key.length > 256) return false;
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  const last = words.at(-1);
  if (last === "by" || last === "id") return false;
  return last === "at" || last === "on" ||
    words.some(word => /^(ts|when|date|datetime|time|timestamp|epoch|created|updated|modified|deleted|expires|expired|expiry|expiration)$/.test(word));
}

function randomSource(seed) {
  if (seed === undefined || seed === null || seed === "") {
    const batch = new Uint32Array(1024);
    let index = batch.length;
    return () => {
      if (index === batch.length) {
        crypto.getRandomValues(batch);
        index = 0;
      }
      return batch[index++] / 2 ** 32;
    };
  }
  // FNV-1a and xorshift32 for repeatable fixtures within this extension.
  let state = 2166136261;
  for (const char of String(seed)) state = Math.imul(state ^ char.codePointAt(0), 16777619);
  if (!state) state = 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

function memoize(make) {
  const values = new Map();
  return value => {
    if (!values.has(value)) values.set(value, make(value));
    return values.get(value);
  };
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

// Keep temporary regex match lists small for large pasted strings and tokens.
function replaceCharacters(text, replace) {
  const pattern = /[\p{L}\p{N}]/gu;
  const size = 16384;
  if (text.length <= size) return text.replace(pattern, replace);
  const pieces = [];
  for (let start = 0; start < text.length;) {
    let end = start + size;
    if (/[\ud800-\udbff]/.test(text[end - 1])) end++;
    pieces.push(text.slice(start, end).replace(pattern, (c, i) => replace(c, start + i)));
    start = end;
  }
  return pieces.join("");
}

export function anonymize(data, seed, parse) {
  // Scope every mapping to one operation, including any embedded JSON.
  const random = randomSource(seed);
  const pick = choices => choices[Math.floor(random() * choices.length)];
  const generate = (chars, size) => Array.from({ length: size }, () => pick(chars)).join("");
  const dateKey = memoize(isDateKey);
  const firstName = memoize(value => pick(FIRST_NAMES.filter(name => name !== value)));
  const lastName = memoize(value => pick(LAST_NAMES.filter(name => name !== value)));
  const fullName = memoize(() => `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`);
  const domain = memoize(() => generate(LETTERS, 8) + ".example.com");
  const ipv4 = memoize(() => `${pick(IPV4_RANGES)}.${1 + Math.floor(random() * 254)}`);
  const ipv6 = memoize(() => "2001:db8:" + Array.from({ length: 6 }, () => generate(HEX, 4)).join(":"));
  const hex = memoize(value => {
    const fake = replaceCharacters(value, () => pick(HEX));
    return value === value.toUpperCase() ? fake.toUpperCase() : fake;
  });
  const uuid = memoize(value => {
    const fake = value.toLowerCase().replace(/[0-9a-f]/g, (_, i) =>
      i === 14 ? "4" : i === 19 ? pick("89ab") : pick(HEX));
    return value === value.toUpperCase() ? fake.toUpperCase() : fake;
  });

  function scramble(text) {
    return replaceCharacters(text, (char, i) => {
      let chars = LETTERS;
      if (/\p{N}/u.test(char)) {
        const leading = i === 0 || !/[0-9]/.test(text[i - 1]);
        if (leading && char === "0") return "0";
        chars = leading ? "123456789" : DIGITS;
      } else if (char === char.toUpperCase()) {
        chars = LETTERS.toUpperCase();
      }
      let replacement;
      do replacement = pick(chars); while (replacement === char);
      return replacement;
    });
  }

  const mask = memoize(scramble);
  const maskByKey = memoize(key => {
    if (key.length > 256) return mask;
    if (/first_?name|given_?name|forename/i.test(key)) return firstName;
    if (/last_?name|sur_?name|family_?name/i.test(key)) return lastName;
    if (/(?:full|display|contact|owner|person)_?name/i.test(key)) return fullName;
    return mask;
  });
  const number = memoize(source => {
    const end = source.search(/[eE]/);
    const token = end < 0 ? scramble(source) : scramble(source.slice(0, end)) + source.slice(end);
    const value = Number(token);
    return String(value) === token ? value : JSON.rawJSON(token);
  });

  function host(text) {
    const lower = text.toLowerCase();
    return lower.startsWith("www.") ? "www." + domain(lower.slice(4)) : domain(lower);
  }

  function path(text, separator, encoded = false) {
    return text.split(separator).map(part => {
      const segment = encoded ? decode(part) : part;
      const dot = segment.lastIndexOf(".");
      return dot > 0 && /^[a-z0-9]{1,5}$/i.test(segment.slice(dot + 1))
        ? mask(segment.slice(0, dot)) + segment.slice(dot)
        : mask(segment);
    }).join(separator);
  }

  function url(text) {
    const bare = /^www\./i.test(text);
    const parsed = parseUrl(bare ? "https://" + text : text);
    if (!parsed?.hostname) return mask(text);
    const replacement = host(parsed.hostname);
    parsed.hostname = replacement;
    if (parsed.hostname !== replacement) return mask(text);
    parsed.username = mask(decode(parsed.username));
    parsed.password = mask(decode(parsed.password));
    parsed.pathname = path(parsed.pathname, "/", true);
    const params = new URLSearchParams();
    for (const [name, value] of parsed.searchParams) params.append(name, mask(value));
    parsed.search = params.toString();
    parsed.hash = mask(decode(parsed.hash.slice(1)));
    return bare ? parsed.href.slice("https://".length) : parsed.href;
  }

  function string(value, key, depth) {
    const text = value.trim();
    if ((text.length <= 9 && LITERALS.has(text.toLowerCase())) || DATE_VALUE.test(text)) return value;
    if (/^\d+$/.test(text) && dateKey(key)) return value;
    if (text.startsWith("{") || text.startsWith("[")) {
      let embedded;
      try {
        embedded = parse(text);
      } catch {
        return mask(value);
      }
      return JSON.stringify(visit(embedded, key, depth + 1));
    }
    if (/^[a-f0-9]{8,}$/i.test(value) && /\d/.test(value) && /[a-f]/i.test(value)) return hex(value);
    // Avoid allocating millions of URL parameters or path segments for a blob.
    if (value.length > 16384) return mask(value);
    if (/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$/i.test(value)) return url(value);
    const email = /^(mailto:)?([^@\s]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(value);
    if (email) return (email[1] || "") + mask(email[2]) + "@" + host(email[3]);
    if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) return uuid(value);
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) && value.split(".").every(n => Number(n) <= 255)) {
      return ipv4(value);
    }
    if (value.includes(":") && value.length <= 45 && /^[a-f0-9:.]+$/i.test(value) &&
        parseUrl(`http://[${value}]`)) return ipv6(value);
    if (/^(?:[a-z0-9-]+\.)+(?:com|net|org|edu|gov|io|co|ai|app|dev|biz|info|me|us|uk|ca|de|fr|eu|au|in|xyz|cloud|tech)$/i.test(value)) {
      return host(value);
    }
    if (/^[a-z]:\\.+/i.test(value)) return value.slice(0, 3) + path(value.slice(3), "\\");
    if (/^(?:~|\.{1,2})?\/\S/.test(value)) return path(value, "/");
    return maskByKey(key)(value);
  }

  function visit(value, key, depth) {
    if (depth > 256) throw new Error("JSON is too deeply nested to anonymize.");
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "string") return string(value, key, depth);
    if (typeof value === "number" || JSON.isRawJSON(value)) {
      return dateKey(key) ? value : number(typeof value === "number" ? String(value) : value.rawJSON);
    }
    if (Array.isArray(value)) return value.map(item => visit(item, key, depth + 1));
    const result = Object.create(null);
    for (const name of Object.keys(value)) result[name] = visit(value[name], name, depth + 1);
    return result;
  }

  return visit(data, "", 0);
}
