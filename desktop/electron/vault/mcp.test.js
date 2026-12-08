const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const fm = (id, body, tags = []) => `---\nid: ${id}\ncreated: 2026-12-01T10:00:00.000Z\nupdated: 2026-12-02T10:00:00.000Z\ntags: [${tags.join(', ')}]\n---\n${body}`;

function server(t, args = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pyramid-mcp-'));
  fs.writeFileSync(path.join(dir, 'Phoneix.md'), fm('p', '# Phoneix\nTelefon bağlantı uygulaması', ['proje']));
  fs.writeFileSync(path.join(dir, 'Gün.md'), fm('g', '# Gün\n[[Phoneix]] üzerinde çalıştım'));
  const proc = spawn(process.execPath, [path.join(__dirname, 'mcp.js'), '--dir', dir, '--actor', 'test', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  readline.createInterface({ input: proc.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  let next = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const id = ++next;
    pending.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args2 = {}) => {
    const r = await rpc('tools/call', { name, arguments: args2 });
    return { error: r.result.isError, text: r.result.content[0].text };
  };
  t.after(() => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, rpc, call, proc };
}

test('handshake, instructions and tool list', async (t) => {
  const s = server(t);
  const init = await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } });
  assert.equal(init.result.serverInfo.name, 'pyramid-notes');
  assert.match(init.result.instructions, /profile_read/);
  s.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await s.rpc('tools/list');
  const names = list.result.tools.map((x) => x.name);
  assert.ok(names.includes('notes_search') && names.includes('notes_append') && names.includes('profile_add'));
  assert.ok(!names.some((n) => /delete|remove|trash/.test(n)));
});

test('search, read with backlinks, search misses', async (t) => {
  const s = server(t);
  const hit = JSON.parse((await s.call('notes_search', { query: 'baglanti' })).text);
  assert.equal(hit[0].path, 'Phoneix.md');
  const read = JSON.parse((await s.call('notes_read', { note: 'phoneix' })).text);
  assert.deepEqual(read.backlinks.map((b) => b.path), ['Gün.md']);
  assert.match(read.text, /Telefon/);
  const miss = await s.call('notes_read', { note: 'yok böyle not' });
  assert.equal(miss.error, true);
  assert.match(miss.text, /notes_search/);
});

test('writes land on disk with front matter and are logged with the actor', async (t) => {
  const s = server(t);
  const made = JSON.parse((await s.call('notes_create', { title: 'Yeni fikir', content: 'bir [[Phoneix]] fikri', tags: ['fikir'] })).text);
  assert.equal(made.path, 'Yeni fikir.md');
  assert.match(fs.readFileSync(path.join(s.dir, made.path), 'utf8'), /^---\nid: /);
  await s.call('profile_add', { text: 'Seku Türkçe konuşur', section: 'Kimlik' });
  const prof = JSON.parse((await s.call('profile_read')).text);
  assert.match(prof.content, /Seku Türkçe konuşur/);
  const log = fs.readFileSync(path.join(s.dir, '.pyramid', 'agent-log.jsonl'), 'utf8');
  assert.match(log, /"actor":"test"/);
  const bl = JSON.parse((await s.call('notes_backlinks', { note: 'Phoneix' })).text);
  assert.deepEqual(bl.backlinks.map((b) => b.path).sort(), ['Gün.md', 'Yeni fikir.md']);
});

test('--read-only hides and refuses every write tool', async (t) => {
  const s = server(t, ['--read-only']);
  const names = (await s.rpc('tools/list')).result.tools.map((x) => x.name);
  assert.ok(names.includes('notes_search'));
  assert.ok(!names.includes('notes_create') && !names.includes('profile_add'));
  const r = await s.rpc('tools/call', { name: 'notes_create', arguments: { title: 'x' } });
  assert.ok(r.error);
  assert.deepEqual(fs.readdirSync(s.dir).sort(), ['Gün.md', 'Phoneix.md']);
});

test('unknown method and bad json do not kill the server', async (t) => {
  const s = server(t);
  const r = await s.rpc('nope');
  assert.equal(r.error.code, -32601);
  s.proc.stdin.write('not json\n');
  const ping = await s.rpc('ping');
  assert.deepEqual(ping.result, {});
});
