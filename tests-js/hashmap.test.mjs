import { test } from "node:test";
import assert from "node:assert/strict";
import { transform } from "../extension/processors.js";

const convert = (text, indent) => transform(text, "hashmap", "", indent);

test("HashMap converts nested records and lists using the selected indentation", () => {
  const text = "{users=[{id=1, name=Mae O'Neill, roles=[team lead, owner]}, " +
    "{id=2, name=Tom, roles=[]}], meta={active=true, deleted=false, next=null}}";
  const expected = {
    users: [{ id: 1, name: "Mae O'Neill", roles: ["team lead", "owner"] },
      { id: 2, name: "Tom", roles: [] }],
    meta: { active: true, deleted: false, next: null },
  };
  for (const indent of [2, 4, "\t"]) {
    assert.equal(convert(text, indent), JSON.stringify(expected, null, indent));
  }
});

test("HashMap distinguishes empty strings, empty containers and null", () => {
  assert.equal(convert("{}"), "{}");
  assert.deepEqual(JSON.parse(convert("{first=, empty={}, list=[], nil=null, last=}")),
    { first: "", empty: {}, list: [], nil: null, last: "" });
});

test("HashMap preserves numeric tokens exactly and keeps leading zeros in strings", () => {
  const text = "{id=9223372036854775807, price=19.00, rate=-0.1234567890123456789, code=00042}";
  assert.equal(convert(text), `{
  "id": 9223372036854775807,
  "price": 19.00,
  "rate": -0.1234567890123456789,
  "code": "00042"
}`);
});

test("HashMap reads escaped JSON strings and leaves equals signs in URLs intact", () => {
  const text = String.raw`{"a,\"b\"=c"="line\n[one, two] = {x} \\", url=https://example.com/?a=1&b=2, flags=["true", "42", "null"]}`;
  assert.deepEqual(JSON.parse(convert(text)), {
    'a,"b"=c': "line\n[one, two] = {x} \\",
    url: "https://example.com/?a=1&b=2",
    flags: ["true", "42", "null"],
  });
});

test("HashMap treats prototype names as ordinary data", () => {
  const data = JSON.parse(convert("{__proto__={mapMarker=true}, constructor=2, toString=3}"));
  assert.deepEqual(data, { ["__proto__"]: { mapMarker: true }, constructor: 2, toString: 3 });
  assert.equal(Object.hasOwn(Object.prototype, "mapMarker"), false);
});

test("HashMap rejects malformed pairs, unmatched delimiters and duplicate keys", () => {
  for (const input of [
    "{missing}", "{=value}", "{a=1, missing}", "{a=1,, b=2}", "{a=1,}",
    "{a=1", "{a=[1, 2}", "{a={b=1]}", "{a=1} extra", '{a="unterminated}',
    "{a=1, a=2}", '{nested={a=1, "a"=2}}',
  ]) {
    assert.throws(() => convert(input), Error, input);
  }
});

test("HashMap errors do not echo private keys, values or malformed quoted text", () => {
  for (const input of [
    "{privateMarker=1, privateMarker=2}",
    "{user=privateMarker, privateMarker}",
    String.raw`{user="privateMarker\q"}`,
  ]) {
    assert.throws(() => convert(input), error =>
      error instanceof Error && !!error.message && !error.message.includes("privateMarker"));
  }
});

test("HashMap counts maps and lists together at the 256-level nesting limit", () => {
  const nested = n => "{items=" + "[".repeat(n) + "1" + "]".repeat(n) + "}";
  assert.equal(JSON.parse(convert(nested(255))).items.flat(Infinity)[0], 1);
  assert.throws(() => convert(nested(256)), Error);
});

test("HashMap keeps source order, Unicode and literal text across output chunks", () => {
  const repeated = Array.from({ length: 5000 }, (_, i) => "Ångström " + i);
  const text = "\uFEFF{\n 10=first, 2=second, symbols=🌙, names=[" + repeated.join(", ") + "]\n}";
  const output = convert(text);
  assert.ok(output.indexOf('"10"') < output.indexOf('"2"'));
  assert.deepEqual(JSON.parse(output), { 10: "first", 2: "second", symbols: "🌙", names: repeated });
  assert.throws(() => transform("{id=1}", "format"), /Invalid JSON/);
  for (const invalid of ["", "not a map", "[{a=1}]", "{items=[1,,2]}", "{items=[1,]}"]) {
    assert.throws(() => convert(invalid), /HashMap/);
  }
});

test("HashMap stops oversized indentation before returning the result", () => {
  const wide = "{rows=" + "[".repeat(200) + "0,".repeat(45000) + "0" + "]".repeat(200) + "}";
  assert.throws(() => convert(wide, 4), /32 MiB/);
});
