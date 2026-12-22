import { test } from "node:test";
import assert from "node:assert/strict";
import { transform } from "../extension/processors.js";

test("format and minify preserve strings, nested content and exact numeric tokens", () => {
  const json = '{"id":9007199254740993,"rate":0.12999999999999999,"large":1e400,"neg":-0}';
  assert.equal(transform(transform("\uFEFF" + json, "format"), "minify"), json);
  assert.equal(transform('{"a":1}', "format"), '{\n  "a": 1\n}');
  assert.equal(transform(" null \n", "minify"), "null");
  const escaped = JSON.stringify({ text: '"\\' + "[".repeat(500) });
  assert.equal(transform(escaped, "minify"), escaped);
  assert.equal(transform('{"result":[{"id":9007199254740993}]}', "csv"), "id\r\n9007199254740993\r\n");
});

test("escaped quotes and backslashes keep structural characters inside strings", () => {
  for (const count of [1, 2, 3, 4, 17]) {
    const text = JSON.stringify({ message: "\\".repeat(count) + '"' + "[".repeat(300) + "\\".repeat(count) });
    assert.equal(transform(text, "minify"), text);
  }
  assert.throws(() => transform('{"message":"unfinished\\"}', "format"), /Invalid JSON/);
});

test("a later lossless number cannot hide a token that needs source preservation", () => {
  const normal = "[1.5,-0.75,1e-7,1e+21,9007199254740992]";
  assert.equal(transform(normal, "minify"), normal);
  for (const token of ["-0", "1.00", "1.2e+05", "1e400", "-9007199254740993", "-0.20000000000000001"]) {
    const text = "[" + normal + "," + token + ",0.75]";
    assert.equal(transform(text, "minify"), text);
  }
});

test("indentation choices apply only to pretty JSON output", () => {
  for (const [mode, text] of [
    ["format", '{"a":[1]}'],
    ["anonymize", '{"a":[1]}'],
    ["names", '[{"name":"Ada"}]'],
    ["user-fields", '{"result":[{"id":1}]}'],
  ]) {
    const standard = transform(text, mode, "seed");
    for (const indent of [2, 4, "\t"]) {
      assert.equal(transform(text, mode, "seed", indent), JSON.stringify(JSON.parse(standard), null, indent));
    }
  }
  for (const mode of ["minify", "csv", "user-roles-csv"]) {
    const text = '{"result":[{"id":1}]}';
    assert.equal(transform(text, mode, "", "\t"), transform(text, mode));
  }
  for (const bad of [0, 3, "2", "\n", null]) {
    assert.throws(() => transform("{}", "format", "", bad), /indentation/);
  }
  const wide = "[".repeat(100) + "0,".repeat(90_000) + "0" + "]".repeat(100);
  assert.throws(() => transform(wide, "format", "", 4), /indentation/);
});

test("validation errors give useful feedback without repeating the input", () => {
  assert.throws(() => transform("   ", "format"), /Paste JSON/);
  assert.throws(() => transform('{"key":', "format"), /Invalid JSON/);
  assert.throws(() => transform("secret text", "csv"), error => {
    return /Invalid JSON/.test(error.message) && !error.message.includes("secret");
  });
  assert.throws(() => transform("{}", "other"), /processor/);
  assert.throws(() => transform("1", "csv"), /JSON object/);
  assert.throws(() => transform("[null]", "csv"), /array of objects/);
  assert.throws(() => transform("[9007199254740993]", "csv"), /array of objects/);
  assert.throws(() => transform('{"result":[[]]}', "csv"), /array of objects/);
  assert.throws(() => transform("[]", "csv"), /No CSV columns/);
  assert.throws(() => transform("{}", "names"), /array of objects/);
  assert.throws(() => transform("[]", "user-fields"), /result/);
});

test("CSV unions keys in first-seen order and quotes nested JSON, commas and newlines", () => {
  const rows = [
    { id: 1, name: 'Ä, "B"\nC', meta: { admin: true }, empty: null },
    { id: 2, extra: [1, 2] },
  ];
  const csv = 'id,name,meta,empty,extra\r\n1,"Ä, ""B""\nC","{""admin"":true}",,\r\n2,,,,"[1,2]"\r\n';
  assert.equal(transform(JSON.stringify(rows), "csv"), csv);
  assert.equal(transform(JSON.stringify({ result: rows }), "csv"), csv);
  assert.equal(transform('{"a":true,"b":42}', "csv"), "a,b\r\ntrue,42\r\n");
  assert.equal(transform('[{"a":null},{}]', "csv"), 'a\r\n""\r\n""\r\n');
});

test("CSV guards formula-like headers and string values, while retaining negative numbers", () => {
  const rows = [{ "=sum": "   +1", text: "-1", number: -1, a: "\t@x", b: "＝1" }];
  assert.equal(transform(JSON.stringify(rows), "csv"),
    "'=sum,text,number,a,b\r\n'   +1,'-1,-1,\"'\t@x\",'＝1\r\n");
});

test("special property names never pick up inherited values", () => {
  const rows = '[{"__proto__":1,"constructor":2,"toString":3},{}]';
  assert.equal(transform(rows, "csv"), "__proto__,constructor,toString\r\n1,2,3\r\n,,\r\n");
  assert.equal(transform(rows, "minify"), rows);
  const roles = '{"result":[{"userRoles":{"__proto__":["tester"]}},{"userRoles":{}}]}';
  assert.equal(transform(roles, "user-roles-csv"),
    "id,email,firstName,lastName,userRoles___proto__\r\n,,,,tester\r\n,,,,\r\n");
});

