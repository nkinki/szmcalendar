// Local storage key for the yearbook project (shared by App + Editor)
export const STORAGE_KEY = 'iskoEvkonyv_bookData';

/** Normalize image entries from both old (string) and new (object) saves. */
export function normalizeEventImages(images = []) {
  return (Array.isArray(images) ? images : [])
    .map(image => {
      const obj = typeof image === 'string' ? { url: image, enabled: true } : { enabled: true, ...image };
      // Drive képeknél mindig proxy URL-t használunk (nincs CORS probléma)
      if (obj.driveId) {
        const proxyUrl = `/api/img?id=${obj.driveId}`;
        obj.url = proxyUrl;
        obj.thumbnail = proxyUrl;
      }
      return obj;
    })
    .filter(image => Boolean(image.url));
}

export function getVisibleEventImages(event) {
  const images = normalizeEventImages(event?.images).filter(image => image.enabled !== false);
  const count = Number(event?.imageCount) || images.length;
  return images.slice(0, Math.max(1, Math.min(count, 6)));
}

// A Facebook export can occasionally be decoded as Latin-1 before it reaches
// the app (e.g. "KÃ¶zÃ©piskola"). Repair only the characteristic mojibake
// sequences and leave correctly encoded Hungarian text untouched.
export function repairMojibake(value) {
  if (typeof value !== 'string' || !/[ÃÂâð]/.test(value)) return value;
  try {
    const bytes = Uint8Array.from(value, character => character.charCodeAt(0) & 0xff);
    const repaired = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return repaired.includes('�') ? value : repaired;
  } catch {
    return value;
  }
}

export function repairBookData(value) {
  if (Array.isArray(value)) return value.map(repairBookData);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, repairBookData(item)]));
  }
  return repairMojibake(value);
}

// ── Event page helpers (shared by Editor / BookPreview / PrintBook) ─────────

// Facebook export filler lines ("Szent Mihály megosztott egy bejegyzést.",
// "X új fényképet töltött fel.") and broken emoji placeholders (■) look bad
// in the yearbook — strip them for display.
const FILLER_LINE_PATTERNS = [
  /megosztott egy bejegyzést\.?\s*$/i,
  /megosztott egy posztot\.?\s*$/i,
  /új fényképet töltött fel\.?\s*$/i,
  /új képet töltött fel\.?\s*$/i,
  /fényképeket töltött fel\.?\s*$/i,
  /új bejegyzést írt\.?\s*$/i,
  /eseményt hozott létre\.?\s*$/i,
];

export function cleanEventText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[■□▪▫▬◆◇]+/g, '') // broken emoji placeholders from FB export
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !FILLER_LINE_PATTERNS.some(pattern => pattern.test(line)))
    .join('\n');
}

// First meaningful line of an event text acts as its title, the rest as body.
export function splitEventTitle(text) {
  const t = cleanEventText(text);
  const lines = t.split('\n');
  if (lines.length === 0) return { title: '', body: '' };
  return { title: lines[0], body: lines.slice(1).join('\n') };
}

// Cím és törzsszöveg intelligens feloldása:
// Ha az eseménynek explicit event.title értéke van (akár üres string is):
//   - Ha event.title üres string: nincs cím, és a teljes szöveg a törzsben (body) marad (nem olvassa be a posztot címnek!)
//   - Ha event.title nem üres: az lesz a cím, a törzsből levágja a duplikált első sort (ha az megegyezik a címmel)
// Ha nincs explicit event.title: a meglévő splitEventTitle logika fut le.
export function getEventTitleAndBody(event) {
  if (!event) return { title: '', body: '' };
  const rawText = event.text || '';

  if (event.title !== undefined) {
    const title = (event.title || '').trim();
    if (!title) {
      return { title: '', body: rawText };
    }
    const lines = rawText.split('\n');
    if (lines.length > 0 && lines[0].trim().toLowerCase() === title.toLowerCase()) {
      return { title, body: lines.slice(1).join('\n').trim() };
    }
    return { title, body: rawText };
  }

  let { title, body } = splitEventTitle(rawText);
  if (!body && title.length > 80) {
    body = title;
    title = '';
  }
  return { title, body };
}

