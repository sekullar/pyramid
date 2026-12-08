const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VaultIndex } = require('./index');
const { VaultOps } = require('./ops');
const { parse } = require('./note');

const fm = (id, body, tags = [], extra = '') => `---\nid: ${id}\ncreated: 2026-12-01T10:00:00.000Z\nupdated: 2026-12-02T10:00:00.000Z\ntags: [${tags.join(', ')}]\n${extra}---\n${body}`;

function setup(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pyramid-ops-'));
  for (const [rel, raw] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), raw);
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const index = new VaultIndex(() => dir);
  const ops = new VaultOps(index, { actor: 'test', now: () => new Date(2026, 11, 8, 14, 5) });
  return { dir, index, ops };
}

test('create: front matter, heading, unique name, safe folder', (t) => {
  const { dir, ops, index } = setup(t);
  const a = ops.create({ title: 'Fikir: yeni', content: 'metin', tags: ['#x'] });
  const b = ops.create({ title: 'Fikir: yeni' });
  assert.equal(a.path, 'Fikir yeni.md');
  assert.equal(b.path, 'Fikir yeni 2.md');
  const p = parse(fs.readFileSync(path.join(dir, a.path), 'utf8'));
  assert.equal(p.meta.id, a.id);
  assert.deepEqual(p.meta.tags, ['x']);
  assert.match(p.body, /^# Fikir: yeni\n\nmetin/);
  assert.equal(index.get(a.path).title, 'Fikir: yeni');
  assert.throws(() => ops.create({ title: '  ' }), /title/);
});

test('path escape is refused', (t) => {
  const { dir, ops } = setup(t, { 'a.md': fm('a', '# A') });
  const r = ops.create({ title: 'x', folder: '../../out/.hidden' });
  assert.ok(fs.existsSync(path.join(dir, r.path)), 'note stays inside the notes folder');
  assert.ok(!r.path.split('/').some((p) => p.startsWith('.')));
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), 'out')));
});

