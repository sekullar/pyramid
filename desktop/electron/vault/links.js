const { norm, blankCode } = require('./note');

// [[Target]]  [[Target|shown text]]  [[Target#Heading]]  [[Target#^block]]  ![[Target]] (embed)
const LINK = /(!?)\[\[([^\[\]\n|#^]*?)(?:#([^\[\]\n|]*?))?(?:\|([^\[\]\n]*?))?\]\]/g;

function extractLinks(body) {
  const clean = blankCode(body);
  const out = [];
  LINK.lastIndex = 0;
  let m;
  while ((m = LINK.exec(clean))) {
    const target = m[2].trim();
    if (!target) continue; // [[#Heading]] points into the same note
    out.push({ embed: m[1] === '!', target, anchor: m[3] ? m[3].trim() : '', alias: m[4] ? m[4].trim() : '', start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// Tags written in the text: #word, #nested/tag. Not headings ("# Title"), not "#1", not inside code or links.
function extractTags(body) {
  const clean = blankCode(body).replace(/\[\[[^\]]*\]\]/g, (s) => ' '.repeat(s.length));
  const tags = new Set();
  for (const m of clean.matchAll(/(^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu)) {
    if (/^\d+$/.test(m[2])) continue;
    tags.add(m[2].replace(/[/-]+$/, ''));
  }
  return [...tags];
}

// Headings with their level and the line they start on (for "append under this heading").
function extractHeadings(body) {
  const clean = blankCode(body);
  const out = [];
  clean.split('\n').forEach((line, i) => {
    const m = line.match(/^(#{1,6})[ \t]+(.+?)[ \t]*$/);
    if (m) out.push({ level: m[1].length, text: m[2], line: i });
  });
  return out;
}

module.exports = { extractLinks, extractTags, extractHeadings, norm };
