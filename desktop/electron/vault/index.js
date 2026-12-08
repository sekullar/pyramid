const fs = require('fs');
const path = require('path');
const { parse, titleOf, norm, blankCode } = require('./note');
const { extractLinks, extractTags, extractHeadings } = require('./links');

const MAX_DEPTH = 6;
const posix = (p) => p.split(path.sep).join('/');

// Read-only view of the notes folder, built the way Obsidian builds its vault: every note, its links, who links to it,
// tags, headings. Cheap enough to rebuild on every call for a personal vault; files whose size and time did not change
// are not parsed again.
class VaultIndex {
  constructor(getDir) {
    this.getDir = getDir;
    this.cache = new Map(); // full path -> { stamp, info }
    this.notes = new Map(); // relative path -> info
    this.refresh();
  }

  root() {
    return path.resolve(this.getDir());
  }

  refresh() {
    const root = this.root();
    const seen = new Set();
    const notes = new Map();
    const walk = (dir, depth) => {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue; // .pyramid, .sync-trash, .obsidian ...
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (depth < MAX_DEPTH) walk(full, depth + 1);
          continue;
        }
        if (!/\.md$/i.test(e.name)) continue;
        try {
          const st = fs.statSync(full);
          const stamp = `${st.size}:${st.mtimeMs}`;
          seen.add(full);
          let hit = this.cache.get(full);
          if (!hit || hit.stamp !== stamp) {
            hit = { stamp, info: this.#read(root, full, st) };
            this.cache.set(full, hit);
          }
          notes.set(hit.info.path, hit.info);
        } catch {}
      }
    };
    walk(root, 0);
    for (const k of this.cache.keys()) if (!seen.has(k)) this.cache.delete(k);
    this.notes = notes;
    return notes.size;
  }

  #read(root, full, st) {
    const raw = fs.readFileSync(full, 'utf8');
    const { meta, extra, body, hasFrontMatter } = parse(raw);
    const rel = posix(path.relative(root, full));
    const name = path.basename(full);
    return {
      path: rel,
      name: name.replace(/\.md$/i, ''),
      folder: path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel),
      id: meta.id || null,
      title: titleOf(body, name),
      created: meta.created || null,
      updated: meta.updated || st.mtime.toISOString(),
      tags: [...new Set([...(meta.tags || []), ...extractTags(body)])],
      headings: extractHeadings(body),
      links: extractLinks(body),
      extra,
      hasFrontMatter,
      body,
      raw,
    };
  }

  get(rel) {
    return this.notes.get(rel) || null;
  }

  // A note by path ("Folder/Note", with or without .md), by file name, or by title. Case and accents do not matter.
  find(ref, fromPath = '') {
    return this.resolve(String(ref), fromPath);
  }

  // Wikilink target -> note. Exact path first, then file name, then title; with several candidates the one in the
  // same folder as the linking note wins, then the shortest path.
  resolve(target, fromPath = '') {
    const t = norm(target).replace(/\\/g, '/').replace(/\.md$/i, '').trim();
    if (!t) return null;
    const exact = [];
    const byName = [];
    const byTitle = [];
    for (const n of this.notes.values()) {
      const p = norm(n.path).replace(/\.md$/i, '');
      // A path ("Work/Plan") must match exactly; a bare name ("Plan") matches any folder and the nearest one wins.
      if (t.includes('/') && p === t) exact.push(n);
      else if (t.includes('/') ? p.endsWith('/' + t) : norm(n.name) === t) byName.push(n);
      else if (norm(n.title) === t) byTitle.push(n);
    }
    const pool = exact.length ? exact : byName.length ? byName : byTitle;
    if (pool.length <= 1) return pool[0] || null;
    const dir = path.posix.dirname(fromPath);
    const sameDir = (n) => (n.folder === (dir === '.' ? '' : dir) ? 1 : 0);
    return pool.sort((a, b) => sameDir(b) - sameDir(a) || a.path.length - b.path.length)[0];
  }

  linksOf(rel) {
    const n = this.get(rel);
    if (!n) return [];
    return n.links.map((l) => ({ target: l.target, anchor: l.anchor, alias: l.alias, embed: l.embed, to: this.resolve(l.target, rel)?.path || null }));
  }

  backlinks(rel) {
    const out = [];
    for (const n of this.notes.values()) {
      if (n.path === rel) continue;
      const hits = n.links.filter((l) => this.resolve(l.target, n.path)?.path === rel);
      if (hits.length) out.push({ path: n.path, title: n.title, contexts: hits.slice(0, 3).map((l) => lineAround(n.body, l.start)) });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  // Notes that mention this note's title or name in plain text without linking to it.
  unlinkedMentions(rel) {
    const me = this.get(rel);
    if (!me) return [];
    const needles = [...new Set([norm(me.title), norm(me.name)])].filter((s) => s.length >= 3);
    const out = [];
    for (const n of this.notes.values()) {
      if (n.path === rel) continue;
      if (n.links.some((l) => this.resolve(l.target, n.path)?.path === rel)) continue;
      const hay = norm(blankCode(n.body).replace(/\[\[[^\]]*\]\]/g, (s) => ' '.repeat(s.length)));
      const needle = needles.find((s) => hay.includes(s));
      if (needle) out.push({ path: n.path, title: n.title, context: lineAround(n.body, hay.indexOf(needle)) });
    }
    return out;
  }

  tags() {
    const counts = new Map();
    for (const n of this.notes.values()) for (const t of n.tags) counts.set(t, (counts.get(t) || 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  list({ folder = '', tag = '', sort = 'updated', limit = 50 } = {}) {
    const f = folder ? norm(folder).replace(/\/+$/, '') : '';
    const t = tag ? norm(tag).replace(/^#/, '') : '';
    let rows = [...this.notes.values()].filter(
      (n) => (!f || norm(n.folder) === f || norm(n.folder).startsWith(f + '/')) && (!t || n.tags.some((x) => norm(x) === t || norm(x).startsWith(t + '/'))),
    );
    rows = rows.sort(sort === 'title' ? (a, b) => a.title.localeCompare(b.title) : (a, b) => String(b.updated).localeCompare(String(a.updated)));
    return rows.slice(0, limit).map(brief);
  }

  // All words must appear (case, accents and Turkish i/ı do not matter). Title and tag hits count more than text hits.
  search(query, { limit = 10, tag = '', folder = '' } = {}) {
    const phrase = norm(query).trim();
    const terms = phrase.split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const pool = this.list({ folder, tag, limit: 1e9 }).map((b) => this.notes.get(b.path));
    const scored = [];
    for (const n of pool) {
      const title = norm(n.title);
      const pth = norm(n.path);
      const body = norm(n.body);
      const tags = norm(n.tags.join(' '));
      if (!terms.every((w) => title.includes(w) || pth.includes(w) || tags.includes(w) || body.includes(w))) continue;
      let score = 0;
      for (const w of terms) {
        if (title.includes(w)) score += 10;
        if (pth.includes(w)) score += 4;
        if (tags.includes(w)) score += 5;
        score += Math.min(body.split(w).length - 1, 5);
      }
      if (terms.length > 1 && (title.includes(phrase) || body.includes(phrase))) score += 8;
      const first = terms.map((w) => body.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
      scored.push({ ...brief(n), score, snippet: snippet(n.body, first) });
    }
    return scored.sort((a, b) => b.score - a.score || String(b.updated).localeCompare(String(a.updated))).slice(0, limit);
  }
}

const brief = (n) => ({ path: n.path, title: n.title, folder: n.folder, tags: n.tags, updated: n.updated });

function lineAround(body, index) {
  const i = Math.max(0, index);
  const start = body.lastIndexOf('\n', i - 1) + 1;
  const end = body.indexOf('\n', i);
  return body.slice(start, end < 0 ? body.length : end).trim().slice(0, 200);
}

function snippet(body, at) {
  const from = Math.max(0, at - 60);
  const text = body.slice(from, at + 140).replace(/\s+/g, ' ').trim();
  return (from > 0 ? '…' : '') + text + (at + 140 < body.length ? '…' : '');
}

module.exports = { VaultIndex };
