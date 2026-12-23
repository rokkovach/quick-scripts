import { anonymize } from "./anonymizer.js";

const USER_COLUMNS = ["id", "email", "firstName", "lastName"];
const USER_FIELDS = [...USER_COLUMNS, "userRoles"];
const ROLE_PREFIX = "userRoles_";
const MAX_CELLS = 2_000_000;

// Skip whole strings, including quoted delimiters and escaped backslashes.
function stringEnd(text, start) {
  let end = start;
  while ((end = text.indexOf('"', end + 1)) !== -1) {
    let slashes = 0;
    while (text[end - 1 - slashes] === "\\") slashes++;
    if (slashes % 2 === 0) return end;
  }
  return text.length; // JSON.parse reports an unterminated string.
}

// Bound expansion before pretty printing. A tiny, deeply nested array can
// otherwise produce hundreds of megabytes of indentation. JSON.parse handles
// validation. Only pay its reviver cost when numbers may need their source text.
function parse(text, indent = 0) {
  let depth = 0;
  let indentUnits = 0;
  let preserveNumbers = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i = stringEnd(text, i);
    } else if (c === "{" || c === "[") {
      if (++depth > 256) throw new Error("JSON exceeds 256 levels of nesting.");
      indentUnits += depth;
    } else if (c === "}" || c === "]") {
      indentUnits += --depth;
    } else if (c === ",") {
      indentUnits += depth;
    } else if (!preserveNumbers && c >= "0" && c <= "9") {
      const start = i;
      while (text[i + 1] >= "0" && text[i + 1] <= "9") i++;
      // Ordinary decimals round-trip directly. Only a token that would change
      // (e.g. 1.00, -0, an oversized ID) requires a source-aware reviver.
      if (i - start >= 15 || ".eE".includes(text[i + 1]) || (c === "0" && text[start - 1] === "-")) {
        while (i + 1 < text.length && "0123456789.eE+-".includes(text[i + 1])) i++;
        const token = text.slice(text[start - 1] === "-" ? start - 1 : start, i + 1);
        preserveNumbers = String(Number(token)) !== token;
      }
    }
  }
  if (indentUnits * (indent === "\t" ? 1 : indent) > 32 * 1024 * 1024) {
    throw new Error("Too much indentation. Minify the JSON or split it into smaller parts.");
  }
  try {
    return JSON.parse(text, preserveNumbers ? keepNumber : undefined);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Engine messages can quote private input. Only extract numeric coordinates.
    const where = error.message.match(/line \d+ column \d+(?=\)$)|position \d+$/)?.[0];
    throw new Error(`Invalid JSON${where ? " at " + where : ""}. Check quotes, commas and brackets.`);
  }
}

function keepNumber(key, value, context) {
  return typeof value === "number" && String(value) !== context.source
    ? JSON.rawJSON(context.source) : value;
}

// Map.toString() omits string delimiters and type information. Treat only
// canonical JSON literals as scalars. Double quotes explicitly request a string.
const MAP_LITERAL = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;

function hashMapToJSON(text, indent) {
  const unit = indent === "\t" ? indent : " ".repeat(indent);
  let pos = 0;
  const chunks = [];
  const parts = [];
  let size = 0;

  // Emit incrementally to keep key order and numeric spelling without building
  // a second object tree. The worker also enforces the final UTF-8 byte limit.
  function write(part) {
    size += part.length;
    if (size > 32 * 1024 * 1024) throw new Error("Result exceeds 32 MiB. Try a smaller input.");
    parts.push(part);
    if (parts.length >= 4096) {
      chunks.push(parts.join(""));
      parts.length = 0;
    }
  }

  function fail(reason) {
    throw new Error("Invalid HashMap at character " + (pos + 1) + ". " + reason);
  }

  function skipSpace() {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  }

  function quoted() {
    const end = stringEnd(text, pos);
    if (end === text.length) fail("Missing closing double quote.");
    const raw = text.slice(pos, end + 1);
    pos = end + 1;
    try { return JSON.parse(raw); }
    catch { fail("Check the escapes inside the quoted string."); }
  }

  function bare(key) {
    const start = pos;
    while (pos < text.length && !",{}[]".includes(text[pos]) && !(key && text[pos] === "=")) pos++;
    return text.slice(start, pos).trimEnd();
  }

  function container(depth, pad) {
    if (depth > 256) fail("Input exceeds 256 levels of nesting.");
    const open = text[pos++];
    const close = open === "{" ? "}" : "]";
    const keys = open === "{" ? new Set() : null;
    const inner = pad + unit;
    write(open);
    skipSpace();
    if (text[pos] !== close) {
      while (true) {
        write("\n" + inner);
        if (keys) {
          const quotedKey = text[pos] === '"';
          const key = quotedKey ? quoted() : bare(true);
          skipSpace();
          if ((!quotedKey && !key) || text[pos] !== "=") {
            fail("Expected key=value. Put text containing commas in double quotes.");
          }
          if (keys.has(key)) fail("Duplicate key in the same map.");
          keys.add(key);
          write(JSON.stringify(key) + ": ");
          pos++;
          skipSpace();
        }
        if (text[pos] === "{" || text[pos] === "[") {
          container(depth + 1, inner);
        } else if (text[pos] === '"') {
          write(JSON.stringify(quoted()));
        } else {
          const token = bare(false);
          if (!keys && !token) fail('Expected a list item. Use "" for an empty string.');
          write(MAP_LITERAL.test(token) ? token : JSON.stringify(token));
        }
        skipSpace();
        if (text[pos] === close) break;
        if (text[pos] !== ",") fail("Expected a comma or " + close + ".");
        write(",");
        pos++;
        skipSpace();
      }
      write("\n" + pad);
    }
    pos++;
    write(close);
  }

  skipSpace();
  if (text[pos] !== "{") fail("Start with a Java map such as {name=Ada, id=1}.");
  container(1, "");
  skipSpace();
  if (pos !== text.length) fail("Unexpected text after the map.");
  chunks.push(parts.join(""));
  return chunks.join("");
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !JSON.isRawJSON(value);
}

