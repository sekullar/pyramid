const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parse, serialize, norm, blankCode } = require('./note');
const { extractLinks } = require('./links');

// Everything that changes notes on behalf of an agent (Sentinel, Claude Code). The rules that keep this safe:
//  - no delete operation exists;
//  - the text of a note is copied to .pyramid/history/<note>/ before every change (newest 20 kept), so any edit can be undone;
//  - every change is appended to .pyramid/agent-log.jsonl (who, what, which note);
//  - writes go through a temporary file and a rename, so a crash never leaves half a note;
//  - the front matter (id, created, tags, unknown keys) is preserved, so sync keeps recognising the note.
const HISTORY_KEEP = 20;
const AGENT_FOLDER = 'Ajan';
const DAILY_FOLDER = 'Günlük';

const safeName = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80).trim() || 'Untitled';
const pad = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clockOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

class VaultOps {
  constructor(index, { actor = 'agent', now = () => new Date() } = {}) {
    this.index = index;
    this.actor = actor;
    this.now = now;
  }

  #root() {
    return this.index.root();
  }

  #full(rel) {
    const root = this.#root();
    const full = path.resolve(root, ...String(rel).split('/'));
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error('path is outside the notes folder');
    if (path.relative(root, full).split(path.sep).some((p) => p.startsWith('.'))) throw new Error('hidden folders are not part of the notes');
    return full;
  }

  #note(ref) {
    this.index.refresh();
    const n = this.index.find(ref);
    if (!n) throw new Error(`no note found for "${ref}"`);
    return n;
  }

  #audit(op, rel, detail = '') {
    try {
      const dir = path.join(this.#root(), '.pyramid');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'agent-log.jsonl'), JSON.stringify({ ts: this.now().toISOString(), actor: this.actor, op, path: rel, detail }) + '\n');
    } catch {}
  }

  #snapshot(info) {
    try {
      const key = (info.id || info.path).replace(/[^\w.-]+/g, '_');
      const dir = path.join(this.#root(), '.pyramid', 'history', key);
      fs.mkdirSync(dir, { recursive: true });
      const stamp = this.now().toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(dir, `${stamp}.md`), info.raw);
      const all = fs.readdirSync(dir).sort();
      for (const old of all.slice(0, Math.max(0, all.length - HISTORY_KEEP))) fs.rmSync(path.join(dir, old), { force: true });
    } catch {}
  }

  #atomicWrite(full, text) {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, full);
  }

  // Replaces the body of an existing note. Keeps id / created / tags / unknown keys; adds an id if the file had none.
  #writeBody(info, body, { tags } = {}) {
    const { meta, extra } = parse(info.raw);
    const now = this.now().toISOString();
    const next = { id: meta.id || crypto.randomUUID(), created: meta.created || now, updated: now, tags: tags || meta.tags || [] };
    this.#snapshot(info);
    this.#atomicWrite(this.#full(info.path), serialize(next, body, extra));
    this.index.refresh();
  }

  create({ title, content = '', folder = '', tags = [] }) {
    if (!title || !String(title).trim()) throw new Error('title is required');
    this.index.refresh();
    const dir = String(folder || '').replace(/\\/g, '/').split('/').map((p) => p.trim()).filter(Boolean).map(safeName).join('/');
    const base = safeName(title);
    let rel = path.posix.join(dir, `${base}.md`);
    for (let i = 2; fs.existsSync(this.#full(rel)); i += 1) rel = path.posix.join(dir, `${base} ${i}.md`);
    const text = String(content);
    const body = /^#[ \t]/.test(text) ? text : `# ${String(title).trim()}\n\n${text}`.replace(/\s*$/, '\n');
    const now = this.now().toISOString();
    const id = crypto.randomUUID();
    const cleanTags = [...new Set(tags.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean))];
    this.#atomicWrite(this.#full(rel), serialize({ id, created: now, updated: now, tags: cleanTags }, body));
    this.#audit('create', rel);
    this.index.refresh();
    return { path: rel, id };
  }

  // Adds text at the end of the note, or at the end of the section under `heading` (created if missing).
  append(ref, text, { heading = '' } = {}) {
    const n = this.#note(ref);
    const add = String(text).replace(/\s+$/, '');
    if (!add) throw new Error('nothing to add');
    const nl = n.body.includes('\r\n') ? '\r\n' : '\n';
    const fix = (s) => s.replace(/\r?\n/g, nl);
    let body = n.body;
    if (!heading) {
      body = body.replace(/\s*$/, '') + nl + nl + fix(add) + nl;
    } else {
      const want = norm(heading).replace(/^#+\s*/, '').trim();
      const hs = n.headings;
      const idx = hs.findIndex((h) => norm(h.text) === want);
      if (idx < 0) {
        body = body.replace(/\s*$/, '') + nl + nl + `## ${heading.replace(/^#+\s*/, '').trim()}` + nl + nl + fix(add) + nl;
      } else {
        const level = hs[idx].level;
        const next = hs.slice(idx + 1).find((h) => h.level <= level);
        const lines = body.split(/\r?\n/);
        const end = next ? next.line : lines.length;
        let at = end;
        while (at > hs[idx].line + 1 && lines[at - 1].trim() === '') at -= 1; // before the blank lines that precede the next heading
        lines.splice(at, 0, '', ...fix(add).split(/\r?\n/));
        body = lines.join(nl).replace(/\s*$/, '') + nl;
        if (next) body = body.replace(new RegExp(`(${escapeRe(add.split(/\r?\n/).pop())})(\\r?\\n)(#)`), `$1${nl}${nl}$3`);
      }
    }
    this.#writeBody(n, body);
    this.#audit('append', n.path, heading ? `under "${heading}"` : '');
    return { path: n.path };
  }

  // Exact text replacement, like an editor's find-and-replace. Fails when the text is missing or ambiguous.
  edit(ref, oldText, newText, { all = false } = {}) {
    const n = this.#note(ref);
    if (!oldText) throw new Error('old_text must not be empty');
    const crlf = n.body.includes('\r\n');
    const a = crlf ? String(oldText).replace(/\r?\n/g, '\r\n') : String(oldText);
    const b = crlf ? String(newText).replace(/\r?\n/g, '\r\n') : String(newText);
    const count = n.body.split(a).length - 1;
    if (count === 0) throw new Error('old_text was not found in the note body (front matter cannot be edited here)');
    if (count > 1 && !all) throw new Error(`old_text appears ${count} times; add more surrounding text or pass all=true`);
    this.#writeBody(n, n.body.split(a).join(b));
    this.#audit('edit', n.path, `${count} replacement(s)`);
    return { path: n.path, replaced: count };
  }

  setTags(ref, tags) {
    const n = this.#note(ref);
    const clean = [...new Set(tags.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean))];
    this.#writeBody(n, n.body, { tags: clean });
    this.#audit('set_tags', n.path, clean.join(', '));
    return { path: n.path, tags: clean };
  }

  // New file name (and first heading) for the note, and every [[link]] to it in the vault follows.
  rename(ref, newTitle) {
    const n = this.#note(ref);
    const base = safeName(newTitle);
    const toRel = path.posix.join(n.folder, `${base}.md`);
    if (toRel !== n.path && fs.existsSync(this.#full(toRel)) && norm(toRel) !== norm(n.path)) throw new Error(`"${toRel}" already exists`);
    // Which links point here is decided before anything moves.
    const pointing = [];
    for (const m of this.index.notes.values()) {
      const hits = m.links.filter((l) => this.index.resolve(l.target, m.path)?.path === n.path);
      if (hits.length) pointing.push({ note: m, hits });
    }
    const oldTitle = n.title;
    let ownBody = n.body;
    const heading = n.body.match(/^#[ \t]+(.+?)[ \t]*$/m);
    if (heading && heading[1].trim() === oldTitle) ownBody = n.body.replace(/^#[ \t]+.+$/m, `# ${String(newTitle).trim()}`);

    this.#snapshot(n);
    const fromFull = this.#full(n.path);
    const toFull = this.#full(toRel);
    const { meta, extra } = parse(n.raw);
    const next = { id: meta.id || crypto.randomUUID(), created: meta.created || this.now().toISOString(), updated: this.now().toISOString(), tags: meta.tags || [] };
    this.#atomicWrite(toFull, serialize(next, ownBody, extra));
    if (toFull !== fromFull) fs.rmSync(fromFull, { force: true });
    this.#audit('rename', toRel, `from ${n.path}`);

    let updated = 0;
    for (const { note, hits } of pointing) {
      const selfMoved = note.path === n.path;
      const info = selfMoved ? { ...note, path: toRel, body: ownBody, raw: serialize(next, ownBody, extra) } : note;
      // links are rewritten from the end so earlier offsets stay valid
      const withPos = info.body;
      const fresh = extractLinks(withPos).filter((l) => hits.some((h) => h.target === l.target));
      let body = withPos;
      for (const l of fresh.sort((a, b) => b.start - a.start)) {
        const keepsPath = l.target.includes('/');
        const target = keepsPath ? toRel.replace(/\.md$/i, '') : base;
        const text = `${l.embed ? '!' : ''}[[${target}${l.anchor ? '#' + l.anchor : ''}${l.alias ? '|' + l.alias : ''}]]`;
        body = body.slice(0, l.start) + text + body.slice(l.end);
        updated += 1;
      }
      if (body !== withPos) {
        this.index.refresh();
        const live = this.index.get(selfMoved ? toRel : note.path);
        if (live) this.#writeBody(live, body);
        this.#audit('relink', selfMoved ? toRel : note.path, `to ${toRel}`);
      }
    }
    this.index.refresh();
    return { from: n.path, to: toRel, updatedLinks: updated };
  }

  // "Take a note" the way a careful person would: reuse the note this belongs to instead of opening a duplicate,
  // otherwise create one (title from the first line, tag `inbox` when none given) and link it to the notes it names.
  //   into: append to this note (error if it does not exist); title: append if a note with that title exists, else create.
  capture({ text, title = '', folder = '', tags = [], into = '', heading = '', daily = false }) {
    const body = String(text || '').trim();
    if (!body) throw new Error('text is required');
    this.index.refresh();
    let target = null;
    if (into) {
      target = this.index.find(into);
      if (!target) throw new Error(`no note found for "${into}"`);
    } else if (title) {
      target = this.index.find(title);
    }
    // Notes whose title is named in the text but not linked yet (own title and the target itself excluded).
    const clean = blankCode(body);
    const already = new Set(extractLinks(body).map((l) => norm(l.target)));
    const hay = norm(clean.replace(/\[\[[^\]]*\]\]/g, (s) => ' '.repeat(s.length)));
    const related = [];
    for (const n of this.index.notes.values()) {
      if (target && n.path === target.path) continue;
      if (n.folder === AGENT_FOLDER || n.folder === DAILY_FOLDER) continue;
      const t = norm(n.title);
      if (t.length < 3 || norm(title) === t || already.has(t) || already.has(norm(n.name))) continue;
      if (new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(t)}($|[^\\p{L}\\p{N}])`, 'u').test(hay)) related.push(n);
    }
    const links = related.slice(0, 5).map((n) => `[[${n.name}]]`);
    const content = links.length ? `${body}\n\nİlgili: ${links.join(', ')}` : body;
    let result;
    if (target) {
      const stamp = `${dayOf(this.now())} ${clockOf(this.now())}`;
      this.append(target.path, `${/^[-*]\s|^\d+\.\s/.test(content) ? '' : `_${stamp}_\n\n`}${content}`, { heading });
      result = { action: 'appended', path: target.path };
    } else {
      const first = body.split(/\r?\n/)[0].replace(/^[#>\-*\s]+/, '').replace(/\[\[|\]\]/g, '').trim();
      const name = (title || first).slice(0, 60).replace(/[\s.,;:!?-]+$/, '') || 'Not';
      // A title taken from the first line must not be repeated right under the heading.
      const lines = body.split(/\r?\n/);
      const firstLine = lines[0].replace(/^[#>\-*\s]+/, '').replace(/\[\[|\]\]/g, '').trim();
      const rest = !title && first.length <= 60 && firstLine === first ? lines.slice(1).join('\n').trim() : body;
      const content2 = links.length ? `${rest}${rest ? '\n\n' : ''}İlgili: ${links.join(', ')}` : rest;
      const made = this.create({ title: name, content: content2, folder, tags: tags.length ? tags : ['inbox'] });
      result = { action: 'created', path: made.path };
    }
    if (daily) this.dailyAppend(`${result.action === 'created' ? 'Not eklendi' : 'Nota eklendi'}: [[${path.posix.basename(result.path, '.md')}]]`);
    this.#audit('capture', result.path, result.action);
    return { ...result, linked: related.slice(0, 5).map((n) => n.path) };
  }

  // Today's note (or the given YYYY-MM-DD), created from a tiny template when it does not exist yet.
  dailyNote(date = '') {
    const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : dayOf(this.now());
    this.index.refresh();
    const rel = `${DAILY_FOLDER}/${d}.md`;
    const existing = this.index.get(rel);
    if (existing) return { path: rel, created: false };
    const made = this.create({ title: d, content: `# ${d}\n\n`, folder: DAILY_FOLDER, tags: ['günlük'] });
    return { path: made.path, created: true };
  }

  dailyAppend(text, date = '') {
    const note = this.dailyNote(date);
    const time = clockOf(this.now());
    this.append(note.path, `- ${time} ${String(text).trim()}`);
    return { path: note.path };
  }

  // What the agent knows about the user. Plain notes, so the user can read and fix them like any other note.
  profilePath() {
    return `${AGENT_FOLDER}/Profil.md`;
  }

  profileRead() {
    this.index.refresh();
    const n = this.index.get(this.profilePath());
    return n ? { exists: true, path: n.path, content: n.body } : { exists: false, path: this.profilePath() };
  }

  profileAdd(text, section = 'Genel') {
    this.index.refresh();
    if (!this.index.get(this.profilePath())) {
      this.create({ title: 'Profil', folder: AGENT_FOLDER, content: '# Profil\n\nAjanın benim hakkımda bildikleri. Yanlış olanı düzeltebilir ya da silebilirsin.\n', tags: ['ajan'] });
    }
    return this.append(this.profilePath(), `- ${dayOf(this.now())}: ${String(text).trim()}`, { heading: section });
  }

  memoryAdd(text, topic = 'Genel') {
    this.index.refresh();
    const rel = `${AGENT_FOLDER}/Hafıza.md`;
    if (!this.index.get(rel)) {
      this.create({ title: 'Hafıza', folder: AGENT_FOLDER, content: '# Hafıza\n\nAjanın tuttuğu notlar.\n', tags: ['ajan'] });
    }
    return this.append(rel, `- ${dayOf(this.now())} ${clockOf(this.now())} · ${String(text).trim()}`, { heading: topic });
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { VaultOps, safeName, AGENT_FOLDER, DAILY_FOLDER };
