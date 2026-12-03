/** Strings that are not an id, built around a valid one. None may reach a path or a request body. */
export const badIds = (UUID: string): [name: string, id: string][] => [
  ['empty', ''],
  ['a dot', '.'],
  ['two dots', '..'],
  ['an encoded dot segment', '%2e%2e'],
  ['a nested path', 'a/b'],
  ['a query', 'x?y=1'],
  ['a word', 'abc'],
  ['a number', '482'],
  ['a UUID with a trailing slash', `${UUID}/`],
  ['a UUID with a trailing newline', `${UUID}\n`],
  ['a UUID after a newline', `x\n${UUID}`],
  ['a UUID with an encoded newline', `${UUID}%0a`],
  ['a UUID with a further segment', `${UUID}/runs`],
  ['a UUID behind a traversal', `../${UUID}`],
  ['a UUID with a query', `${UUID}?x=1`],
  ['a UUID with a fragment', `${UUID}#x`],
  ['a UUID with a leading space', ` ${UUID}`],
  ['a UUID with a trailing space', `${UUID} `],
  ['a UUID in braces', `{${UUID}}`],
  ['a UUID without hyphens', UUID.replaceAll('-', '')],
  ['a UUID one digit short', UUID.slice(0, -1)],
  ['a UUID one digit long', `${UUID}0`],
  ['a UUID with a non-hex digit', `g${UUID.slice(1)}`],
];

/** Ids that must be accepted: either case, and no RFC version bits. */
export const GOOD_IDS = [
  '0f3a9c2e-7b1d-4e5f-9a8b-1c2d3e4f5a6b',
  '0F3A9C2E-7B1D-4E5F-9A8B-1C2D3E4F5A6B',
  '11111111-1111-1111-1111-111111111111',
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
];
