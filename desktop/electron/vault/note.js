// A note file: optional front matter (id / created / updated / tags, same shape as notes.js and the sync code) + Markdown body.
// Pure functions, no Electron: shared by the app, the MCP server and the tests.
const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const KNOWN = ['id', 'created', 'updated', 'tags'];

function parse(raw) {
  const match = raw.match(FM);
  const meta = { tags: [] };
  const extra = {};
  let body = raw;
  if (match) {
    body = raw.slice(match[0].length);
    for (const line of match[1].split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const key = line.slice(0, i).trim();
      const value = line.slice(i + 1).trim();
      if (key === 'tags') meta.tags = value.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
      else if (KNOWN.includes(key)) meta[key] = value;
      else if (key) extra[key] = value;
    }
  }
  return { meta, extra, body, hasFrontMatter: !!match };
}

// Unknown front matter keys are kept, so a note edited by an agent never loses what another tool wrote.
function serialize(meta, body, extra = {}) {
  const lines = [`id: ${meta.id}`, `created: ${meta.created}`, `updated: ${meta.updated}`, `tags: [${(meta.tags || []).join(', ')}]`];
  for (const [k, v] of Object.entries(extra)) lines.push(`${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

// Title as Pyramid shows it: the first "# " heading, else the file name.
function titleOf(body, fileName) {
  const heading = body.match(/^#[ \t]+(.+?)[ \t]*$/m);
  return (heading ? heading[1] : String(fileName).replace(/\.md$/i, '')).trim().slice(0, 120);
}

// Search and link matching ignore case, accents and the Turkish dotless i, so "ısı" finds "Isı" and "sirket" finds "Şirket".
function norm(s) {
  return String(s).normalize('NFKD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').toLowerCase();
}

// Same text with code fences and inline code blanked out (same length), so links and tags inside code are ignored.
function blankCode(body) {
  return body
    .replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
}

module.exports = { parse, serialize, titleOf, norm, blankCode, FM };