function records(value, path = "JSON") {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error(`Expected ${path} to be an array of objects.`);
  }
  return value;
}

function users(data) {
  if (!isRecord(data) || !Array.isArray(data.result)) {
    throw new Error('Expected a JSON object with a "result" array.');
  }
  return records(data.result, "result");
}

function userFields(data) {
  return users(data).map(user => {
    const result = {};
    for (const key of USER_FIELDS) {
      if (Object.hasOwn(user, key)) result[key] = user[key];
    }
    return result;
  });
}

function csvCell(value) {
  if (value == null) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  let text = typeof value === "string" ? value : JSON.stringify(value);
  // Protect both headers and string values from spreadsheet formula execution.
  // Real JSON numbers, including negative numbers, stay numeric.
  if (typeof value === "string" && /^(?:[\t\r\n]|[\s\x00-\x1f]*[=+@＝＋－＠-])/.test(text)) {
    text = "'" + text;
  }
  return /[",;\r\n\t]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function own(row, key) {
  return row != null && Object.hasOwn(row, key) ? row[key] : undefined;
}

function writeCsv(rows, columns, read = own) {
  if (!columns.length) throw new Error("No CSV columns found. Include an object with fields.");
  if (rows.length * columns.length > MAX_CELLS) {
    throw new Error("CSV exceeds 2 million cells. Reduce the number of records or columns.");
  }
  // Reuse a single row buffer. One-column empty rows need explicit quotes.
  const cells = columns.map(csvCell);
  const lines = [cells.join(",") || '""'];
  for (const row of rows) {
    for (let i = 0; i < columns.length; i++) {
      cells[i] = csvCell(read(row, columns[i]));
    }
    lines.push(cells.join(",") || '""');
  }
  return lines.join("\r\n") + "\r\n";
}

function csv(data) {
  let rows;
  if (Array.isArray(data)) rows = records(data);
  else if (isRecord(data)) rows = Array.isArray(data.result) ? users(data) : [data];
  else throw new Error("Expected a JSON object or an array of objects.");

  const columns = new Set();
  for (const row of rows) {
    for (const key of Object.keys(row)) columns.add(key);
  }
  return writeCsv(rows, [...columns]);
}

function rolesCsv(data) {
  const rows = users(data);
  const groups = new Set();
  for (const [index, row] of rows.entries()) {
    if (row.userRoles == null) continue;
    if (!isRecord(row.userRoles)) {
      throw new Error(`Expected result[${index}].userRoles to be an object.`);
    }
    for (const [group, roles] of Object.entries(row.userRoles)) {
      if (!Array.isArray(roles) || !roles.every(role => typeof role === "string")) {
        throw new Error(`Expected each group in result[${index}].userRoles to be an array of strings.`);
      }
      groups.add(ROLE_PREFIX + group);
    }
  }
  return writeCsv(rows, [...USER_COLUMNS, ...[...groups].sort()], (row, column) => {
    if (!column.startsWith(ROLE_PREFIX)) return row[column];
    return own(row.userRoles, column.slice(ROLE_PREFIX.length))?.join("; ");
  });
}

export function transform(text, mode, seed, indent = 2) {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error(mode === "hashmap" ? "Paste a Java HashMap or open a text file." : "Paste JSON or open a JSON file.");
  }
  if (indent !== 2 && indent !== 4 && indent !== "\t") {
    throw new Error("Choose two spaces, four spaces or a tab for indentation.");
  }
  if (mode === "hashmap") return hashMapToJSON(text, indent);
  const pretty = ["format", "anonymize", "user-fields", "names"].includes(mode);
  const data = parse(text.replace(/^\uFEFF/, ""), pretty ? indent : 0);
  switch (mode) {
    case "format": return JSON.stringify(data, null, indent);
    case "minify": return JSON.stringify(data);
    case "csv": return csv(data);
    case "user-roles-csv": return rolesCsv(data);
    case "user-fields": return JSON.stringify({ result: userFields(data) }, null, indent);
    case "names": {
      const names = [];
      for (const item of records(data)) if (Object.hasOwn(item, "name")) names.push(item.name);
      return JSON.stringify({ names }, null, indent);
    }
    case "anonymize": return JSON.stringify(anonymize(data, seed, parse), null, indent);
    default: throw new Error("Choose a JSON processor.");
  }
}