test("names skips missing fields but retains nulls and duplicates", () => {
  const text = '[{"name":"Ada"},{},{"name":null},{"name":"Ada"}]';
  assert.deepEqual(JSON.parse(transform(text, "names")), { names: ["Ada", null, "Ada"] });
});

test("user-fields keeps only recognized fields and roles CSV sorts and flattens groups", () => {
  const user = { id: "1", email: "a@example.com", firstName: "Ada", lastName: "L",
    userRoles: { core: ["admin"], billing: ["viewer", "editor"] } };
  const second = { id: 2, userRoles: null };
  const input = JSON.stringify({ result: [{ ...user, token: "drop" }, second], count: 2 });
  assert.deepEqual(JSON.parse(transform(input, "user-fields")), { result: [user, second] });
  assert.equal(transform(input, "user-roles-csv"),
    'id,email,firstName,lastName,userRoles_billing,userRoles_core\r\n' +
    '1,a@example.com,Ada,L,"viewer; editor",admin\r\n2,,,,,\r\n');
  assert.throws(() => transform('{"result":[{"userRoles":[]}]}', "user-roles-csv"), /result\[0\]/);
  assert.throws(() => transform('{"result":[{"userRoles":{"group":[42]}}]}', "user-roles-csv"),
    /array of strings/);
});

test("rejects excessive nesting, indentation and sparse CSV expansion", () => {
  const nested = "[".repeat(257) + "0" + "]".repeat(257);
  assert.throws(() => transform(nested, "format"), /nesting/);
  const wide = "[".repeat(200) + "0,".repeat(90_000) + "0" + "]".repeat(200);
  assert.throws(() => transform(wide, "format"), /indentation/);
  assert.equal(transform(wide, "minify"), wide);
  const sparse = JSON.stringify(Array.from({ length: 1500 }, (_, i) => ({ [i]: 1 })));
  assert.throws(() => transform(sparse, "csv"), /2 million cells/);
});

test("anonymization is reproducible with a seed and consistent within each run", () => {
  const id = "550e8400-e29b-41d4-a716-446655440000";
  const sample = {
    id, sameId: id, email: "alice@corp.example", ip: "10.20.30.40",
    website: "https://portal.corp.example/users/42?tab=profile",
    createdAt: "2026-10-21T14:30:00Z", updated_at: 1760000000000,
    firstName: "Alice", lastName: "Smith", active: true, notes: null,
    count: 1234, candidate: 987654321, createdBy: 12345678,
    embedded: JSON.stringify({ id, email: "alice@corp.example" }),
  };
  const text = JSON.stringify(sample);
  const output = transform(text, "anonymize", "42");
  assert.equal(output, transform(text, "anonymize", "42"));
  assert.notEqual(output, transform(text, "anonymize", "43"));
  const fake = JSON.parse(output);
  assert.equal(fake.id, fake.sameId);
  assert.notEqual(fake.id, id);
  assert.match(fake.id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
  assert.match(fake.email, /\.example\.com$/);
  assert.doesNotMatch(output, /alice|corp\.example/i);
  assert.match(fake.website, /^https:\/\/[^/]+\.example\.com\//);
  assert.match(fake.ip, /^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
  assert.equal(fake.createdAt, sample.createdAt);
  assert.equal(fake.updated_at, sample.updated_at);
  assert.equal(fake.active, true);
  assert.equal(fake.notes, null);
  assert.equal(typeof fake.count, "number");
  assert.match(String(fake.count), /^\d{4}$/);
  assert.notEqual(fake.candidate, sample.candidate);
  assert.notEqual(fake.createdBy, sample.createdBy);
  assert.deepEqual(JSON.parse(fake.embedded), { id: fake.id, email: fake.email });
});

test("anonymization retains JSON keys, including __proto__, and masks oversized integers", () => {
  const text = '{"__proto__":"private","id":12345678901234567890123,"updatedAt":12345678901234567890123}';
  const output = transform(text, "anonymize", "0");
  assert.match(output, /"id": \d{23},/);
  assert.doesNotMatch(output, /"id": 12345678901234567890123/);
  assert.match(output, /"updatedAt": 12345678901234567890123/);
  assert.ok(Object.hasOwn(JSON.parse(output), "__proto__"));
  assert.doesNotMatch(output, /private/);
});

test("unseeded masking covers URL components, paths, IPv6 and invalid embedded JSON", () => {
  const sample = {
    website: "https://admin:pass@example.com/private?id=1234#target",
    domain: "example.com",
    path: "/var/customers/private.csv",
    win: "C:\\Users\\Alice\\private.csv",
    ipv6: "fe80::1",
    code: "deadbeef1234",
    malformed: "{private input!",
  };
  const fake = JSON.parse(transform(JSON.stringify(sample), "anonymize"));
  const link = new URL(fake.website);
  assert.equal(link.hostname, fake.domain);
  assert.match(fake.domain, /^[a-z]+\.example\.com$/);
  assert.notEqual(link.username, "admin");
  assert.notEqual(link.password, "pass");
  assert.notEqual(link.pathname, "/private");
  assert.notEqual(link.hash, "#target");
  assert.match(link.search, /^\?id=\d{4}$/);
  assert.notEqual(link.searchParams.get("id"), "1234");
  assert.match(fake.path, /^\/[a-z]+\/[a-z]+\/[a-z]+\.csv$/);
  assert.match(fake.win, /^C:\\[A-Za-z]+\\[A-Za-z]+\\[a-z]+\.csv$/);
  assert.match(fake.ipv6, /^2001:db8(:[a-f0-9]{4}){6}$/);
  assert.match(fake.code, /^[a-f0-9]{12}$/);
  assert.doesNotMatch(fake.path + fake.win + fake.malformed, /private/);
});