test('append: end of note, keeps id/created/unknown keys, snapshot + log written', (t) => {
  const { dir, ops } = setup(t, { 'a.md': fm('a1', '# A\n\ntext\n', ['k'], 'foo: bar\n') });
  ops.append('a', 'yeni satır');
  const p = parse(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'));
  assert.equal(p.meta.id, 'a1');
  assert.equal(p.meta.created, '2026-12-01T10:00:00.000Z');
  assert.deepEqual(p.meta.tags, ['k']);
  assert.deepEqual(p.extra, { foo: 'bar' });
  assert.match(p.body, /text\n\nyeni satır\n$/);
  const hist = fs.readdirSync(path.join(dir, '.pyramid', 'history', 'a1'));
  assert.equal(hist.length, 1);
  assert.match(fs.readFileSync(path.join(dir, '.pyramid', 'history', 'a1', hist[0]), 'utf8'), /text\n$/);
  const log = fs.readFileSync(path.join(dir, '.pyramid', 'agent-log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(log[0].op, 'append');
  assert.equal(log[0].actor, 'test');
});

test('append under heading: inserts before next heading; creates heading when missing', (t) => {
  const { dir, ops } = setup(t, { 'a.md': fm('a', '# A\n\n## Yapılacak\n- bir\n\n## Bitti\n- x\n') });
  ops.append('a', '- iki', { heading: 'yapilacak' });
  ops.append('a', '- not', { heading: 'Yeni bölüm' });
  const body = parse(fs.readFileSync(path.join(dir, 'a.md'), 'utf8')).body;
  assert.match(body, /## Yapılacak\n- bir\n\n- iki\n\n## Bitti/);
  assert.match(body, /## Yeni bölüm\n\n- not\n$/);
});

test('edit: unique replace, ambiguity and missing text are errors', (t) => {
  const { dir, ops } = setup(t, { 'a.md': fm('a', '# A\nelma armut elma\n') });
  assert.throws(() => ops.edit('a', 'elma', 'muz'), /2 times/);
  assert.throws(() => ops.edit('a', 'kiraz', 'muz'), /not found/);
  assert.throws(() => ops.edit('a', 'id: a', 'id: z'), /not found/);
  assert.equal(ops.edit('a', 'armut', 'muz').replaced, 1);
  assert.equal(ops.edit('a', 'elma', 'kiraz', { all: true }).replaced, 2);
  assert.match(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), /kiraz muz kiraz/);
});

test('edit keeps CRLF notes CRLF', (t) => {
  const { dir, ops } = setup(t, { 'a.md': fm('a', '# A\r\nbir\r\niki\r\n') });
  ops.edit('a', 'bir\niki', 'x\ny');
  assert.match(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), /# A\r\nx\r\ny\r\n/);
});

test('setTags', (t) => {
  const { dir, ops } = setup(t, { 'a.md': fm('a', '# A', ['eski']) });
  ops.setTags('a', ['#yeni', 'yeni', 'b']);
  assert.deepEqual(parse(fs.readFileSync(path.join(dir, 'a.md'), 'utf8')).meta.tags, ['yeni', 'b']);
});

test('rename: file, heading and every link follow; alias and anchor kept', (t) => {
  const { dir, ops, index } = setup(t, {
    'Eski.md': fm('e', '# Eski\nself [[Eski]]'),
    'B.md': fm('b', '# B\n[[Eski]] ve [[eski|şu]] ve [[Eski#Başlık]] ve ![[Eski]]\n`[[Eski]]`'),
    'Alt/C.md': fm('c', '# C\n[[Eski]]'),
    'D.md': fm('d', '# D\n[[Başka]]'),
  });
  const r = ops.rename('Eski', 'Yeni Ad');
  assert.equal(r.to, 'Yeni Ad.md');
  assert.ok(!fs.existsSync(path.join(dir, 'Eski.md')));
  const b = fs.readFileSync(path.join(dir, 'B.md'), 'utf8');
  assert.match(b, /\[\[Yeni Ad\]\] ve \[\[Yeni Ad\|şu\]\] ve \[\[Yeni Ad#Başlık\]\] ve !\[\[Yeni Ad\]\]/);
  assert.match(b, /`\[\[Eski\]\]`/); // code untouched
  assert.match(fs.readFileSync(path.join(dir, 'Alt/C.md'), 'utf8'), /\[\[Yeni Ad\]\]/);
  assert.match(fs.readFileSync(path.join(dir, 'D.md'), 'utf8'), /\[\[Başka\]\]/);
  const moved = fs.readFileSync(path.join(dir, 'Yeni Ad.md'), 'utf8');
  assert.match(moved, /^---\nid: e\n/);
  assert.match(moved, /# Yeni Ad\nself \[\[Yeni Ad\]\]/);
  assert.equal(index.backlinks('Yeni Ad.md').length, 2);
});

test('rename refuses to overwrite another note', (t) => {
  const { ops } = setup(t, { 'A.md': fm('a', '# A'), 'B.md': fm('b', '# B') });
  assert.throws(() => ops.rename('A', 'B'), /already exists/);
});

test('daily note: created once with tag, entries get a time stamp', (t) => {
  const { dir, ops } = setup(t);
  ops.dailyAppend('kahve içtim');
  ops.dailyAppend('toplantı');
  const raw = fs.readFileSync(path.join(dir, 'Günlük', '2026-12-08.md'), 'utf8');
  assert.match(raw, /tags: \[günlük\]/);
  assert.match(raw, /- 14:05 kahve içtim\n\n- 14:05 toplantı\n$/);
});

test('profile and memory notes live in Ajan folder and are plain notes', (t) => {
  const { dir, ops, index } = setup(t);
  assert.equal(ops.profileRead().exists, false);
  ops.profileAdd('Adı Seku, Türkçe konuşur', 'Kimlik');
  ops.profileAdd('Telefon: SM-A366B', 'Kimlik');
  ops.memoryAdd('Pyramid ajan planı yazıldı');
  const prof = ops.profileRead();
  assert.equal(prof.exists, true);
  assert.match(prof.content, /## Kimlik\n\n- 2026-12-08: Adı Seku[\s\S]*- 2026-12-08: Telefon/);
  assert.ok(index.get('Ajan/Hafıza.md'));
  assert.ok(fs.existsSync(path.join(dir, 'Ajan', 'Profil.md')));
});

test('there is no delete operation', (t) => {
  const { ops } = setup(t);
  for (const k of ['delete', 'remove', 'trash', 'unlink']) assert.equal(typeof ops[k], 'undefined');
});

test('capture: creates inbox note, links named notes, reuses existing note instead of duplicating', (t) => {
  const { dir, ops, index } = setup(t, { 'Phoneix.md': fm('p', '# Phoneix\nx'), 'Plan.md': fm('q', '# Plan\nx') });
  const a = ops.capture({ text: 'Phoneix için yeni fikir: QR gerekmesin' });
  assert.equal(a.action, 'created');
  assert.deepEqual(a.linked, ['Phoneix.md']);
  const raw = fs.readFileSync(path.join(dir, a.path), 'utf8');
  assert.match(raw, /tags: \[inbox\]/);
  assert.match(raw, /İlgili: \[\[Phoneix\]\]/);
  assert.equal(raw.split('QR gerekmesin').length - 1, 1, 'first line is the title, not repeated in the body');
  // same title again -> appended, no second file
  const b = ops.capture({ title: 'Plan', text: 'bir madde daha' });
  assert.equal(b.action, 'appended');
  assert.equal(b.path, 'Plan.md');
  assert.match(fs.readFileSync(path.join(dir, 'Plan.md'), 'utf8'), /_2026-12-08 14:05_\n\nbir madde daha/);
  // already linked -> no duplicate link line; into a missing note -> error
  const c = ops.capture({ title: 'Başka', text: 'bkz [[Phoneix]]' });
  assert.deepEqual(c.linked, []);
  assert.throws(() => ops.capture({ into: 'yok', text: 'x' }), /no note found/);
  assert.throws(() => ops.capture({ text: '  ' }), /text is required/);
  const d = ops.capture({ title: 'Günlüklü', text: 'bir şey', daily: true });
  assert.match(fs.readFileSync(path.join(dir, 'Günlük', '2026-12-08.md'), 'utf8'), /Not eklendi: \[\[Günlüklü\]\]/);
  assert.equal(index.notes.size >= 3, true);
});
