import { anonymize } from "./anonymizer.js";

const USER_COLUMNS = ["id", "email", "firstName", "lastName"];
const USER_FIELDS = [...USER_COLUMNS, "userRoles"];
const ROLE_PREFIX = "userRoles_";
const MAX_CELLS = 2_000_000;

// Bound expansion before pretty printing. A tiny, deeply nested array can
// otherwise produce hundreds of megabytes of indentation. JSON.parse handles
// validation. Only pay its reviver cost when numbers may need their source text.
function parse(text, pretty = false) {
  let quoted = false;
  let depth = 0;
  let spaces = 0;
  let preserveNumbers = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true;
    } else if (c === "{" || c === "[") {
      if (++depth > 256) throw new Error("JSON exceeds 256 levels of nesting.");
      spaces += 2 * depth;
    } else if (c === "}" || c === "]") {
      spaces += 2 * --depth;
    } else if (c === ",") {
      spaces += 2 * depth;
    } else if (!preserveNumbers && c >= "0" && c <= "9") {
      const start = i;
      while (text[i + 1] >= "0" && text[i + 1] <= "9") i++;
      preserveNumbers = i - start >= 15 || ".eE".includes(text[i + 1])
        || (c === "0" && text[start - 1] === "-");
    }
  }
  if (pretty && spaces > 32 * 1024 * 1024) {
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
  const lines = [columns.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(columns.map(column => csvCell(read(row, column))).join(","));
  }
  if (columns.length === 1) {
    for (let i = 0; i < lines.length; i++) if (!lines[i]) lines[i] = '""';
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

export function transform(text, mode, seed) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Paste JSON or open a JSON file.");
  const pretty = ["format", "anonymize", "user-fields", "names"].includes(mode);
  const data = parse(text.replace(/^\uFEFF/, ""), pretty);
  switch (mode) {
    case "format": return JSON.stringify(data, null, 2);
    case "minify": return JSON.stringify(data);
    case "csv": return csv(data);
    case "user-roles-csv": return rolesCsv(data);
    case "user-fields": return JSON.stringify({ result: userFields(data) }, null, 2);
    case "names": {
      const names = [];
      for (const item of records(data)) if (Object.hasOwn(item, "name")) names.push(item.name);
      return JSON.stringify({ names }, null, 2);
    }
    case "anonymize": return JSON.stringify(anonymize(data, seed, parse), null, 2);
    default: throw new Error("Choose a JSON processor.");
  }
}
