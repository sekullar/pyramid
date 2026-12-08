const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VaultIndex } = require('./index');
const { extractLinks, extractTags, extractHeadings } = require('./links');
const { parse, serialize, norm, titleOf } = require('./note');

const fm = (id, body, tags = []) => `---\nid: ${id}\ncreated: 2026-12-01T10:00:00.000Z\nupdated: 2026-12-02T10:00:00.000Z\ntags: [${tags.join(', ')}]\n---\n${body}`;

function vault(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pyramid-vault-'));
  for (const [rel, raw] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), raw);
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, index: new VaultIndex(() => dir) };
}

test('links: plain, alias, heading, block, embed; nothing inside code', () => {
  const body = 'See [[Plan]] and [[Plan|the plan]], [[Plan#Goals]], [[Plan#^b1]], ![[Diagram]].\n`[[inline]]`\n```\n[[fenced]]\n```\n[[#same note]]';
  const l = extractLinks(body);
  assert.deepEqual(l.map((x) => [x.target, x.anchor, x.alias, x.embed]), [
    ['Plan', '', '', false], ['Plan', '', 'the plan', false], ['Plan', 'Goals', '', false], ['Plan', '^b1', '', false], ['Diagram', '', '', true],
  ]);
});

test('tags: #word and #nested/tag count; headings, numbers, code and links do not', () => {
  const t = extractTags('# Title\nNeed #work and #proje/alt, issue #12, `#code`, [[Note#Heading]]\n```\n#fenced\n```');
  assert.deepEqual(t.sort(), ['proje/alt', 'work']);
});

test('headings keep "C#" intact and report their level', () => {
  const h = extractHeadings('# Learn C#\ntext\n## Next');
  assert.deepEqual(h.map((x) => [x.level, x.text]), [[1, 'Learn C#'], [2, 'Next']]);
});

test('note: front matter round trip keeps unknown keys', () => {
  const raw = '---\nid: a\ncreated: c\nupdated: u\ntags: [x, y]\nfoo: bar\n---\nBody';
  const p = parse(raw);
  assert.deepEqual(p.meta.tags, ['x', 'y']);
  assert.deepEqual(p.extra, { foo: 'bar' });
  assert.equal(serialize(p.meta, p.body, p.extra), raw);
});

test('norm: case, accents and Turkish i/ı do not matter', () => {
  assert.equal(norm('ŞİRKET Isı çğöü'), norm('sirket isi cgou'));
  assert.equal(titleOf('no heading', 'My Note.md'), 'My Note');
});

test('index: notes, titles, folders, hidden folders are skipped', (t) => {
  const { index } = vault(t, {
    'A.md': fm('a', '# Alpha\ntext'),
    'Proje/B.md': fm('b', '# Beta'),
    '.pyramid/history/x.md': fm('x', '# Hidden'),
    'readme.txt': 'not a note',
  });
  assert.deepEqual([...index.notes.keys()].sort(), ['A.md', 'Proje/B.md']);
  assert.equal(index.get('Proje/B.md').folder, 'Proje');
  assert.equal(index.get('A.md').title, 'Alpha');
});

test('resolve: path, file name and title; same folder wins; accents ignored', (t) => {
  const { index } = vault(t, {
    'Plan.md': fm('1', '# Plan'),
    'Work/Plan.md': fm('2', '# Plan'),
    'Fikir.md': fm('3', '# Şirket fikri'),
  });
  assert.equal(index.resolve('Work/Plan').path, 'Work/Plan.md');
  assert.equal(index.resolve('plan', 'Work/x.md').path, 'Work/Plan.md');
  assert.equal(index.resolve('plan', 'x.md').path, 'Plan.md');
  assert.equal(index.resolve('SIRKET FIKRI').path, 'Fikir.md'); // by title
  assert.equal(index.resolve('nothing here'), null);
});

test('backlinks and unlinked mentions', (t) => {
  const { index } = vault(t, {
    'Phoneix.md': fm('p', '# Phoneix\nPhone link app'),
    'Gün.md': fm('g', '# Gün\nBugün [[Phoneix]] ile uğraştım.'),
    'Fikir.md': fm('f', '# Fikir\nPhoneix hakkında düşünüyorum, ama bağlamadım.'),
    'Alakasız.md': fm('x', '# X\nnothing'),
  });
  assert.deepEqual(index.backlinks('Phoneix.md').map((b) => b.path), ['Gün.md']);
  assert.match(index.backlinks('Phoneix.md')[0].contexts[0], /ile uğraştım/);
  assert.deepEqual(index.unlinkedMentions('Phoneix.md').map((b) => b.path), ['Fikir.md']);
});

test('search: all words, Turkish-insensitive, title beats body, tag and folder filters', (t) => {
  const { index } = vault(t, {
    'Toplantı.md': fm('1', '# Toplantı notları\nŞirket bütçesi konuşuldu', ['iş']),
    'Alışveriş.md': fm('2', '# Alışveriş\nsüt ekmek, şirket yok'),
    'Proje/Bütçe.md': fm('3', '# Bütçe\nAylık sirket gideri', ['iş']),
  });
  const r = index.search('sirket butcesi');
  assert.deepEqual(r.map((x) => x.path), ['Toplantı.md']);
  const two = index.search('şirket');
  assert.equal(two.length, 3);
  assert.deepEqual(index.search('şirket', { tag: 'iş' }).map((x) => x.path).sort(), ['Proje/Bütçe.md', 'Toplantı.md']);
  assert.deepEqual(index.search('şirket', { folder: 'Proje' }).map((x) => x.path), ['Proje/Bütçe.md']);
  assert.match(two[0].snippet, /irket/i);
  assert.deepEqual(index.search('   '), []);
});

test('tags list counts front matter and inline tags together', (t) => {
  const { index } = vault(t, { 'a.md': fm('a', '# A\n#work', ['work', 'x']), 'b.md': fm('b', '# B', ['work']) });
  assert.deepEqual(index.tags(), [{ tag: 'work', count: 2 }, { tag: 'x', count: 1 }]);
});

test('refresh picks up changes and removals', (t) => {
  const { dir, index } = vault(t, { 'a.md': fm('a', '# A') });
  fs.writeFileSync(path.join(dir, 'b.md'), fm('b', '# B [[A]]'));
  index.refresh();
  assert.equal(index.notes.size, 2);
  assert.equal(index.backlinks('a.md').length, 1);
  fs.rmSync(path.join(dir, 'a.md'));
  index.refresh();
  assert.equal(index.notes.size, 1);
});
