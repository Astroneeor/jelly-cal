/**
 * A tiny Markdown renderer for the legal pages: headings, paragraphs, lists, blockquotes, rules, bold, italic, code
 * and links. It builds React elements (never innerHTML), and only allows http(s), mailto and same-site links.
 */
import { Fragment, type ReactNode } from 'react';

type Block =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'quote'; text: string }
  | { t: 'hr' };

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) { out.push({ t: 'p', text: para.join(' ') }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { flush(); out.push({ t: 'h', level: h[1]!.length, text: h[2]!.trim() }); continue; }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { flush(); out.push({ t: 'hr' }); continue; }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const kind = /\d/.test(li[1]!) ? 'ol' : 'ul';
      const last = out[out.length - 1];
      if (last && last.t === kind) last.items.push(li[2]!);
      else out.push({ t: kind, items: [li[2]!] });
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) { flush(); const last = out[out.length - 1]; if (last && last.t === 'quote') last.text += ` ${q[1]}`; else out.push({ t: 'quote', text: q[1]! }); continue; }
    if (line.trim() === '') { flush(); continue; }
    // continuation of a list item
    const last = out[out.length - 1];
    if (!para.length && last && (last.t === 'ul' || last.t === 'ol') && /^\s{2,}\S/.test(line)) { last.items[last.items.length - 1] += ` ${line.trim()}`; continue; }
    para.push(line.trim());
  }
  flush();
  return out;
}

export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^(https?:|mailto:)/i.test(h)) return h;
  if (/^(\/(?!\/)|#)/.test(h)) return h;
  return null;
}

/** Inline: **bold**, *italic* / _italic_, `code`, [text](url). */
export function inline(text: string, keyBase = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*]+)\*|(?<![\w])_([^_]+)_(?![\w]))/g;
  let at = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const k = `${keyBase}-${n++}`;
    if (m[2] !== undefined) out.push(<strong key={k}>{inline(m[2], k)}</strong>);
    else if (m[3] !== undefined) out.push(<code key={k}>{m[3]}</code>);
    else if (m[4] !== undefined) {
      const href = safeHref(m[5]!);
      out.push(href ? <a key={k} href={href} {...(/^https?:/i.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{inline(m[4], k)}</a> : <Fragment key={k}>{m[4]}</Fragment>);
    } else if (m[6] !== undefined) out.push(<em key={k}>{inline(m[6], k)}</em>);
    else if (m[7] !== undefined) out.push(<em key={k}>{inline(m[7], k)}</em>);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function Markdown({ source }: { source: string }) {
  const blocks = parseBlocks(source);
  return (
    <>
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.t) {
          case 'h': {
            const H = (`h${Math.min(4, b.level)}`) as 'h1' | 'h2' | 'h3' | 'h4';
            return <H key={k}>{inline(b.text, k)}</H>;
          }
          case 'p': return <p key={k}>{inline(b.text, k)}</p>;
          case 'ul': return <ul key={k}>{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ul>;
          case 'ol': return <ol key={k}>{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ol>;
          case 'quote': return <blockquote key={k}>{inline(b.text, k)}</blockquote>;
          case 'hr': return <hr key={k} />;
        }
      })}
    </>
  );
}