// Consistent, nice-looking image grid geometry for event pages (1-6 images).
// single=true → the lone photo is shown whole (objectFit: contain), never
// cropped or stretched; grids use cover (crop) which is standard for tiles.
export function getEventImageGrid(count) {
  const n = Math.max(1, Math.min(Number(count) || 1, 6));
  if (n === 1) return { cols: 1, rows: 1, hero: false, single: true };
  if (n === 2) return { cols: 2, rows: 1, hero: false, single: false };
  if (n === 3) return { cols: 2, rows: 2, hero: true, single: false };
  if (n === 4) return { cols: 2, rows: 2, hero: false, single: false };
  return { cols: 3, rows: 2, hero: false, single: false }; // 5-6
}

// Elsőbbségi egységes szövegstílus (sorkizárt, arany betű, átmenetes iniciálé)
export function applyUnifiedTextStyles(events) {
  if (!Array.isArray(events)) return [];
  return events.map(ev => ({
    ...ev,
    textAlign: 'justify',
    textColor: '#b45309',
    color: '#b45309',
    dropCap: ev.dropCap !== undefined ? ev.dropCap : true,
    // NE írjuk felül a felhasználó által beállított iniciálé stílust:
    dropCapStyle: ev.dropCapStyle || 'gradient',
    dropCapColor: ev.dropCapColor || '#b45309',
    dropCapSize: ev.dropCapSize !== undefined ? ev.dropCapSize : 3.2,
    dropCapSpacing: ev.dropCapSpacing !== undefined ? ev.dropCapSpacing : 4,
    dropCapOffsetY: ev.dropCapOffsetY !== undefined ? ev.dropCapOffsetY : 2,
    dropCapFont: ev.dropCapFont || "'Georgia', serif",
    dropCapBg: ev.dropCapBg !== undefined ? ev.dropCapBg : '',
  }));
}

// ── Inline markdown renderelés (**bold**, _italic_), Iniciálé (Drop cap) & Bekezdéskezelés ──
import React from 'react';

export function renderMarkdown(text, options = {}) {
  if (!text) return null;
  const {
    dropCap = true,
    dropCapColor = '#b45309',
    dropCapSize = 3.2,
    dropCapSpacing = 4,
    dropCapOffsetY = 2,
    dropCapStyle = 'gradient',
    dropCapFont = "'Georgia', 'Palatino Linotype', 'Times New Roman', serif",
    dropCapBg = '',
    indent = false,
    paragraphSpacing = true,
  } = (typeof options === 'object' && options !== null ? options : {});

  const parseInline = (line, keyPrefix) => {
    const parts = [];
    let rest = line;
    let key = 0;
    while (rest.length > 0) {
      const boldM = rest.match(/^(.*?)\*\*(.+?)\*\*/s);
      const italicM = rest.match(/^(.*?)_(.+?)_/s);
      const useBold = boldM && (!italicM || boldM[0].length <= italicM[0].length);
      const useItalic = italicM && (!boldM || italicM[0].length < boldM[0].length);
      if (useBold) {
        if (boldM[1]) parts.push(React.createElement('span', { key: `${keyPrefix}_${key++}` }, boldM[1]));
        parts.push(React.createElement('strong', { key: `${keyPrefix}_${key++}` }, boldM[2]));
        rest = rest.slice(boldM[0].length);
      } else if (useItalic) {
        if (italicM[1]) parts.push(React.createElement('span', { key: `${keyPrefix}_${key++}` }, italicM[1]));
        parts.push(React.createElement('em', { key: `${keyPrefix}_${key++}` }, italicM[2]));
        rest = rest.slice(italicM[0].length);
      } else {
        parts.push(React.createElement('span', { key: `${keyPrefix}_${key++}` }, rest));
        rest = '';
      }
    }
    return parts;
  };

  // Ha nincs iniciálé és behúzás se kell, egyszerű vonal-alapú renderelés
  if (!dropCap && !indent && !paragraphSpacing) {
    const lines = text.split('\n');
    return lines.map((line, li) => {
      return React.createElement(React.Fragment, { key: li }, ...parseInline(line, `l_${li}`), li < lines.length - 1 ? '\n' : null);
    });
  }

  // Bekezdés-alapú feldolgozás
  const rawParagraphs = text.includes('\n\n')
    ? text.split(/\n\s*\n/)
    : text.split('\n');
  const paragraphs = rawParagraphs.map(p => p.trim()).filter(Boolean);
  if (paragraphs.length === 0) return null;

  let dropCapUsed = false;

  return paragraphs.map((para, pIdx) => {
    let pContent = [];

    if (dropCap && !dropCapUsed) {
      const match = para.match(/^([„"']?[\p{L}0-9])/u);
      if (match) {
        const initial = match[1];
        const remainder = para.slice(initial.length);
        dropCapUsed = true;

        const sizeEm = Number(dropCapSize) || 3.2;
        const spacingPx = dropCapSpacing !== undefined ? Number(dropCapSpacing) : 4;
        const offsetPx = dropCapOffsetY !== undefined ? Number(dropCapOffsetY) : 2;

        let styleObj = {
          float: 'left',
          fontSize: `${sizeEm}em`,
          lineHeight: dropCapStyle === 'badge' ? '1.15' : '0.78',
          fontFamily: dropCapFont || "'Georgia', 'Palatino Linotype', 'Times New Roman', serif",
          fontWeight: 900,
          marginRight: `${spacingPx}px`,
          marginTop: `${offsetPx}px`,
          padding: '2px 4px 2px 0',
          userSelect: 'none',
        };

        if (dropCapStyle === 'gradient') {
          // Illuminált kézirat stílus – gazdag arany-réz-borostyán gradiens,
          // erős ragyogással és finom árnyékkal
          styleObj = {
            ...styleObj,
            background: 'linear-gradient(135deg, #fff7a1 0%, #fbbf24 25%, #d97706 55%, #92400e 80%, #fbbf24 100%)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            filter: 'drop-shadow(0 2px 4px rgba(120,53,15,0.45)) drop-shadow(0 0 8px rgba(251,191,36,0.35))',
          };
        } else if (dropCapStyle === 'box') {
          // Díszes arany keret – dupla szegély, belső fény, domború hatás
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#7c2d12',
            border: `2.5px double ${dropCapColor || '#d97706'}`,
            background: dropCapBg || 'linear-gradient(145deg, #fffbeb 0%, #fef3c7 40%, #fde68a 100%)',
            borderRadius: 7,
            padding: '4px 10px 4px 10px',
            lineHeight: 0.9,
            boxShadow: `0 0 0 1px rgba(180,83,9,0.25), 0 4px 12px rgba(120,53,15,0.3), inset 0 1px 3px rgba(255,255,255,0.7), inset 0 -1px 2px rgba(180,83,9,0.15)`,
            textShadow: `0 1px 2px rgba(120,53,15,0.2)`,
          };
        } else if (dropCapStyle === 'badge') {
          // Pecsét/érem stílus – arany gyűrű, belső sugárzó gradiens, fényes felület
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#fff7ed',
            border: '3px solid transparent',
            background: dropCapBg
              ? `${dropCapBg}`
              : 'radial-gradient(circle at 35% 35%, #fde68a 0%, #d97706 45%, #92400e 100%)',
            backgroundClip: 'padding-box',
            borderRadius: '50%',
            width: '1.3em',
            height: '1.3em',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            lineHeight: 1,
            padding: 0,
            boxShadow: `0 0 0 3px #d97706, 0 0 0 5px #fbbf24, 0 0 0 6px #92400e, 0 6px 18px rgba(120,53,15,0.5), inset 0 2px 4px rgba(255,255,255,0.4)`,
            textShadow: '0 1px 3px rgba(0,0,0,0.4)',
          };
        } else if (dropCapStyle === 'shadow') {
          // 3D mély – VÁLTOZATLAN
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#1e1b4b',
            textShadow: '2px 2px 0 #fbbf24, 3px 3px 0 #d97706, 4px 4px 6px rgba(0,0,0,0.15)',
          };
        } else if (dropCapStyle === 'classic') {
          // Klasszikus könyvtípus – éles metszet, vékony belső árnyék, nemes egyszerűség
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#1e293b',
            textShadow: `1px 1px 0 rgba(255,255,255,0.6), -1px -1px 0 rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.18)`,
            filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.15))',
          };
        } else {
          // 'gold' – préselt arany, mélységi ragyogás
          styleObj = {
            ...styleObj,
            color: dropCapColor || '#b45309',
            textShadow: `0 1px 0 #fff7a1, 0 -1px 0 #78350f, 1px 0 0 #fde68a, -1px 0 0 #92400e, 0 2px 6px rgba(180,83,9,0.4), 0 0 12px rgba(251,191,36,0.25)`,
          };
        }

        // ── SVG díszítőelemek stílusonként ──────────────────────────────
        let ornamentEl = null;

        if (dropCapStyle === 'gradient') {
          // Illuminált kézirat: négy sarokból kiinduló arany inda + virágbimbók
          ornamentEl = React.createElement('span', {
            key: `orn_${pIdx}`,
            style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' },
          }, React.createElement('svg', {
            width: '100%', height: '100%',
            viewBox: '0 0 60 60',
            style: { position: 'absolute', top: '-6px', left: '-6px', width: 'calc(100% + 12px)', height: 'calc(100% + 12px)', overflow: 'visible' },
          },
            // bal felső inda
            React.createElement('path', { d: 'M4,4 Q2,10 8,12 Q4,16 10,18', stroke: '#d97706', strokeWidth: '1.1', fill: 'none', opacity: '0.75' }),
            React.createElement('circle', { cx: '10', cy: '18', r: '2.2', fill: '#fbbf24', opacity: '0.85' }),
            React.createElement('circle', { cx: '8', cy: '12', r: '1.4', fill: '#f59e0b', opacity: '0.7' }),
            // jobb felső inda
            React.createElement('path', { d: 'M56,4 Q58,10 52,12 Q56,16 50,18', stroke: '#d97706', strokeWidth: '1.1', fill: 'none', opacity: '0.75' }),
            React.createElement('circle', { cx: '50', cy: '18', r: '2.2', fill: '#fbbf24', opacity: '0.85' }),
            React.createElement('circle', { cx: '52', cy: '12', r: '1.4', fill: '#f59e0b', opacity: '0.7' }),
            // bal alsó inda
            React.createElement('path', { d: 'M4,56 Q2,50 8,48 Q4,44 10,42', stroke: '#b45309', strokeWidth: '1.1', fill: 'none', opacity: '0.65' }),
            React.createElement('circle', { cx: '10', cy: '42', r: '2', fill: '#d97706', opacity: '0.75' }),
            // jobb alsó inda
            React.createElement('path', { d: 'M56,56 Q58,50 52,48 Q56,44 50,42', stroke: '#b45309', strokeWidth: '1.1', fill: 'none', opacity: '0.65' }),
            React.createElement('circle', { cx: '50', cy: '42', r: '2', fill: '#d97706', opacity: '0.75' }),
            // közép felső kis virág
            React.createElement('circle', { cx: '30', cy: '3', r: '2.5', fill: '#fbbf24', opacity: '0.6' }),
            React.createElement('circle', { cx: '30', cy: '3', r: '1.2', fill: '#fff7a1', opacity: '0.9' }),
          ));
        } else if (dropCapStyle === 'box') {
          // Keretes: sarokdíszek + oldalsó kis levelek
          ornamentEl = React.createElement('span', {
            key: `orn_${pIdx}`,
            style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' },
          }, React.createElement('svg', {
            width: '100%', height: '100%',
            viewBox: '0 0 70 70',
            style: { position: 'absolute', top: '-4px', left: '-4px', width: 'calc(100% + 8px)', height: 'calc(100% + 8px)', overflow: 'visible' },
          },
            // sarokdíszek
            React.createElement('path', { d: 'M2,2 L10,2 L2,10 Z', fill: '#d97706', opacity: '0.5' }),
            React.createElement('path', { d: 'M68,2 L60,2 L68,10 Z', fill: '#d97706', opacity: '0.5' }),
            React.createElement('path', { d: 'M2,68 L10,68 L2,60 Z', fill: '#d97706', opacity: '0.5' }),
            React.createElement('path', { d: 'M68,68 L60,68 L68,60 Z', fill: '#d97706', opacity: '0.5' }),
            // bal oldal levél
            React.createElement('ellipse', { cx: '-3', cy: '35', rx: '4', ry: '7', fill: '#86efac', opacity: '0.5', transform: 'rotate(-20,-3,35)' }),
            React.createElement('line', { x1: '-3', y1: '28', x2: '-3', y2: '42', stroke: '#16a34a', strokeWidth: '0.7', opacity: '0.5' }),
            // jobb oldal levél
            React.createElement('ellipse', { cx: '73', cy: '35', rx: '4', ry: '7', fill: '#86efac', opacity: '0.5', transform: 'rotate(20,73,35)' }),
            React.createElement('line', { x1: '73', y1: '28', x2: '73', y2: '42', stroke: '#16a34a', strokeWidth: '0.7', opacity: '0.5' }),
            // felső közép kis rózsa
            React.createElement('circle', { cx: '35', cy: '-2', r: '3', fill: '#fca5a5', opacity: '0.65' }),
            React.createElement('circle', { cx: '35', cy: '-2', r: '1.5', fill: '#fecaca', opacity: '0.9' }),
            React.createElement('circle', { cx: '35', cy: '-2', r: '0.6', fill: '#dc2626', opacity: '0.7' }),
            // alsó közép kis rózsa
            React.createElement('circle', { cx: '35', cy: '72', r: '3', fill: '#fca5a5', opacity: '0.65' }),
            React.createElement('circle', { cx: '35', cy: '72', r: '1.5', fill: '#fecaca', opacity: '0.9' }),
            React.createElement('circle', { cx: '35', cy: '72', r: '0.6', fill: '#dc2626', opacity: '0.7' }),
          ));
        } else if (dropCapStyle === 'badge') {
          // Medál: sugaras díszítés + kis csillagok + babérág ívek
          ornamentEl = React.createElement('span', {
            key: `orn_${pIdx}`,
            style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' },
          }, React.createElement('svg', {
            width: '100%', height: '100%',
            viewBox: '0 0 60 60',
            style: { position: 'absolute', top: '-10px', left: '-10px', width: 'calc(100% + 20px)', height: 'calc(100% + 20px)', overflow: 'visible' },
          },
            // sugarak (8 irány)
            ...[0,45,90,135,180,225,270,315].map((deg, i) => {
              const rad = (deg * Math.PI) / 180;
              const x1 = 30 + Math.cos(rad) * 28;
              const y1 = 30 + Math.sin(rad) * 28;
              const x2 = 30 + Math.cos(rad) * 36;
              const y2 = 30 + Math.sin(rad) * 36;
              return React.createElement('line', { key: `ray_${i}`, x1, y1, x2, y2, stroke: '#fbbf24', strokeWidth: '1.2', opacity: '0.6' });
            }),
            // kis csillagok a sugarak végén
            ...[0,90,180,270].map((deg, i) => {
              const rad = (deg * Math.PI) / 180;
              const cx = 30 + Math.cos(rad) * 38;
              const cy = 30 + Math.sin(rad) * 38;
              return React.createElement('polygon', {
                key: `star_${i}`,
                points: `${cx},${cy-3} ${cx+1.1},${cy-0.9} ${cx+2.9},${cy-0.9} ${cx+1.5},${cy+0.9} ${cx+1.8},${cy+2.8} ${cx},${cy+1.6} ${cx-1.8},${cy+2.8} ${cx-1.5},${cy+0.9} ${cx-2.9},${cy-0.9} ${cx-1.1},${cy-0.9}`,
                fill: '#fbbf24', opacity: '0.75'
              });
            }),
            // bal babérív
            React.createElement('path', { d: 'M 8,42 Q 5,30 8,18', stroke: '#86efac', strokeWidth: '1.3', fill: 'none', opacity: '0.6' }),
            React.createElement('ellipse', { cx: '7', cy: '22', rx: '3', ry: '5', fill: '#4ade80', opacity: '0.45', transform: 'rotate(-40,7,22)' }),
            React.createElement('ellipse', { cx: '7', cy: '30', rx: '3', ry: '5', fill: '#4ade80', opacity: '0.45', transform: 'rotate(-55,7,30)' }),
            React.createElement('ellipse', { cx: '7', cy: '38', rx: '3', ry: '5', fill: '#4ade80', opacity: '0.45', transform: 'rotate(-40,7,38)' }),
            // jobb babérív
            React.createElement('path', { d: 'M 52,42 Q 55,30 52,18', stroke: '#86efac', strokeWidth: '1.3', fill: 'none', opacity: '0.6' }),
            React.createElement('ellipse', { cx: '53', cy: '22', rx: '3', ry: '5', fill: '#4ade80', opacity: '0.45', transform: 'rotate(40,53,22)' }),
            React.createElement('ellipse', { cx: '53', cy: '30', rx: '3', ry: '5', fill: '#4ade80', opacity: '0.45', transform: 'rotate(55,53,30)' }),
            React.createElement('ellipse', { cx: '53', cy: '38', rx: '3', ry: '5', fill: '#4ade80', opacity: '0.45', transform: 'rotate(40,53,38)' }),
          ));
        } else if (dropCapStyle === 'classic') {
          // Klasszikus: vékony fekete inda + tintacseppszerű virágok bal oldalon
          ornamentEl = React.createElement('span', {
            key: `orn_${pIdx}`,
            style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' },
          }, React.createElement('svg', {
            width: '100%', height: '100%',
            viewBox: '0 0 60 60',
            style: { position: 'absolute', top: '-4px', left: '-8px', width: 'calc(100% + 16px)', height: 'calc(100% + 8px)', overflow: 'visible' },
          },
            // bal oldali S-inda
            React.createElement('path', { d: 'M-4,10 Q-8,20 -4,30 Q-8,40 -4,50', stroke: '#334155', strokeWidth: '1', fill: 'none', opacity: '0.4' }),
            // levelek az indán
            React.createElement('ellipse', { cx: '-6', cy: '18', rx: '3.5', ry: '5.5', fill: '#475569', opacity: '0.3', transform: 'rotate(-30,-6,18)' }),
            React.createElement('ellipse', { cx: '-6', cy: '32', rx: '3.5', ry: '5.5', fill: '#475569', opacity: '0.3', transform: 'rotate(30,-6,32)' }),
            React.createElement('ellipse', { cx: '-6', cy: '46', rx: '3.5', ry: '5.5', fill: '#475569', opacity: '0.3', transform: 'rotate(-25,-6,46)' }),
            // jobb oldali S-inda
            React.createElement('path', { d: 'M64,10 Q68,20 64,30 Q68,40 64,50', stroke: '#334155', strokeWidth: '1', fill: 'none', opacity: '0.4' }),
            React.createElement('ellipse', { cx: '66', cy: '18', rx: '3.5', ry: '5.5', fill: '#475569', opacity: '0.3', transform: 'rotate(30,66,18)' }),
            React.createElement('ellipse', { cx: '66', cy: '32', rx: '3.5', ry: '5.5', fill: '#475569', opacity: '0.3', transform: 'rotate(-30,66,32)' }),
            React.createElement('ellipse', { cx: '66', cy: '46', rx: '3.5', ry: '5.5', fill: '#475569', opacity: '0.3', transform: 'rotate(25,66,46)' }),
            // felső kis liliom
            React.createElement('path', { d: 'M28,0 Q30,-5 32,0 M26,-1 Q30,-7 34,-1 M30,-5 L30,3', stroke: '#1e293b', strokeWidth: '0.9', fill: 'none', opacity: '0.45' }),
          ));
        } else if (dropCapStyle === 'gold') {
          // Arany: lángszerű sugarak + kis rózsa-virágok a sarkokon
          ornamentEl = React.createElement('span', {
            key: `orn_${pIdx}`,
            style: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' },
          }, React.createElement('svg', {
            width: '100%', height: '100%',
            viewBox: '0 0 60 60',
            style: { position: 'absolute', top: '-8px', left: '-8px', width: 'calc(100% + 16px)', height: 'calc(100% + 16px)', overflow: 'visible' },
          },
            // lángszerű sugarak (12 ág)
            ...[0,30,60,90,120,150,180,210,240,270,300,330].map((deg, i) => {
              const rad = (deg * Math.PI) / 180;
              const x1 = 30 + Math.cos(rad) * 24;
              const y1 = 30 + Math.sin(rad) * 24;
              const x2 = 30 + Math.cos(rad) * (i % 3 === 0 ? 34 : 29);
              const y2 = 30 + Math.sin(rad) * (i % 3 === 0 ? 34 : 29);
              return React.createElement('line', { key: `flame_${i}`, x1, y1, x2, y2, stroke: i % 3 === 0 ? '#fbbf24' : '#d97706', strokeWidth: i % 3 === 0 ? '1.4' : '0.8', opacity: '0.65' });
            }),
            // sarok virágok (4 sarok)
            ...[[-4,-4],[64,-4],[-4,64],[64,64]].map(([cx,cy], i) =>
              React.createElement('g', { key: `rosette_${i}` },
                React.createElement('circle', { cx, cy, r: '4.5', fill: '#fde68a', opacity: '0.55' }),
                React.createElement('circle', { cx, cy, r: '2.5', fill: '#f59e0b', opacity: '0.7' }),
                React.createElement('circle', { cx, cy, r: '1.1', fill: '#fff7a1', opacity: '0.9' }),
                // 6 szirom
                ...[0,60,120,180,240,300].map((deg2, j) => {
                  const r2 = (deg2 * Math.PI) / 180;
                  return React.createElement('ellipse', { key: `petal_${j}`, cx: cx + Math.cos(r2)*3.5, cy: cy + Math.sin(r2)*3.5, rx: '1.5', ry: '2.8', fill: '#fbbf24', opacity: '0.5', transform: `rotate(${deg2},${cx + Math.cos(r2)*3.5},${cy + Math.sin(r2)*3.5})` });
                })
              )
            ),
          ));
        }

        // wrapper: position:relative hogy az SVG abszolút pozíciója működjön
        const wrapStyle = {
          position: 'relative',
          display: 'inline-block',
          float: 'left',
          marginRight: styleObj.marginRight,
          marginTop: styleObj.marginTop,
          lineHeight: styleObj.lineHeight,
        };
        // a betű spanből kivesszük a float/margin-t (a wrapper veszi át)
        const letterStyle = { ...styleObj, float: undefined, marginRight: undefined, marginTop: undefined };

        const letterEl = React.createElement('span', { style: letterStyle }, initial);
        const dropCapEl = React.createElement('span', { key: `dropcap_${pIdx}`, style: wrapStyle },
          ornamentEl,
          letterEl,
        );

        pContent = [dropCapEl, ...parseInline(remainder, `p_${pIdx}`)];
      } else {
        pContent = parseInline(para, `p_${pIdx}`);
      }
    } else {
      pContent = parseInline(para, `p_${pIdx}`);
    }

    const hasDropCapHere = pIdx === 0 && dropCapUsed;
    const textIndent = (hasDropCapHere) ? 0 : (indent ? '1.4em' : 0);
    const marginTop = (pIdx > 0 && paragraphSpacing) ? '0.65em' : 0;

    return React.createElement('div', {
      key: `para_${pIdx}`,
      style: {
        textIndent,
        marginTop,
        ...(pIdx === paragraphs.length - 1 && dropCapUsed ? { minHeight: `${(Number(dropCapSize) || 3.2) * 0.9}em` } : {})
      }
    }, ...pContent);
  });
}
